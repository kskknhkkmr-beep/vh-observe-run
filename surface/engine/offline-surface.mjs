// 第3周の通信なし専用接続。実際のv0.4.3のrunSegment/ledger/headfmtを使用。
// LIVE運用、外部API、GitやWindowsタスクの呼び出し機能は一切ない。
import {runSegment} from './adapter/src/run.mjs';
import {runSegment as runAll} from './run-all.mjs';
import {verify} from './adapter/src/ledger.mjs';
import {validateHead} from './adapter/src/headfmt.mjs';
import {existsSync,mkdirSync,writeFileSync,readFileSync,copyFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
const ZERO='0'.repeat(64);
const SLOT={1:{start:560,end:710},2:{start:710,end:1020}};
const CONFIG={segments:[{id:1,window_start_from:'09:30',window_start_until:'13:00'},{id:2,window_start_from:'13:00',window_start_until:'17:00'}],window_start_sec_before_post:360,poll_offsets_sec:[360,345,330,315],schedule_recheck_lead_sec:480};
function identify(date,segment,mode){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||![1,2].includes(segment)||!['trial','observation'].includes(mode))throw Error('invalid input');
 const d=new Date(date+'T00:00:00Z');
 if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==date)throw Error('invalid calendar');
 const run=(mode==='trial'?'trial-':'')+date.replaceAll('-','')+segment+'-1';
 return {run,path:mode+'/'+date+'/seg'+segment+'/'+run};
}
function checkChain(path,anchor,mode,allowGenesis){
 const actual=verify(path,anchor);
 if(!actual.ok)throw Error('ledger verification failed');
 if(anchor){if(actual.head.seq!==anchor.seq||actual.head.hash!==anchor.hash)throw Error('tail mismatch');}
 else if(!allowGenesis||actual.head.seq!==-1||actual.head.hash!==ZERO)throw Error('unapproved genesis');
 if(existsSync(path)){
  for(const line of readFileSync(path,'utf8').split('\n').filter(Boolean)){
   const r=JSON.parse(line);
   if((mode==='trial')!==r.run_id.startsWith('trial-'))throw Error('mixed series');
  }
 }
 return actual.head;
}
function fakeTransport(date,segment,status,log){
 const post=date+(segment===1?'T09:40:00+09:00':'T13:10:00+09:00');
 const races=[{race_id:'FICTIONAL-'+segment,post_time:post,horses:[{horse_number:1,horse_id:'FAKE-1'}]}];
 const deny=()=>{throw Object.assign(Error('mock access denied'),{code:'ACCESS_DENIED',status})};
 return {async getRoster(){log.push('roster');return {races}},async getPostTime(){log.push('recheck');return post},async getWinOddsRaw(){log.push('odds');if([401,403,429].includes(status))deny();return '{"data":{"odds":{"1":{"01":["2.9"]}}}}'}};
}
// Kuro (2026-12-21): optional deps {transport, clock, config} connect the v0.4.3 transport (liveTransport) here.
// Without deps the fictional transport and simulated clock are used, exactly as before.
export async function offlineRun(root,{date,segment,mode,minute,enabled=true,genesisApproved=false,status=200,storeFault=null,deps=null},events=[]){
 const id=identify(date,segment,mode);
 if(!enabled)return 'disabled';
 if(existsSync(join(root,'hold')))return 'held';
 if(minute<SLOT[segment].start||minute>=SLOT[segment].end)return 'outside_window';
 const lock=join(root,'active.lock');
 try{writeFileSync(lock,id.run,{flag:'wx'});}catch(e){if(e.code==='EEXIST')return 'busy';throw e;}
 const hold=(reason)=>{if(!existsSync(join(root,'hold')))writeFileSync(join(root,'hold'),reason,{flag:'wx'});return reason;};
 try{
  const work=join(root,'work',mode);mkdirSync(work,{recursive:true});
  const prior=join(work,'prior.jsonl'), anchorPath=join(root,'mock-head',mode+'.json');
  const anchor=existsSync(anchorPath)?JSON.parse(readFileSync(anchorPath,'utf8')):null;
  const old=checkChain(prior,anchor,mode,genesisApproved);
  const out=join(root,'runs',id.path);
  if(existsSync(out))return 'duplicate';
  mkdirSync(out,{recursive:true});
  if(existsSync(prior))copyFileSync(prior,join(out,'ledger.jsonl'));
  // 途中で止まった回の残り。正式な記録（prior）の続きで、鎖が正しい時だけ使う
  if(deps?.partial){
   const base=existsSync(prior)?readFileSync(prior):Buffer.alloc(0),test=join(out,'partial-check.jsonl');
   if(deps.partial.length>base.length&&deps.partial.subarray(0,base.length).equals(base)){writeFileSync(test,deps.partial,{flag:'wx'});if(verify(test,anchor).ok)copyFileSync(test,join(out,'ledger.jsonl'));rmSync(test);}
  }
  const start=Date.parse(date+'T00:00:00+09:00')+minute*60000;
  let now=start;
  const clock=deps?.clock??{now:()=>now,sleepUntil:async(t)=>{now=Math.max(now,t);}};
  // No liveTransport, no config with endpoints, no environment event impersonation.
  if(process.env.GITHUB_OUTPUT)throw Error('outside offline environment');
  const code=await (deps?.maxRaces===Infinity?runAll:runSegment)({config:deps?.config??CONFIG,segmentId:segment,date,transport:deps?.transport??fakeTransport(date,segment,status,events),clock,outDir:out,runId:id.run,externalHead:anchor,maxRaces:deps?.maxRaces??(mode==='trial'?1:Infinity),...(deps?.sendLimit?{sendLimit:deps.sendLimit}:{}),...(deps?.mode?{mode:deps.mode}:{}),...(deps?.onHead?{onHead:deps.onHead}:{})});
  if(code!==0 && code!==5) return hold('observe_failed');
  const ledger=join(out,'ledger.jsonl'), headp=join(out,'head.json');
  if(!existsSync(ledger)||!existsSync(headp))return hold('no_record');
  const h=JSON.parse(readFileSync(headp,'utf8'));
  const v=verify(ledger,anchor);
  if(!v.ok||v.head.seq!==h.seq||v.head.hash!==h.hash||h.seq<=old.seq||h.run_id!==id.run||!validateHead(h.seq,h.hash,h.run_id))return hold('invalid_output');
  checkChain(ledger,h,mode,false);
  if(code===5)hold('refused'); // persistent hold even if storage fails
  events.push('store');
  if(storeFault==='skipped')return hold('store_skipped'); // no publication
  const dest=join(root,'mock-store',id.path);
  try{mkdirSync(join(root,'mock-store',mode,date,'seg'+segment),{recursive:true});mkdirSync(dest);}catch(e){if(e.code==='EEXIST')return hold('store_exists');throw e;}
  const actualLedger=readFileSync(ledger),actualHead=readFileSync(headp);
  writeFileSync(join(dest,'ledger.jsonl'),actualLedger,{flag:'wx'});
  writeFileSync(join(dest,'head.json'),actualHead,{flag:'wx'});
  events.push('readback');
  // fault simulates mismatch without modifying the stored record.
  const fetched=storeFault==='corrupt'?Buffer.from('invalid'):readFileSync(join(dest,'ledger.jsonl'));
  if(!fetched.equals(actualLedger)||!readFileSync(join(dest,'head.json')).equals(actualHead))return hold('readback_failed');
  if(storeFault==='head')return hold('head_failed');
  events.push('head');
  mkdirSync(join(root,'mock-head'),{recursive:true});
  // Private temporary file simulates the published anchor; never touches a repository.
  writeFileSync(anchorPath,actualHead);
  // This mock is not crash-atomic. The next run fails closed on mismatch.
  copyFileSync(ledger,prior);
  return code===5?'refused':'complete';
 }catch(e){return hold('invalid_or_incomplete');}
 finally{rmSync(lock);}
}

