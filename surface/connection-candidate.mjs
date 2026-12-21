// Fictional-only connection rehearsal. No URL, credentials, live transport or actual owner approvals.
import {existsSync,readFileSync,writeFileSync,mkdirSync,mkdtempSync,realpathSync} from 'node:fs';
import {join,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {admission,jst} from './surface-start-gate.mjs';
import {localGit,runFixture,publishFictional} from './local-transaction.mjs';
import {inspectRecovery} from './recovery-plan.mjs';
import {offlineRun} from './engine/offline-surface.mjs';
import {hasGitHold} from './fixture-git-policy.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex');
const txt=b=>b.toString('utf8').trim();
const reject=reason=>({ok:false,reason,scope:'fictional-only',evaluation_eligible:false});
const requireOK=(v,msg)=>{if(!v)throw Error(msg);};
const id=(date,segment)=>'trial-'+date.replaceAll('-','')+segment+'-1';
const slotPath=run=>'trial/'+run.slice(6,10)+'-'+run.slice(10,12)+'-'+run.slice(12,14)+'/seg'+run.slice(14,15)+'/'+run;
const put=(p,v)=>writeFileSync(p,JSON.stringify(v)+'\n',{flag:'wx'});
// Tests must use freshly created fictional scratch roots. This is not a general production API.
function fixtureRoot(root){
 const r=realpathSync(root);
 requireOK(basename(r).startsWith('vh-connection-fixture-'),'not_connection_fixture');
 for(const n of ['private.git','public.git'])requireOK(realpathSync(join(r,n))===join(r,n),'non_fixture_repo');
 return r;
}
function gate(options,hold,active,claim){
 return admission({...options,hold,active,claim});
}
export async function runScheduledFixture({root,policy,now,segment,commit,packageSha,status=200,fault=null,observe=null}){
 try{
  const r=fixtureRoot(root),t=jst(now),run=id(t.date,segment),state=join(r,'state');
  const g=gate({policy,now,segment,commit,packageSha},hasGitHold(r)||existsSync(join(state,'hold.json')),
   ['active.json','fixture-active.json'].some(n=>existsSync(join(state,n))),existsSync(join(state,run)));
  if(g!=='offline_only_allowed')return reject(g);
  return await runFixture({root:r,date:t.date,segment,genesisApproved:policy.genesisApproved===true,status,fault,initialBases:policy.initialBases??null,observe});
 }catch(e){return reject(e.message);}
}
// The review fingerprint binds the full read-only result, including both commit IDs and anchors.
export function reviewFixture(root){
 try{
  const p=inspectRecovery(fixtureRoot(root));
  if(p.status!=='review_ready_not_authorized')return reject(p.reason);
  return {ok:true,plan:p,reviewSha:sha(JSON.stringify(p)),scope:'fictional-only',evaluation_eligible:false};
 }catch(e){return reject(e.message);}
}
// A simulated approval has no authority outside a new disconnected fixture. The original
// held directory is never unlocked, and the result is not an installable production restart.
export async function rehearseResume({root,policy,now,segment,commit,packageSha,approval,status=200,fault=null,observe=null}){
 let successor=null;
 try{
  const r=fixtureRoot(root),t=jst(now),run=id(t.date,segment);
  const review=reviewFixture(r);requireOK(review.ok,review.reason);
  const p=review.plan;
  requireOK(approval&&approval.scope==='fictional-only'&&approval.simulatedOwnerApproved===true&&
    approval.simulatedSourcePermission===true&&approval.reviewSha===review.reviewSha&&approval.nextRun===run,
    'simulated_approval_missing_or_mismatch');
  // Explicit approval for one later slot only. No retry of the refused slot.
  requireOK(run>p.run,'not_a_later_slot');
  const g=gate({policy,now,segment,commit,packageSha},false,false,existsSync(join(r,'state',run)));
  requireOK(g==='offline_only_allowed',g);
  // All writes are to a fresh temp root. Git clone uses local files only, no hardlinked objects.
  successor=mkdtempSync(join(tmpdir(),'vh-connection-fixture-successor-'));
  const state=join(successor,'state');mkdirSync(state);
  const oldHold=readFileSync(join(r,'state','hold.json'));
  writeFileSync(join(state,'origin-hold.json'),oldHold,{flag:'wx'});
  put(join(state,'resume-review.json'),{review,approval,run,scope:'fictional-only',evaluation_eligible:false});
  const git=localGit(successor);
  for(const n of ['private','public']){
   git(successor,'clone','--bare','--no-local','--single-branch','--branch','main',join(r,n+'.git'),join(successor,n+'.git'));
  }
  const priv=join(successor,'private.git'),pub=join(successor,'public.git');
  const ref=repo=>txt(git(repo,'rev-parse','refs/heads/main'));
  requireOK(ref(priv)===p.privateCommit&&ref(pub)===p.publicCommit,'copied_ref_mismatch');
  const src='fixtures/'+slotPath(p.run);
  const ledger=git(priv,'show',p.privateCommit+':'+src+'/ledger.jsonl');
  const head=git(priv,'show',p.privateCommit+':'+src+'/head.json');
  const engine=join(successor,'engine');
  mkdirSync(join(engine,'work','trial'),{recursive:true});
  mkdirSync(join(engine,'mock-head'),{recursive:true});
  writeFileSync(join(engine,'work','trial','prior.jsonl'),ledger,{flag:'wx'});
  writeFileSync(join(engine,'mock-head','trial.json'),head,{flag:'wx'});
  // Recheck held source and approval immediately before generation. No observations if changed.
  requireOK(reviewFixture(r).reviewSha===review.reviewSha&&readFileSync(join(r,'state','hold.json')).equals(oldHold),'source_changed');
  put(join(state,'resume-claim.json'),{run,reviewSha:review.reviewSha,scope:'fictional-only',evaluation_eligible:false});
  const result=await offlineRun(engine,{date:t.date,segment,mode:'trial',minute:t.minute,genesisApproved:false,status,deps:observe?.()??null});
  requireOK(['complete','refused'].includes(result),'fixture_'+result);
  const output=join(engine,'runs',slotPath(run));
  requireOK(readFileSync(join(output,'ledger.jsonl')).subarray(0,ledger.length).equals(ledger),'prior_refusal_not_preserved');
  // Empty public chain was independently verified as authorized genesis by inspectRecovery.
  const receipt=publishFictional({root:successor,source:output,date:t.date,segment,genesisApproved:p.publicAnchor===null,fault});
  put(join(state,'resume-outcome.json'),{run,receipt,scope:'fictional-only',evaluation_eligible:false});
  return {...receipt,successor,originalHeld:readFileSync(join(r,'state','hold.json')).equals(oldHold),evaluation_eligible:false};
 }catch(e){
  if(successor){try{const h=join(successor,'state','hold.json');if(!existsSync(h))put(h,{reason:e.message,scope:'fictional-only',evaluation_eligible:false});}catch{}}
  return {...reject(e.message),successor};
 }
}

