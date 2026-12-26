import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,readdirSync,lstatSync} from 'node:fs';
import {join,relative} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {localGit,runFixture} from './local-transaction.mjs';
import {runScheduledFixture,reviewFixture,rehearseResume} from './connection-candidate.mjs';
import {PIN,PACKAGE_SHA} from './surface-start-gate.mjs';
const policy={mode:'offline-only',enabled:true,approvedDates:['2026-12-26','2026-12-27'],genesisApproved:true};
const at=(date='2026-12-26',time='09:20')=>Date.parse(date+'T'+time+':00+09:00');
const defaults={policy,now:at(),segment:1,commit:PIN,packageSha:PACKAGE_SHA};
function setup(t){
 const root=mkdtempSync(join(tmpdir(),'vh-connection-fixture-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const g=localGit(root);
 for(const n of ['private','public']){
  const repo=join(root,n+'.git'),w=join(root,n+'-initial');
  g(root,'init','--bare','--initial-branch=main',repo);g(root,'init','-b','main',w);
  const f=n==='public'?'heads-trial.jsonl':'README.md';
  writeFileSync(join(w,f),n==='public'?'':'fictional only');g(w,'add','--',f);
  g(w,'commit','-m','fictional genesis');g(w,'push',repo,'HEAD:refs/heads/main');
 }
 const ref=n=>g(join(root,n+'.git'),'rev-parse','refs/heads/main').toString().trim();
 const run=o=>runScheduledFixture({root,...defaults,...o});
 const resume=async o=>{const p=await rehearseResume({root,...defaults,now:at('2026-12-27'),...o});if(p.successor)t.after(()=>rmSync(p.successor,{recursive:true,force:true}));return p;};
 return {root,g,ref,run,resume};
}
function snapshot(root){
 const items=[];
 function walk(path){for(const n of readdirSync(path).sort()){const p=join(path,n),s=lstatSync(p);if(s.isDirectory()){items.push([relative(root,p),'dir',s.mode]);walk(p);}else if(s.isFile())items.push([relative(root,p),'file',s.mode,createHash('sha256').update(readFileSync(p)).digest('hex')]);else throw Error('unexpected fixture type');}}
 walk(root);return createHash('sha256').update(JSON.stringify(items)).digest('hex');
}
function approval(f,nextRun='trial-202612271-1'){const review=reviewFixture(f.root);assert.equal(review.ok,true);return {scope:'fictional-only',simulatedOwnerApproved:true,simulatedSourcePermission:true,reviewSha:review.reviewSha,nextRun};}
test('disabled, wrong code, off-calendar, early, cutoff all leave fixture untouched',async t=>{
 const f=setup(t),before=snapshot(f.root);
 for(const [opts,reason] of [
  [{policy:{...policy,enabled:false}},'disabled'],[{commit:'bad'},'version_mismatch'],[{packageSha:'bad'},'version_mismatch'],
  [{now:at('2026-12-28')},'calendar_not_approved'],[{now:at('2026-12-26','09:19')},'early'],[{now:at('2026-12-26','09:30')},'missed_start']
 ])assert.equal((await f.run(opts)).reason,reason);
 assert.equal(snapshot(f.root),before);
});
test('scheduled admission connects real local transaction, next segment and no duplicates',async t=>{
 const f=setup(t);assert.equal((await f.run()).ok,true);const before=[f.ref('private'),f.ref('public')];
 assert.equal((await f.run()).reason,'duplicate');assert.deepEqual([f.ref('private'),f.ref('public')],before);
 assert.equal((await f.run({segment:2,now:at('2026-12-26','11:50'),policy:{...policy,genesisApproved:false}})).ok,true);
});
test('scheduled refusal holds later slot, missing approval never creates successor',async t=>{
 const f=setup(t);assert.equal((await f.run({status:403})).stage,'refused_saved');const before=snapshot(f.root);
 assert.equal((await f.run({now:at('2026-12-27')})).reason,'held');
 for(const a of [undefined,{...approval(f),simulatedOwnerApproved:false},{...approval(f),simulatedSourcePermission:false},{...approval(f),reviewSha:'bad'},{...approval(f),nextRun:'trial-202612272-1'}]){
  const r=await f.resume({approval:a});assert.equal(r.reason,'simulated_approval_missing_or_mismatch');assert.equal(r.successor,null);
 }
 assert.equal(snapshot(f.root),before);
});
test('refused slot cannot be replayed or resumed outside approved time',async t=>{
 const f=setup(t);await f.run({status:401});
 assert.equal((await f.resume({now:at(),approval:approval(f,'trial-202612261-1')})).reason,'not_a_later_slot');
 assert.equal((await f.resume({now:at('2026-12-27','09:30'),approval:approval(f)})).reason,'missed_start');
});
for(const status of [401,403,429])test('isolated continuation retains refusal '+status+', publishes only normal head, original untouched',async t=>{
 const f=setup(t);await f.run({status});const before=snapshot(f.root),p=reviewFixture(f.root).plan;
 const result=await f.resume({approval:approval(f)});assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.originalHeld,true);assert.equal(snapshot(f.root),before);
 const g=localGit(result.successor),pub=join(result.successor,'public.git'),priv=join(result.successor,'private.git');
 const b=g(pub,'show','refs/heads/main:heads-trial.jsonl').toString();const rows=b.trim().split('\n').map(JSON.parse);
 assert.equal(rows.length,1);assert.deepEqual(Object.keys(rows[0]).sort(),['hash','run_id','seq']);assert.equal(rows[0].run_id,'trial-202612271-1');
 assert.equal(g(priv,'rev-parse','refs/heads/main^').toString().trim(),p.privateCommit);
 const l=g(priv,'show','refs/heads/main:fixtures/trial/2026-12-27/seg1/trial-202612271-1/ledger.jsonl').toString().trim().split('\n').map(JSON.parse);
 assert.ok(l.some(x=>x.type==='access_denied'&&x.body.http_status===status));assert.equal(result.evaluation_eligible,false);
});
test('normal prior public head plus private refusal continues without publishing a refusal entry',async t=>{
 const f=setup(t);await f.run();await f.run({segment:2,now:at('2026-12-26','11:50'),status:403,policy:{...policy,genesisApproved:false}});
 const old=f.g(join(f.root,'public.git'),'show','refs/heads/main:heads-trial.jsonl');const before=snapshot(f.root);
 const r=await f.resume({approval:approval(f)});assert.equal(r.ok,true,JSON.stringify(r));assert.equal(snapshot(f.root),before);
 const g=localGit(r.successor),pub=g(join(r.successor,'public.git'),'show','refs/heads/main:heads-trial.jsonl');
 assert.ok(pub.subarray(0,old.length).equals(old));assert.equal(pub.toString().trim().split('\n').length,2);
});
test('second refusal stays private, successor held, original remains held',async t=>{
 const f=setup(t);await f.run({status:403});const before=snapshot(f.root),r=await f.resume({approval:approval(f),status:429});
 assert.equal(r.stage,'refused_saved');assert.equal(snapshot(f.root),before);const g=localGit(r.successor);
 assert.equal(g(join(r.successor,'public.git'),'rev-parse','refs/heads/main').toString().trim(),f.ref('public'));
 assert.equal((await runFixture({root:r.successor,date:'2026-12-27',segment:2})).stage,'held_or_interrupted');
});
test('changed private evidence after review prevents continuation',async t=>{
 const f=setup(t);await f.run({status:403});const a=approval(f);
 writeFileSync(join(f.root,'engine','runs','trial','2026-12-26','seg1','trial-202612261-1','ledger.jsonl'),'tampered');
 const before=snapshot(f.root),r=await f.resume({approval:a});assert.equal(r.successor,null);assert.equal(r.reason,'local_digest_mismatch');assert.equal(snapshot(f.root),before);
});
test('public push conflict or private readback failure in successor does not unlock original',async t=>{
 for(const fault of ['public-race','private-readback']){
  const f=setup(t);await f.run({status:403});const before=snapshot(f.root);const r=await f.resume({approval:approval(f),fault});
  assert.equal(r.ok,false);assert.equal(snapshot(f.root),before);assert.ok(existsSync(join(r.successor,'state','hold.json')));
  assert.equal((await runFixture({root:r.successor,date:'2026-12-27',segment:2})).stage,'held_or_interrupted');
 }
});

