import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,readdirSync,existsSync,copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generateKeyPairSync,createHash,sign,randomBytes} from 'node:crypto';
import {localGit,runFixture} from './local-transaction.mjs';
import {hasGitHold} from './fixture-git-policy.mjs';
import {reviewFixture,runScheduledFixture} from './connection-candidate.mjs';
import {approvalBytes,fixtureIdentity,witnessIdentity,provisionFixtureWitness} from './sqlite-anchored-approval.mjs';
import {runOwnerApprovedFixture} from './fixture-owner-gate.mjs';
import {PIN,PACKAGE_SHA} from './surface-start-gate.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const now=Date.parse('2026-12-27T09:20:00+09:00');
const policy={mode:'offline-only',enabled:true,approvedDates:['2026-12-26','2026-12-27'],genesisApproved:true};
function signer(){const {publicKey,privateKey}=generateKeyPairSync('ed25519');return {publicKey:publicKey.export({type:'spki',format:'pem'}),signerSha:sha(publicKey.export({type:'spki',format:'der'})),sign:p=>({payload:p,signature:sign(null,approvalBytes(p),privateKey).toString('base64')})};}
function temp(t,prefix){const d=mkdtempSync(join(tmpdir(),prefix));t.after(()=>rmSync(d,{recursive:true,force:true}));return d;}
function repos(t){
 const root=temp(t,'vh-connection-fixture-'),g=localGit(root);
 for(const n of ['private','public']){const bare=join(root,n+'.git'),work=join(root,n+'-initial');g(root,'init','--bare','--initial-branch=main',bare);g(root,'init','-b','main',work);
 const f=n==='public'?'heads-trial.jsonl':'README.md';writeFileSync(join(work,f),n==='public'?'':'fictional only');
 g(work,'add','--',f);g(work,'commit','-m','initial');g(work,'push',bare,'HEAD:refs/heads/main');}
 return {root,g};
}
async function setup(t){
 const {root,g}=repos(t),controlRoot=temp(t,'vh-approval-journal-'),witnessRoot=temp(t,'vh-sqlite-witness-'),authorityRoot=temp(t,'vh-fixture-authority-');
 provisionFixtureWitness(witnessRoot);
 const s=signer(),bytes=Buffer.from(JSON.stringify({scope:'fictional-owner-authority',publicKey:s.publicKey,signerSha:s.signerSha}));writeFileSync(join(authorityRoot,'authority.json'),bytes,{flag:'wx'});
 assert.equal((await runFixture({root,date:'2026-12-26',segment:1,status:403,genesisApproved:true})).stage,'refused_saved');
 const review=reviewFixture(root);assert.equal(review.ok,true);
 const payload={scope:'fictional-only',grantId:randomBytes(16).toString('hex'),rootSha:fixtureIdentity(root),journalSha:fixtureIdentity(controlRoot),witnessSha:witnessIdentity(witnessRoot),reviewSha:review.reviewSha,nextRun:'trial-202612271-1',commit:PIN,packageSha:PACKAGE_SHA,notBefore:now-1000,expires:now+1000,simulatedSourcePermission:true};
 const grant=s.sign(payload),opts={root,controlRoot,witnessRoot,authorityRoot,authorityPin:sha(bytes),grant,policy,now,segment:1,commit:PIN,packageSha:PACKAGE_SHA};
 const run=async(p={})=>{const r=await runOwnerApprovedFixture({...opts,...p});if(r.successor)t.after(()=>rmSync(r.successor,{recursive:true,force:true}));return r;};
 return {root,g,controlRoot,witnessRoot,authorityRoot,opts,s,payload,grant,run};
}
test('one local Git failure blocks writes across both repos and new runner instances; inspection remains read-only',async t=>{
 const {root,g}=repos(t),a=join(root,'private.git'),b=join(root,'public.git');
 const old=g(b,'rev-parse','HEAD').toString();
 assert.throws(()=>g(a,'show','HEAD:missing'),/git_failed_no_retry/);assert.ok(hasGitHold(root));
 const marker=readFileSync(join(root,'git-hold.json'));
 const fresh=localGit(root);assert.throws(()=>fresh(b,'push','origin','HEAD:refs/heads/main'),/shared_git_hold_no_retry/);
 assert.equal(fresh(b,'rev-parse','HEAD').toString(),old);assert.ok(readFileSync(join(root,'git-hold.json')).equals(marker));
 const r=await runScheduledFixture({root,policy,now,segment:1,commit:PIN,packageSha:PACKAGE_SHA});assert.equal(r.reason,'held');assert.ok(!existsSync(join(root,'engine')));
});
test('signed fixture authority joins later-slot approval to verified private/public save; original held',async t=>{
 const f=await setup(t),hold=readFileSync(join(f.root,'state','hold.json'));
 const r=await f.run();assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.authorityConsumed,true);assert.equal(r.privateReadback,true);assert.equal(r.publicReadback,true);assert.equal(r.evaluation_eligible,false);
 assert.ok(readFileSync(join(f.root,'state','hold.json')).equals(hold));assert.equal((await f.run()).reason,'authority_already_spent');
});
test('caller-selected signer and changed authority pin do not consume or resume',async t=>{
 const f=await setup(t);const rogue=signer();assert.equal((await f.run({grant:rogue.sign(f.payload)})).reason,'authority_signature_invalid');
 assert.equal((await f.run({authorityPin:'0'.repeat(64)})).reason,'authority_pin_mismatch');assert.deepEqual(readdirSync(f.authorityRoot),['authority.json']);
});
test('external simulated marker blocks replay after local journal and witness rollback',async t=>{
 const f=await setup(t),backup=join(temp(t,'vh-fixture-backup-'),'witness.sqlite');
 copyFileSync(join(f.witnessRoot,'witness.sqlite'),backup);
 assert.equal((await f.run()).ok,true);
 for(const n of readdirSync(f.controlRoot))rmSync(join(f.controlRoot,n));
 copyFileSync(backup,join(f.witnessRoot,'witness.sqlite'));
 const r=await f.run({grant:f.s.sign({...f.payload,grantId:randomBytes(16).toString('hex')})});assert.equal(r.reason,'authority_already_spent');assert.deepEqual(readdirSync(f.controlRoot),[]);
});
test('failed successor keeps owner approval spent, no follow-up',async t=>{
 const f=await setup(t),r=await f.run({fault:'private-readback'});assert.equal(r.ok,false);assert.equal(r.authorityConsumed,true);assert.equal(r.consumed,true);
 assert.equal((await f.run()).reason,'authority_already_spent');
});

