// Fictional one-slot integration: no live data, no evaluation, no recovery unlock.
import {mkdirSync,writeFileSync,readFileSync,openSync,fsyncSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {offlineRun} from './engine/offline-surface.mjs';
import {planHead} from './head-plan.mjs';
export const PRIVATE_PATH='surface-smoke/20261220-integrated-01';
export const PUBLIC_PATH='heads-integrated-smoke-20261220.jsonl';
export const RUN='trial-202612201-1';
const names=['ledger.jsonl','head.json'];
const text=b=>b.toString('utf8').trim();
const check=(x,msg)=>{if(!x)throw Error(msg);};
const sha=b=>createHash('sha256').update(b).digest('hex');
function receipt(path,x){const f=openSync(path,'wx',0o600);try{writeFileSync(f,JSON.stringify(x)+'\n');fsyncSync(f);}finally{closeSync(f);}}
export async function integratedSmoke({root,privateGit,publicGit,privateRemote,publicRemote,privateBase,publicBase}){
 let stage='one-attempt',privateCommit=null,publicCommit=null,privateAck=false,publicAck=false,privateVerified=false,publicVerified=false,started=false;
 const result=(ok,reason)=>({ok,stage,reason,privateCommit,publicCommit,privateAck,publicAck,privateVerified,publicVerified,scope:'fictional-only',evaluation_eligible:false});
 const clone=(git,url,name)=>{const dest=join(root,name);git(root,'clone','--no-checkout','--depth','1','--single-branch','--branch','main',url,dest);return dest;};
 const ref=(git,d)=>text(git(d,'rev-parse','HEAD'));
 try{
  mkdirSync(join(root,'attempt'));started=true;
  stage='preflight';const a=clone(privateGit,privateRemote,'private-write'),b=clone(publicGit,publicRemote,'public-write');
  check(ref(privateGit,a)===privateBase&&ref(publicGit,b)===publicBase,'base_mismatch');
  check(text(privateGit(a,'ls-tree','HEAD','--',PRIVATE_PATH))==='','private_path_exists');
  check(text(publicGit(b,'ls-tree','-r','--name-only','HEAD'))==='README.md\nheads-smoke.jsonl','public_tree_mismatch');
  const fake=join(root,'fictional');mkdirSync(fake);
  stage='fictional-generation';
  check(await offlineRun(fake,{date:'2026-12-20',segment:1,mode:'trial',minute:560,genesisApproved:true})==='complete','fictional_generation_failed');
  const src=join(fake,'runs','trial','2026-12-20','seg1',RUN),ledgerPath=join(src,'ledger.jsonl');
  const ledger=readFileSync(ledgerPath),head=readFileSync(join(src,'head.json'));
  check(JSON.parse(head).run_id===RUN,'wrong_trial');
  const rows=ledger.toString().trimEnd().split('\n').map(JSON.parse);
  check(rows.length>0&&rows.every(r=>r.run_id===RUN),'wrong_ledger_series');
  const prior=Buffer.alloc(0),args={ledgerPath,headBytes:head,priorBytes:prior,expectedPriorSha:sha(prior),baseRef:publicBase,series:'trial',genesisApproved:true};
  const prospective=planHead({...args,storeReceipt:{verified:true,commit:privateBase,series:'trial',ledger,head}});
  check(prospective.ok,'plan_rejected');
  stage='private-stage';privateGit(a,'read-tree','HEAD');mkdirSync(join(a,PRIVATE_PATH),{recursive:true});
  for(const n of names)writeFileSync(join(a,PRIVATE_PATH,n),readFileSync(join(src,n)),{flag:'wx'});
  const paths=names.map(n=>PRIVATE_PATH+'/'+n);
  privateGit(a,'add','--',...paths);
  check(text(privateGit(a,'diff','--cached','--name-only')).split('\n').sort().join('\n')===paths.sort().join('\n'),'private_diff');
  for(const n of names)check(privateGit(a,'show',':'+PRIVATE_PATH+'/'+n).equals(readFileSync(join(src,n))),'private_bytes');
  privateGit(a,'commit','-m','surface: isolated fictional integrated storage test');privateCommit=ref(privateGit,a);
  receipt(join(root,'attempt','private-candidate.json'),result(false,'not_pushed'));
  stage='private-push';privateGit(a,'push','origin','HEAD:refs/heads/main');privateAck=true;
  stage='private-readback';const ar=clone(privateGit,privateRemote,'private-readback');
  check(ref(privateGit,ar)===privateCommit,'private_ref_mismatch');
  const rl=privateGit(ar,'show','HEAD:'+PRIVATE_PATH+'/ledger.jsonl'),rh=privateGit(ar,'show','HEAD:'+PRIVATE_PATH+'/head.json');
  check(rl.equals(ledger)&&rh.equals(head),'private_readback_mismatch');privateVerified=true;
  receipt(join(root,'attempt','private-verified.json'),result(false,'private_only'));
  stage='public-plan';const plan=planHead({...args,storeReceipt:{verified:true,commit:privateCommit,series:'trial',ledger:rl,head:rh}});
  check(plan.ok&&plan.next.equals(prospective.next),'public_plan_mismatch');
  check(Object.keys(JSON.parse(plan.next)).sort().join(',')==='hash,run_id,seq','public_fields');
  stage='public-stage';publicGit(b,'read-tree','HEAD');
  writeFileSync(join(b,PUBLIC_PATH),plan.next,{flag:'wx'});publicGit(b,'add','--',PUBLIC_PATH);
  check(text(publicGit(b,'diff','--cached','--name-only'))===PUBLIC_PATH&&publicGit(b,'show',':'+PUBLIC_PATH).equals(plan.next),'public_diff');
  publicGit(b,'commit','-m','surface: isolated fictional integrated head test');publicCommit=ref(publicGit,b);
  receipt(join(root,'attempt','public-candidate.json'),result(false,'not_pushed'));
  stage='public-push';publicGit(b,'push','origin','HEAD:refs/heads/main');publicAck=true;
  stage='public-readback';const br=clone(publicGit,publicRemote,'public-readback');
  check(ref(publicGit,br)===publicCommit&&publicGit(br,'show','HEAD:'+PUBLIC_PATH).equals(plan.next),'public_readback_mismatch');publicVerified=true;
  stage='complete';const r=result(true,'verified');receipt(join(root,'attempt','result.json'),r);return r;
 }catch(e){const r=result(false,e.message);if(started)try{receipt(join(root,'attempt','hold.json'),r);}catch{}return r;}
}
