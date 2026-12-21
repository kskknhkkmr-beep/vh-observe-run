// Local bare Git integration only. No network, no live observation or production paths.
import {fixtureGit as localGit,hasGitHold} from './fixture-git-policy.mjs';
import {readFileSync,writeFileSync,mkdirSync,existsSync,realpathSync,openSync,closeSync,fsyncSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {offlineRun} from './engine/offline-surface.mjs';
import {planHead} from './head-plan.mjs';
import {verify} from './ledger.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const txt=b=>b.toString('utf8').trim();
const requireOK=(x,msg)=>{if(!x)throw Error(msg);};
function record(p,x){const f=openSync(p,'wx',0o600);try{writeFileSync(f,JSON.stringify(x)+'\n');fsyncSync(f);}finally{closeSync(f);}}
export {fixtureGit as localGit} from './fixture-git-policy.mjs';
const files=['ledger.jsonl','head.json'];
const branch='main';const target='heads-trial.jsonl';
// Fixed local repo positions; no caller supplied URLs or arbitrary destinations.
export function publishFictional({root,source,date,segment,genesisApproved=false,fault=null}){
 const dir=realpathSync(root);if(hasGitHold(dir))return {ok:false,stage:'held_or_interrupted'};const git=localGit(dir);
 requireOK(/^\d{4}-\d{2}-\d{2}$/.test(date)&&[1,2].includes(segment),'invalid_slot');
 const dt=new Date(date+'T00:00:00Z');requireOK(Number.isFinite(+dt)&&dt.toISOString().slice(0,10)===date,'invalid_date');
 const run='trial-'+date.replaceAll('-','')+segment+'-1';const path='fixtures/trial/'+date+'/seg'+segment+'/'+run;
 const privateRepo=join(dir,'private.git'),publicRepo=join(dir,'public.git');
 for(const p of [privateRepo,publicRepo])requireOK(realpathSync(p)===p&&txt(git(p,'rev-parse','--is-bare-repository'))==='true','not_local_fixture_repo');
 const expectedSource=join(dir,'engine','runs','trial',date,'seg'+segment,run);
 requireOK(realpathSync(source)===expectedSource,'not_fixture_source');
 const state=join(dir,'state');mkdirSync(state,{recursive:true});
 const hold=join(state,'hold.json'),active=join(state,'active.json');
 if(existsSync(hold)||existsSync(active))return {ok:false,stage:'held_or_interrupted'};
 const attempt=join(state,run);if(existsSync(attempt))return {ok:false,stage:'duplicate'};
 try{record(active,{run,scope:'fictional-only'});}catch(e){if(e.code==='EEXIST')return {ok:false,stage:'held_or_interrupted'};throw e;}
 let stage='prepare',privateCommit=null,publicCommit=null,privateReadback=false,publicReadback=false,privateAck=false,publicAck=false;
 const receipt=()=>({scope:'fictional-only',evaluation_eligible:false,run,stage,privateCommit,publicCommit,privateReadback,publicReadback,privateAck,publicAck});
 const failpoint=s=>{if(fault===s)throw Error('injected_fault');};
 const clone=(remote,name)=>{const out=join(attempt,name);git(dir,'clone','--no-checkout','--single-branch','--branch',branch,remote,out);return out;};
 const head=p=>txt(git(p,'rev-parse','HEAD'));
 try{
  mkdirSync(attempt);record(join(attempt,'start.json'),receipt());
  const ledgerPath=join(source,files[0]),ledger=readFileSync(ledgerPath),headBytes=readFileSync(join(source,files[1]));
  const h=JSON.parse(headBytes),v=verify(ledgerPath);requireOK(v.ok&&v.head.seq===h.seq&&v.head.hash===h.hash&&h.run_id===run,'invalid_fixture_ledger');
  const records=ledger.toString('utf8').trimEnd().split('\n').map(JSON.parse);
  requireOK(records.every(x=>x.run_id.startsWith('trial-'))&&records.some(x=>x.run_id===run),'not_trial');
  stage='preflight';const priv=clone(privateRepo,'private-work'),pub=clone(publicRepo,'public-work');const privateBase=head(priv),publicBase=head(pub);
  const prior=git(pub,'show','HEAD:'+target);requireOK(txt(git(priv,'ls-tree','HEAD','--',path))==='','existing_private_path');
  // Validate the prospective append before either write, then again using actual readback.
  const planArgs={ledgerPath,headBytes,priorBytes:prior,expectedPriorSha:hash(prior),baseRef:publicBase,series:'trial',genesisApproved};
  const denied=records.some(x=>x.run_id===run&&x.type==='access_denied');
  const prospective=planHead({...planArgs,storeReceipt:{verified:true,commit:privateBase,series:'trial',ledger,head:headBytes}});
  requireOK(prospective.ok,'public_preflight_'+prospective.reason);
  const old=prior.length?prior.toString('utf8').trimEnd().split('\n').map(JSON.parse):[];
  requireOK(!old.some(x=>x.run_id===run),'duplicate_public_run');
  if(old.length){const last=old.at(-1);requireOK(records.slice(0,last.seq+1).every(x=>x.run_id!==run),'reused_run_id');
   const m=/^trial-(\d{4})(\d{2})(\d{2})([12])-1$/.exec(last.run_id);requireOK(m,'bad_prior_run');
   const priorPath='fixtures/trial/'+m[1]+'-'+m[2]+'-'+m[3]+'/seg'+m[4]+'/'+last.run_id;
   const priorLedger=git(priv,'show','HEAD:'+priorPath+'/ledger.jsonl'),priorHead=JSON.parse(git(priv,'show','HEAD:'+priorPath+'/head.json'));
   requireOK(priorHead.seq===last.seq&&priorHead.hash===last.hash&&priorHead.run_id===last.run_id,'prior_private_head_mismatch');
   requireOK(ledger.subarray(0,priorLedger.length).equals(priorLedger)&&priorLedger.toString('utf8').trimEnd().split('\n').length===last.seq+1,'prior_private_ledger_mismatch');
  }
  record(join(attempt,'preflight.json'),{scope:'fictional-only',run,privateBase,publicBase,priorSha:hash(prior),ledgerSha:hash(ledger),headSha:hash(headBytes),genesisApproved});
  stage='private-stage';git(priv,'read-tree','HEAD');const dest=join(priv,path);mkdirSync(dest,{recursive:true});
  for(const [i,b] of [ledger,headBytes].entries())writeFileSync(join(dest,files[i]),b,{flag:'wx'});
  git(priv,'add','--',...files.map(f=>path+'/'+f));
  requireOK(txt(git(priv,'diff','--cached','--name-only')).split('\n').sort().join('\n')===files.map(f=>path+'/'+f).sort().join('\n'),'unexpected_private_diff');
  for(const [i,b] of [ledger,headBytes].entries())requireOK(git(priv,'show',':'+path+'/'+files[i]).equals(b),'private_staging_mismatch');
  git(priv,'commit','-m','fictional private receipt');privateCommit=head(priv);record(join(attempt,'private-candidate.json'),receipt());
  stage='private-push';failpoint(stage);git(priv,'push','origin','HEAD:refs/heads/'+branch);privateAck=true;record(join(attempt,'private-push-ack.json'),receipt());
  stage='private-readback';failpoint(stage);const pr=clone(privateRepo,'private-readback');requireOK(head(pr)===privateCommit,'private_ref_mismatch');
  const rl=git(pr,'show','HEAD:'+path+'/'+files[0]),rh=git(pr,'show','HEAD:'+path+'/'+files[1]);requireOK(rl.equals(ledger)&&rh.equals(headBytes),'private_readback_mismatch');privateReadback=true;record(join(attempt,'private-verified.json'),receipt());
  if(denied){stage='refused_saved';throw Error('refused_no_publication');}
  stage='public-plan';const plan=planHead({...planArgs,storeReceipt:{verified:true,commit:privateCommit,series:'trial',ledger:rl,head:rh}});requireOK(plan.ok&&plan.next.equals(prospective.next),'invalid_public_plan');
  stage='public-stage';git(pub,'read-tree','HEAD');writeFileSync(join(pub,target),plan.next,{flag:'wx'});git(pub,'add','--',target);requireOK(txt(git(pub,'diff','--cached','--name-only'))===target&&git(pub,'show',':'+target).equals(plan.next),'public_staging_mismatch');
  git(pub,'commit','-m','fictional public head');publicCommit=head(pub);record(join(attempt,'public-candidate.json'),receipt());
  stage='public-push';failpoint(stage);
  if(fault==='public-race'){
   const rival=clone(publicRepo,'rival');git(rival,'read-tree','HEAD');writeFileSync(join(rival,'rival.txt'),'fictional competing update',{flag:'wx'});git(rival,'add','--','rival.txt');git(rival,'commit','-m','competing fixture');git(rival,'push','origin','HEAD:refs/heads/'+branch);
  }
  git(pub,'push','origin','HEAD:refs/heads/'+branch);publicAck=true;record(join(attempt,'public-push-ack.json'),receipt());
  stage='public-readback';failpoint(stage);const pu=clone(publicRepo,'public-readback');requireOK(head(pu)===publicCommit&&git(pu,'show','HEAD:'+target).equals(plan.next),'public_readback_mismatch');publicReadback=true;
  stage='complete';record(join(attempt,'complete.json'),receipt());return {ok:true,...receipt()};
 }catch(e){const result={ok:false,...receipt(),reason:e.message};record(hold,result);return result;}
 finally{ // Preserve the journal; a crash before unlink leaves an explicit hold marker.
  // A normal failure has hold.json; an interrupted run leaves active.json.
  // No automatic reattempt/recovery.
  if(existsSync(join(attempt,'complete.json'))||existsSync(hold)){
   // remove only the lock created by this run; retain every other artifact.
   try{unlinkActive(active);}catch{} 
  }
 }
}
import {unlinkSync as unlinkActive} from 'node:fs';

// One local fixture end-to-end call. Publication failure blocks all future fixture observation.
// Kuro fix3 (2026-12-21): optional owner-pinned initial bases. When given, both local refs must equal them
// before a genesis run, and genesis is refused if the pin is malformed. No write happens on mismatch.
const HEX40=/^[0-9a-f]{40}$/;
export async function runFixture({root,date,segment,genesisApproved=false,status=200,fault=null,initialBases=null,observe=null}){
 const dir=realpathSync(root), state=join(dir,'state');mkdirSync(state,{recursive:true});
 if(hasGitHold(dir)||existsSync(join(state,'hold.json'))||existsSync(join(state,'active.json')))return {ok:false,stage:'held_or_interrupted'};
 const outer=join(state,'fixture-active.json');try{record(outer,{date,segment});}catch(e){if(e.code==='EEXIST')return {ok:false,stage:'held_or_interrupted'};throw e;}
 try{
  requireOK(/^\d{4}-\d{2}-\d{2}$/.test(date)&&[1,2].includes(segment),'invalid_slot');
  const id='trial-'+date.replaceAll('-','')+segment+'-1';
  if(existsSync(join(state,id)))return {ok:false,stage:'duplicate'};
  const engine=join(dir,'engine');
  // Before generating any new fixture, reconcile independently stored prior state.
  const git=localGit(dir),priv=join(dir,'private.git'),pub=join(dir,'public.git');
  for(const p of [priv,pub])requireOK(realpathSync(p)===p&&txt(git(p,'rev-parse','--is-bare-repository'))==='true','not_local_fixture_repo');
  const publicBytes=git(pub,'show','refs/heads/main:'+target);
  const anchorPath=join(engine,'mock-head','trial.json'),priorPath=join(engine,'work','trial','prior.jsonl');
  if(initialBases!==null)requireOK(initialBases&&HEX40.test(initialBases.private)&&HEX40.test(initialBases.public)&&Object.keys(initialBases).sort().join(',')==='private,public','invalid_initial_bases');
  if(!publicBytes.length){requireOK(genesisApproved&&!existsSync(anchorPath)&&!existsSync(priorPath),'unapproved_or_inconsistent_genesis');
   if(initialBases!==null)requireOK(txt(git(priv,'rev-parse','refs/heads/main'))===initialBases.private&&txt(git(pub,'rev-parse','refs/heads/main'))===initialBases.public,'initial_base_mismatch');}
  else{
   const last=JSON.parse(publicBytes.toString('utf8').trimEnd().split('\n').at(-1));
   const m=/^trial-(\d{4})(\d{2})(\d{2})([12])-1$/.exec(last.run_id);requireOK(m,'invalid_prior_id');
   const priorDir='fixtures/trial/'+m[1]+'-'+m[2]+'-'+m[3]+'/seg'+m[4]+'/'+last.run_id;
   const priorReceipt=JSON.parse(readFileSync(join(state,last.run_id,'complete.json'),'utf8'));
   requireOK(priorReceipt.run===last.run_id&&priorReceipt.privateReadback===true&&priorReceipt.publicReadback===true&&priorReceipt.privateCommit===txt(git(priv,'rev-parse','refs/heads/main'))&&priorReceipt.publicCommit===txt(git(pub,'rev-parse','refs/heads/main')),'prior_receipt_or_ref_mismatch');
   const a=JSON.parse(readFileSync(anchorPath,'utf8')),b=JSON.parse(git(priv,'show','refs/heads/main:'+priorDir+'/head.json'));
   requireOK([a,b].every(x=>x.seq===last.seq&&x.hash===last.hash&&x.run_id===last.run_id),'prior_anchor_mismatch');
   requireOK(readFileSync(priorPath).equals(git(priv,'show','refs/heads/main:'+priorDir+'/ledger.jsonl')),'prior_ledger_mismatch');
   const v=verify(priorPath,last);requireOK(v.ok&&v.head.seq===last.seq&&v.head.hash===last.hash,'prior_chain_mismatch');
  }
  mkdirSync(engine,{recursive:true});
  const result=await offlineRun(engine,{date,segment,mode:'trial',minute:segment===1?560:770,genesisApproved,status,deps:observe?.()??null});
  if(!['complete','refused'].includes(result))throw Error('fixture_'+result);
  return publishFictional({root:dir,source:join(engine,'runs','trial',date,'seg'+segment,id),date,segment,genesisApproved,fault});
 }catch(e){const result={ok:false,stage:'fixture_failed',reason:e.message};if(!existsSync(join(state,'hold.json')))record(join(state,'hold.json'),result);return result;}
 finally{unlinkActive(outer);}
}

