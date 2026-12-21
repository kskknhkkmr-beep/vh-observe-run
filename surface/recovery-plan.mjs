// Read-only local recovery planner; never clears holds, writes commits or restarts.
import {fixtureRead as gitRead,hasGitHold} from './fixture-git-policy.mjs';
import {readFileSync,existsSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {verify} from './ledger.mjs';
const digest=b=>createHash('sha256').update(b).digest('hex');
const json=p=>JSON.parse(readFileSync(p,'utf8'));
const txt=b=>b.toString('utf8').trim();
const check=(v,reason)=>{if(!v)throw Error(reason);};
const matchId=id=>/^trial-(\d{4})(\d{2})(\d{2})([12])-1$/.exec(id);
function path(id){const m=matchId(id);check(m,'invalid_run');return 'trial/'+m[1]+'-'+m[2]+'-'+m[3]+'/seg'+m[4]+'/'+id;}
const sha=x=>typeof x==='string'&&/^[0-9a-f]{40}$/.test(x);
const same=(a,b)=>a&&b&&a.seq===b.seq&&a.hash===b.hash&&a.run_id===b.run_id;
const validHead=h=>h&&Object.keys(h).sort().join(',')==='hash,run_id,seq'&&Number.isInteger(h.seq)&&h.seq>=0&&/^[0-9a-f]{64}$/.test(h.hash)&&!!matchId(h.run_id);
export function inspectRecovery(root){
 const blocked=(reason,extra={})=>({status:'remain_held',reason,actionsExecuted:0,evaluation_eligible:false,...extra});
 try{
  const dir=realpathSync(root),state=join(dir,'state');
  if(hasGitHold(dir))return blocked('shared_git_hold_requires_reconciliation');
  if(['active.json','fixture-active.json'].some(n=>existsSync(join(state,n))))return blocked('active_or_interrupted');
  if(!existsSync(join(state,'hold.json')))return blocked('no_hold');
  const hold=json(join(state,'hold.json'));
  // Other phases require independent reconciliation; never classify by the exit code alone.
  if(hold.stage!=='refused_saved')return blocked('manual_reconciliation_required',{stage:hold.stage??'unknown'});
  check(hold.scope==='fictional-only'&&hold.evaluation_eligible===false&&hold.privateAck===true&&hold.privateReadback===true&&hold.publicCommit===null&&hold.publicAck===false&&hold.publicReadback===false,'invalid_hold');
  const run=hold.run,p=path(run),attempt=join(state,run),source=join(dir,'engine','runs',p);
  const pre=json(join(attempt,'preflight.json')),verified=json(join(attempt,'private-verified.json'));
  check(pre.scope==='fictional-only'&&pre.run===run&&sha(pre.privateBase)&&sha(pre.publicBase)&&sha(hold.privateCommit)&&pre.privateBase!==hold.privateCommit,'invalid_preflight');
  check(verified.run===run&&verified.privateCommit===hold.privateCommit&&verified.privateAck===true&&verified.privateReadback===true,'receipt_mismatch');
  const priv=join(dir,'private.git'),pub=join(dir,'public.git');
  for(const repo of [priv,pub])check(txt(gitRead(dir,repo,'rev-parse','--is-bare-repository'))==='true','not_bare');
  const pv=txt(gitRead(dir,priv,'rev-parse','refs/heads/main')),pu=txt(gitRead(dir,pub,'rev-parse','refs/heads/main'));
  check(pv===hold.privateCommit&&pu===pre.publicBase,'ref_changed');
  check(txt(gitRead(dir,priv,'rev-parse',pv+'^'))===pre.privateBase,'private_parent_mismatch');
  const names=['head.json','ledger.jsonl'].map(x=>'fixtures/'+p+'/'+x);
  const changed=txt(gitRead(dir,priv,'diff-tree','--no-commit-id','--name-only','-r',pv)).split('\n').sort();check(JSON.stringify(changed)===JSON.stringify(names),'unexpected_private_diff');
  const ledger=readFileSync(join(source,'ledger.jsonl')),headBytes=readFileSync(join(source,'head.json')),h=JSON.parse(headBytes);
  check(digest(ledger)===pre.ledgerSha&&digest(headBytes)===pre.headSha,'local_digest_mismatch');
  check(ledger.equals(gitRead(dir,priv,'show',pv+':fixtures/'+p+'/ledger.jsonl'))&&headBytes.equals(gitRead(dir,priv,'show',pv+':fixtures/'+p+'/head.json')),'private_readback_mismatch');
  const v=verify(join(source,'ledger.jsonl'));check(v.ok&&validHead(h)&&h.run_id===run&&v.head.seq===h.seq&&v.head.hash===h.hash,'invalid_ledger');
  const rows=ledger.toString('utf8').trimEnd().split('\n').map(JSON.parse),last=rows.at(-1);
  check(rows.every(x=>!!matchId(x.run_id))&&last.run_id===run&&last.type==='access_denied'&&[401,403,429].includes(last.body?.http_status),'not_verified_refusal');
  const previous=gitRead(dir,pub,'show',pu+':heads-trial.jsonl');check(digest(previous)===pre.priorSha,'public_digest_mismatch');
  check(previous.length===0||previous.toString('utf8').endsWith('\n'),'public_format');
  const anchors=previous.length?previous.toString('utf8').trimEnd().split('\n').map(JSON.parse):[];
  let old=null;
  for(const a of anchors){check(validHead(a)&&(!old||a.seq>old.seq)&&rows[a.seq]?.hash===a.hash&&rows[a.seq]?.run_id===a.run_id&&a.run_id!==run,'public_chain_mismatch');old=a;}
  if(old){
   const receipt=json(join(state,old.run_id,'complete.json'));check(receipt.privateReadback===true&&receipt.publicReadback===true&&receipt.privateCommit===pre.privateBase&&receipt.publicCommit===pu,'prior_receipt_mismatch');
   const oldPath='fixtures/'+path(old.run_id),ol=gitRead(dir,priv,'show',pre.privateBase+':'+oldPath+'/ledger.jsonl'),oh=JSON.parse(gitRead(dir,priv,'show',pre.privateBase+':'+oldPath+'/head.json'));
   check(same(oh,old)&&ol.toString('utf8').trimEnd().split('\n').length===old.seq+1&&ledger.subarray(0,ol.length).equals(ol),'prior_private_chain_mismatch');
  }else check(pre.genesisApproved===true,'unapproved_initial_genesis');
  check((old===null||h.seq>old.seq)&&rows.slice((old?.seq??-1)+1).every(x=>x.run_id===run),'unexpected_gap');
  // The private anchor is newer by design; the public anchor stays unchanged.
  // A later published hash can cover the refusal record without revealing its contents.
  return {status:'review_ready_not_authorized',actionsExecuted:0,evaluation_eligible:false,run,httpStatus:last.body.http_status,privateCommit:pv,publicCommit:pu,privateAnchor:h,publicAnchor:old,sourcePermissionRequired:true,ownerApprovalRequired:true,automaticResume:false};
 }catch(e){return blocked(e.message);}
}