test('actual rejected local push persists hold across a new Node process and both repositories',async t=>{
 const {root,g}=repos(t),a=join(root,'private.git'),b=join(root,'public.git');
 const base=g(b,'rev-parse','HEAD').toString();
 assert.throws(()=>g(a,'push',b,'refs/heads/nonexistent:refs/heads/main'),/git_failed_no_retry/);
 const script="import {localGit} from "+JSON.stringify(new URL('./local-transaction.mjs',import.meta.url).href)+";const g=localGit(process.argv[1]);try{g(process.argv[2],'push','origin','HEAD:refs/heads/main');process.exitCode=2;}catch(e){if(e.message!=='shared_git_hold_no_retry')process.exitCode=3;}";
 const q=spawnSync(process.execPath,['--input-type=module','-e',script,root,b],{encoding:'utf8'});assert.equal(q.status,0,q.stderr);
 assert.equal(g(b,'rev-parse','HEAD').toString(),base);
});
test('disabled or expired fixture approval cannot consume owner marker',async t=>{
 const f=await setup(t);assert.equal((await f.run({policy:{...policy,enabled:false}})).reason,'authority_admission_denied');
 assert.equal((await f.run({now:now+2000})).reason,'authority_time_invalid');
 assert.deepEqual(readdirSync(f.authorityRoot),['authority.json']);
});

