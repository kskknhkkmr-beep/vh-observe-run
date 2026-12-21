import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generateKeyPairSync,createHash,sign,randomBytes} from 'node:crypto';
import {localGit,runFixture} from './local-transaction.mjs';
import {reviewFixture} from './connection-candidate.mjs';
import {approvalBytes,fixtureIdentity,witnessIdentity,consumeAnchoredAndRehearse,provisionFixtureWitness} from './sqlite-anchored-approval.mjs';
import {DatabaseSync} from 'node:sqlite';
import {PIN,PACKAGE_SHA} from './surface-start-gate.mjs';
const now=Date.parse('2026-12-27T09:20:00+09:00');
const policy={mode:'offline-only',enabled:true,approvedDates:['2026-12-26','2026-12-27'],genesisApproved:true};
function signer(){
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 return {publicKey:publicKey.export({type:'spki',format:'pem'}),expectedKeySha:createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex'),sign:p=>({payload:p,signature:sign(null,approvalBytes(p),privateKey).toString('base64')})};
}
async function setup(t){
 const root=mkdtempSync(join(tmpdir(),'vh-connection-fixture-')),controlRoot=mkdtempSync(join(tmpdir(),'vh-approval-journal-'));
 const witnessRoot=mkdtempSync(join(tmpdir(),'vh-sqlite-witness-'));provisionFixtureWitness(witnessRoot);
 t.after(()=>{rmSync(witnessRoot,{recursive:true,force:true});rmSync(root,{recursive:true,force:true});rmSync(controlRoot,{recursive:true,force:true});});
 const g=localGit(root);
 for(const n of ['private','public']){
  const bare=join(root,n+'.git'),work=join(root,n+'-initial');
  g(root,'init','--bare','--initial-branch=main',bare);g(root,'init','-b','main',work);
  const f=n==='public'?'heads-trial.jsonl':'README.md';writeFileSync(join(work,f),n==='public'?'':'fictional only');
  g(work,'add','--',f);g(work,'commit','-m','initial');g(work,'push',bare,'HEAD:refs/heads/main');
 }
 assert.equal((await runFixture({root,date:'2026-12-26',segment:1,status:403,genesisApproved:true})).stage,'refused_saved');
 const review=reviewFixture(root);assert.equal(review.ok,true);const s=signer();
 const payload={scope:'fictional-only',grantId:randomBytes(16).toString('hex'),rootSha:fixtureIdentity(root),journalSha:fixtureIdentity(controlRoot),witnessSha:witnessIdentity(witnessRoot),reviewSha:review.reviewSha,nextRun:'trial-202612271-1',commit:PIN,packageSha:PACKAGE_SHA,notBefore:now-1000,expires:now+1000,simulatedSourcePermission:true};
 const grant=s.sign(payload);
 const run=async(opts={})=>{const r=await consumeAnchoredAndRehearse({root,controlRoot,witnessRoot,policy,now,segment:1,commit:PIN,packageSha:PACKAGE_SHA,publicKey:s.publicKey,expectedKeySha:s.expectedKeySha,grant,...opts});if(r.successor)t.after(()=>rmSync(r.successor,{recursive:true,force:true}));return r;};
 return {root,controlRoot,witnessRoot,review,s,payload,grant,run};
}

test('separate witness prevents replay after both local records are rolled back',async t=>{
 const f=await setup(t),a=await f.run();assert.equal(a.ok,true,JSON.stringify(a));
 for(const name of readdirSync(f.controlRoot))rmSync(join(f.controlRoot,name));
 const b=await f.run();assert.equal(b.reason,'witness_already_spent');assert.equal(readdirSync(f.controlRoot).length,0);
});
test('another signed grant for the same review cannot replay after rollback',async t=>{
 const f=await setup(t);assert.equal((await f.run()).ok,true);
 for(const name of readdirSync(f.controlRoot))rmSync(join(f.controlRoot,name));
 assert.equal((await f.run({grant:f.s.sign({...f.payload,grantId:randomBytes(16).toString('hex')})})).reason,'witness_already_spent');
});
test('missing or replacement database blocks before local claim',async t=>{
 const f=await setup(t),p=join(f.witnessRoot,'witness.sqlite');rmSync(p);
 assert.equal((await f.run()).ok,false);assert.deepEqual(readdirSync(f.witnessRoot),[]);
 provisionFixtureWitness(f.witnessRoot);assert.equal((await f.run()).reason,'grant_scope_or_binding_mismatch');
 assert.deepEqual(readdirSync(f.controlRoot),[]);
});
test('corrupt database blocks without repair',async t=>{
 const f=await setup(t),p=join(f.witnessRoot,'witness.sqlite');writeFileSync(p,'broken');
 assert.equal((await f.run()).ok,false);assert.equal(readFileSync(p,'utf8'),'broken');assert.deepEqual(readdirSync(f.controlRoot),[]);
});
test('failed successor keeps witness spent even when local records disappear',async t=>{
 const f=await setup(t),r=await f.run({fault:'private-readback'});assert.equal(r.ok,false);assert.equal(r.consumed,true);
 for(const name of readdirSync(f.controlRoot))rmSync(join(f.controlRoot,name));
 assert.equal((await f.run()).reason,'witness_already_spent');
});
test('concurrent calls reserve once, one successor only',async t=>{
 const f=await setup(t),r=await Promise.all([f.run(),f.run()]);
 assert.equal(r.filter(x=>x.ok).length,1);assert.equal(r.filter(x=>x.successor).length,1);
 const db=new DatabaseSync(join(f.witnessRoot,'witness.sqlite'),{readOnly:true});try{assert.equal(db.prepare('SELECT count(*) AS n FROM spent').get().n,1);}finally{db.close();}
});
test('invalid signature never reserves witness',async t=>{
 const f=await setup(t),r=await f.run({grant:{...f.grant,signature:'bad'}});
 assert.equal(r.ok,false);const db=new DatabaseSync(join(f.witnessRoot,'witness.sqlite'),{readOnly:true});try{assert.equal(db.prepare('SELECT count(*) AS n FROM spent').get().n,0);}finally{db.close();}assert.deepEqual(readdirSync(f.controlRoot),[]);
});

test('busy witness never continues or retries',async t=>{
 const f=await setup(t),db=new DatabaseSync(join(f.witnessRoot,'witness.sqlite'));
 try{db.exec('BEGIN IMMEDIATE');const r=await f.run();assert.equal(r.ok,false);assert.deepEqual(readdirSync(f.controlRoot),[]);}finally{db.exec('ROLLBACK');db.close();}
});
