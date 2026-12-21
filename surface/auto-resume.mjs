// Kuro (2026-12-21) — automatic resume and status notification, per owner decision 2026-12-21 01:39–01:45.
// Fictional local Git only. The notifier is injected; this module never connects to hub-signal or any network.
// Rules (owner-adopted, proposer Kuro):
//  - 401: halt at once and ask the owner (owner decision 2026-12-21 10:13, plan B).
//  - 403/429 refusal: no resume the same day; resume automatically on the next race day.
//    Two consecutive race days refused -> halt for good and ask the owner.
//  - save failure / network / power loss: resume at the next slot, only if nothing was pushed
//    since the last verified state. Otherwise halt.
//  - broken or inconsistent records: never resume automatically. Halt.
import {appendFileSync,existsSync,readFileSync,writeFileSync,mkdirSync,mkdtempSync,renameSync,realpathSync,readdirSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {jst} from './surface-start-gate.mjs';
import {localGit} from './local-transaction.mjs';
import {runScheduledFixture,rehearseResume,reviewFixture} from './connection-candidate.mjs';
import {hasGitHold} from './fixture-git-policy.mjs';
import {buildSignal} from './signal.mjs';
import {putNew,replace,read,once,acquireLock} from './durable-state.mjs';
export {buildSignal,toWire,missingCheck,fileNotifier,KEYS} from './signal.mjs';

const txt=b=>b.toString('utf8').trim();
const ok=(v,m)=>{if(!v)throw Error(m);};
const readJson=p=>JSON.parse(readFileSync(p,'utf8'));
const runId=(date,segment)=>'trial-'+date.replaceAll('-','')+segment+'-1';
const slotPath=run=>'trial/'+run.slice(6,10)+'-'+run.slice(10,12)+'-'+run.slice(12,14)+'/seg'+run.slice(14,15)+'/'+run;
const runDate=run=>run.slice(6,10)+'-'+run.slice(10,12)+'-'+run.slice(12,14);
// Replace a small state file atomically (write a new file, then rename over the old one).
function save(p,v){const t=p+'.new';writeFileSync(t,JSON.stringify(v)+'\n');renameSync(t,p);}
const INCONSISTENT=/mismatch|invalid|unapproved|not_trial|tail|chain|mixed|unexpected|initial_base|not_fixture|non_fixture|not_local|duplicate/;

// ---- control directory: current root, counters, halt marker (survives restart) ----
export function initControl(control,root){
 mkdirSync(control,{recursive:true});
 writeFileSync(join(control,'current.json'),JSON.stringify({root:realpathSync(root)})+'\n',{flag:'wx'});
 writeFileSync(join(control,'resume.json'),JSON.stringify({consecutiveDenied:0,lastDay:null,lastDayOutcome:null,deniedDate:null})+'\n',{flag:'wx'});
}
const loadState=c=>readJson(join(c,'resume.json'));

// What kind of stop is the current root in?
export function classify(root){
 const st=join(root,'state');
 if(existsSync(join(st,'hold.json'))){
  const h=readJson(join(st,'hold.json'));
  if(h.stage==='refused_saved')return {kind:'refused',run:h.run,http_status:readDenied(root,h.run)};
  const reason=String(h.reason??h.stage??'unknown');
  if(INCONSISTENT.test(reason))return {kind:'inconsistent',reason};
  return {kind:'transient',reason,run:h.run??null};
 }
 if(hasGitHold(root))return {kind:'transient',reason:'git_hold'};
 if(['active.json','fixture-active.json'].some(n=>existsSync(join(st,n))))return {kind:'interrupted'};
 return {kind:'none'};
}
function readDenied(root,run){
 try{const rows=readFileSync(join(root,'engine','runs',slotPath(run),'ledger.jsonl'),'utf8').trimEnd().split('\n').map(JSON.parse);
  const s=rows.at(-1)?.body?.http_status;return [401,403,429].includes(s)?s:null;}catch{return null;}
}

// The last fully verified state (public head file + matching complete receipt), or the initial state.
function lastVerified(root){
 const git=localGit(root),pub=join(root,'public.git'),priv=join(root,'private.git');
 const ref=r=>txt(git(r,'rev-parse','refs/heads/main'));
 const bytes=git(pub,'show','refs/heads/main:heads-trial.jsonl');
 if(!bytes.length)return {last:null,privateCommit:ref(priv),publicCommit:ref(pub)};
 const last=JSON.parse(bytes.toString('utf8').trimEnd().split('\n').at(-1));
 const receipt=readJson(join(root,'state',last.run_id,'complete.json'));
 ok(receipt.run===last.run_id&&receipt.privateReadback===true&&receipt.publicReadback===true,'receipt_mismatch');
 return {last,receipt,privateCommit:receipt.privateCommit,publicCommit:receipt.publicCommit};
}
// Transient stop: resume in a fresh successor only if both stores still sit exactly at the last verified state.
function transientSuccessor(root){
 const git=localGit(root),ref=r=>txt(git(r,'rev-parse','refs/heads/main'));
 const v=lastVerified(root);
 ok(ref(join(root,'private.git'))===v.privateCommit&&ref(join(root,'public.git'))===v.publicCommit,'pushed_since_last_verified_state');
 const s=mkdtempSync(join(tmpdir(),'vh-connection-fixture-auto-'));
 const sg=localGit(s);
 for(const n of ['private','public'])sg(s,'clone','--bare','--no-local','--single-branch','--branch','main',join(root,n+'.git'),join(s,n+'.git'));
 const sref=r=>txt(sg(r,'rev-parse','refs/heads/main'));
 ok(sref(join(s,'private.git'))===v.privateCommit&&sref(join(s,'public.git'))===v.publicCommit,'copied_ref_mismatch');
 mkdirSync(join(s,'state'));
 writeFileSync(join(s,'state','origin.json'),JSON.stringify({origin:realpathSync(root),scope:'fictional-only'})+'\n',{flag:'wx'});
 if(v.last){
  const p='fixtures/'+slotPath(v.last.run_id),priv=join(s,'private.git');
  mkdirSync(join(s,'engine','work','trial'),{recursive:true});mkdirSync(join(s,'engine','mock-head'),{recursive:true});
  writeFileSync(join(s,'engine','work','trial','prior.jsonl'),sg(priv,'show',v.privateCommit+':'+p+'/ledger.jsonl'),{flag:'wx'});
  writeFileSync(join(s,'engine','mock-head','trial.json'),sg(priv,'show',v.privateCommit+':'+p+'/head.json'),{flag:'wx'});
  mkdirSync(join(s,'state',v.last.run_id));
  writeFileSync(join(s,'state',v.last.run_id,'complete.json'),JSON.stringify(v.receipt)+'\n',{flag:'wx'});
 }
 return s;
}

export async function runAutoSlot({control,policy,now,segment,commit,packageSha,status=200,fault=null,observe=null,notify}){
 const halted=join(control,'halted.json');
 if(existsSync(halted))return {ok:false,stage:'halted'};
 const t=jst(now),date=t.date;
 let st=loadState(control),root=readJson(join(control,'current.json')).root;
 if(!policy.approvedDates?.includes(date))return {ok:false,stage:'not_race_day'};
 notify(buildSignal({event:'started',date,segment,reason_class:'none',consecutive_denied:st.consecutiveDenied}));
 const halt=(reason_class,http_status=null)=>{
  const signal=buildSignal({event:'halted',date,segment,reason_class,http_status,consecutive_denied:st.consecutiveDenied});
  putNew(halted,JSON.stringify({date,segment,reason_class,signal})+'\n');
  notify(signal);
  return {ok:false,stage:'halted',reason_class};
 };
 const setRoot=r=>{appendFileSync(join(control,'roots.log'),realpathSync(r)+'\n');save(join(control,'current.json'),{root:realpathSync(r)});};
 let result,resumedFrom=null;
 try{
  const c=classify(root);
  if(c.kind==='inconsistent')return halt('inconsistent');
  if(c.kind==='refused'&&c.http_status===401&&!st.ownerResumed)return halt('unauthorized',401);
  if(c.kind==='refused'){
   if(runDate(c.run)===date)return {ok:false,stage:'held_same_day'};   // never resume the refused day
   const review=reviewFixture(root);if(!review.ok)return halt('inconsistent');
   // Standing owner decision of 2026-12-21 replaces the per-resume approval of the 03 rehearsal.
   const approval={scope:'fictional-only',simulatedOwnerApproved:true,simulatedSourcePermission:true,reviewSha:review.reviewSha,nextRun:runId(date,segment),basis:'owner-standing-decision-2026-12-21'};
   notify(buildSignal({event:'resumed',date,segment,reason_class:'refused',http_status:c.http_status,consecutive_denied:st.consecutiveDenied}));
   result=await rehearseResume({root,policy,now,segment,commit,packageSha,approval,status,fault,observe});
   if(!result.successor)return halt('inconsistent');
   resumedFrom='refused';setRoot(result.successor);root=result.successor;
  }else if(c.kind==='transient'||c.kind==='interrupted'){
   let s;try{s=transientSuccessor(root);}catch{return halt('inconsistent');}
   notify(buildSignal({event:'resumed',date,segment,reason_class:c.kind,consecutive_denied:st.consecutiveDenied}));
   setRoot(s);root=s;resumedFrom=c.kind;
   result=await runScheduledFixture({root,policy,now,segment,commit,packageSha,status,fault,observe});
  }else{
   result=await runScheduledFixture({root,policy,now,segment,commit,packageSha,status,fault,observe});
   if(!result.ok&&!['held_or_interrupted','fixture_failed'].includes(result.stage)&&!existsSync(join(root,'state','hold.json')))return result; // gate refusal (calendar, window, version): nothing ran
  }
 }catch{return halt('inconsistent');}
 // Outcome bookkeeping.
 if(st.ownerResumed){st={...st,ownerResumed:false};save(join(control,'resume.json'),st);}
 if(result.ok){
  if(st.lastDay!==date||st.lastDayOutcome!=='denied')st={...st,consecutiveDenied:0,lastDay:date,lastDayOutcome:'ok'};
  save(join(control,'resume.json'),st);
  return {...result,resumedFrom};
 }
 const after=classify(root);
 if(after.kind==='refused'&&after.http_status===401)return halt('unauthorized',401);
 if(after.kind==='refused'){
  const prevDenied=st.lastDayOutcome==='denied'&&st.lastDay!==date;
  st={...st,consecutiveDenied:prevDenied?st.consecutiveDenied+1:1,lastDay:date,lastDayOutcome:'denied',deniedDate:date};
  save(join(control,'resume.json'),st);
  if(st.consecutiveDenied>=2)return halt('refused',after.http_status);
  notify(buildSignal({event:'stopped',date,segment,reason_class:'refused',http_status:after.http_status,consecutive_denied:st.consecutiveDenied}));
  return {...result,resumedFrom};
 }
 if(after.kind==='inconsistent')return halt('inconsistent');
 st={...st,lastDay:date,lastDayOutcome:st.lastDay===date&&st.lastDayOutcome==='denied'?'denied':'failed'};
 save(join(control,'resume.json'),st);
 notify(buildSignal({event:'stopped',date,segment,reason_class:after.kind==='none'?'transient':after.kind,consecutive_denied:st.consecutiveDenied}));
 return {...result,resumedFrom};
}


// Owner's decision to resume after a halt (performed for the owner). Keeps the old halt marker, sends 'resumed'.
// A refusal (403/429/401) then resumes at the next race day. Broken records still halt again: they need a person.
export function clearHalt({control,date,segment,notify,marker='halted.json',reviewed=false}){
 const release=acquireLock(join(control,'surface-slot-lock.sqlite'));
 try{
  ok(['halted.json','mirror-halted.json','version-halted.json'].includes(marker),'invalid_halt_marker');
  // The mirror/version cases require the operator to verify the data/code before asking for clear.
  // This boolean is only an offline interface for that decision, not authentication.
  ok(marker==='halted.json'||reviewed===true,'owner_review_required');
  const p=join(control,marker);ok(existsSync(p),'not_halted');
  const h=read(p);
  ok(date+'#'+segment>h.date+'#'+h.segment,'clear_requires_later_slot');
  const signal=buildSignal({event:'resumed',date,segment,reason_class:'none',consecutive_denied:0});
  const n=readdirSync(control).filter(x=>/^halted-\d+\.json$/.test(x)).length;
  const archive=join(control,'halted-'+String(n+1).padStart(3,'0')+'.json');
  const intent=join(control,'clear-pending.json');
  ok(!['halted.json','mirror-halted.json','version-halted.json'].some(n=>n!==marker&&existsSync(join(control,n))),'other_halt_active');
  once(intent,{signal,archive,marker,halt:h});
  if(h.signal)notify(h.signal);
  notify(signal);
  if(marker==='halted.json')replace(join(control,'resume.json'),{...loadState(control),consecutiveDenied:0,lastDayOutcome:null,ownerResumed:true});
  if(existsSync(archive))throw Error('archive_exists');
  renameSync(p,archive);
  renameSync(intent,archive+'.clear');
 }finally{release();}
}
