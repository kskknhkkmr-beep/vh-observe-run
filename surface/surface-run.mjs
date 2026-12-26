// Kuro (2026-12-21): Surface entry point — the one file the Windows task calls once per slot.
//   node surface-run.mjs --segment 1|2
// Order (umi rev2/rev3): race day -> started -> version + time/slot -> build acquisition parts -> run -> mirror.
// Development only: no real fetch, GitHub push or hub-signal write happens in tests (all injected).
// Real use needs separate owner approval (connection test, keys, enabling the task).
import {readFileSync,existsSync,writeFileSync,appendFileSync,statSync,mkdirSync,cpSync,realpathSync,renameSync,unlinkSync,readdirSync} from 'node:fs';
import {join,basename,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {validateRemoteConfig,sideRunners,mirror,signalPublisher,createDelivery,heads,remoteHeads,assertRemoteHead,keyPath} from './remote-wire.mjs';
import {startLive} from './live-head.mjs';
export {mirror} from './remote-wire.mjs';
import {jst,PIN,PACKAGE_SHA} from './surface-start-gate.mjs';
import {runAutoSlot,buildSignal} from './auto-resume.mjs';
import {liveDeps} from './live-bridge.mjs';
import {putNew,replace,read,acquireLock} from './durable-state.mjs';

// Same start cutoffs as surface-start-gate (09:20–09:30, 11:50–12:00 JST).
// 昼の始まりは、昼休みの切れ目（午前の最後の取得 11:45 まで、午後の最初の準備 11:58 から）に合わせる
const SLOT={1:{start:560,cutoff:570},2:{start:710,cutoff:720}};
// 全レースの回は、5分おきの起動で終わるまで面倒を見る。この時刻までなら、遅れても始めて残りを取る
const LAST_START={1:705,2:990},MAX_TRIES=12,MAX_REQUESTS=600,LOCK_WAIT_MS=240000;
const runOf=(date,segment)=>'trial-'+date.replaceAll('-','')+segment+'-1';
const HEX40=/^[0-9a-f]{40}$/;
const realDay=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;

export function loadConfig(p){
 const c=JSON.parse(readFileSync(p,'utf8'));
 const ok=c&&typeof c.control==='string'&&HEX40.test(c.expectedCommit??'')&&Array.isArray(c.raceDays)&&c.raceDays.length>0&&c.raceDays.every(realDay)&&new Set(c.raceDays).size===c.raceDays.length
  &&validateRemoteConfig(c.remotes)&&typeof c.outbox==='string'&&!Object.hasOwn(c,'sshKey')
  // Trial label (owner 12/21 13:26: the 12/26-28 records are a trial and do not count toward 500R).
  &&c.series==='trial'&&c.counts_for_500R===false
  // 書かなければ今までどおり1レース。書けば、その回（例 2026-12-27-2 ＝12/27の昼）から後は全レース
  // 記録の置き場所。書かなければ今までどおり一時フォルダ
  // 発走前の証拠を送る。書かなければ送らない
  &&(c.live_head===undefined||typeof c.live_head==='boolean')
  &&(c.store_dir===undefined||keyPath(c.store_dir))
  &&(c.all_races_from===undefined||(typeof c.all_races_from==='string'&&/-[12]$/.test(c.all_races_from)&&realDay(c.all_races_from.slice(0,-2))));
 // The public store is a dedicated branch (never the code branch 'main' of vh-observe-run).
 if(!ok)throw Error('bad_config');
 return c;
}

const equal=(a,b)=>['private','public'].every(k=>a?.[k]===b?.[k]);
const validRefs=x=>x&&Object.keys(x).sort().join(',')==='private,public'&&Object.values(x).every(v=>HEX40.test(v)&&!/^0+$/.test(v));
export function validateInstallConfig(c){
 if(!validRefs(c.initialBases)||/^0+$/.test(c.expectedCommit)||!keyPath(c.control)||!keyPath(c.outbox)
 ||[c.control,c.outbox,...Object.values(c.remotes).map(r=>r.sshKey)].map(x=>x.replaceAll('\\','/').toLowerCase()).length!==new Set([c.control,c.outbox,...Object.values(c.remotes).map(r=>r.sshKey)].map(x=>x.replaceAll('\\','/').toLowerCase())).size)
  throw Error('unverified_install_config');
 // 置き場所は、鍵・設定・知らせの箱・プログラムの置き場所と重ならない、別のフォルダだけ
 if(c.store_dir!==undefined){
  const n=x=>x.replaceAll('\\','/').toLowerCase().replace(/\/+$/,''),s=n(c.store_dir),others=[c.control,c.outbox,...Object.values(c.remotes).map(r=>r.sshKey),fileURLToPath(new URL('../',import.meta.url))].map(n);
  if(!keyPath(c.store_dir)||others.some(o=>o===s||o.startsWith(s+'/')||s.startsWith(o+'/')))throw Error('unverified_install_config');
 }
}
export async function runSlot({config,segment,now=Date.now(),installedCommit,fetch,notify,git,clock,policyBase={},live=null}){
 const t=jst(now),date=t.date,s=SLOT[segment],control=config.control;
 if(!config.raceDays.includes(date))return {ok:false,stage:'not_race_day'};
 if(!s)return {ok:false,stage:'bad_segment'};
 const all=config.all_races_from!==undefined&&date+'-'+segment>=config.all_races_from,name='surface-slot-'+date+'-'+segment,finished=join(control,name+'.done');
 const startUntil=all?LAST_START[segment]:s.cutoff,late=m=>m<s.start||m>=startUntil,tell=notify;
 const finish=stage=>{if(all&&!existsSync(finished))putNew(finished,JSON.stringify({stage})+'\n');};
 if(all&&existsSync(finished))return {ok:true,stage:'already_finished',built:0};
 let release,sender=null;   // sender：印を送る係。鍵を取った後に始め、終わりを確かめてから鍵を放す
 // 朝の回の片付けが長引いている時は、少し待つ
 for(const until=clock.now()+(all?LOCK_WAIT_MS:0);;){
  try{release=acquireLock(join(control,'surface-slot-lock.sqlite'));break;}catch(e){if(clock.now()>=until)return {ok:false,stage:'busy_or_interrupted'};await clock.sleepUntil(clock.now()+5000);}
 }
 if(all)now=clock.now();
 try{
  const prior=read(join(control,'resume.json'));
  const sig=(event,reason_class='none')=>buildSignal({event,date,segment,reason_class,consecutive_denied:prior.consecutiveDenied});
  const halt=(name,stage)=>{
   const p=join(control,name),signal=sig('halted','inconsistent');
   if(!existsSync(p))putNew(p,JSON.stringify({date,segment,signal})+'\n');
   notify(read(p).signal);return {ok:false,stage,built:0};
  };
  // Retain undelivered halt and resume events; signal publishing remains independent of acquisition.
  if(existsSync(join(control,'clear-pending.json')))return {ok:false,stage:'clear_interrupted'};
  for(const name of readdirSync(control).filter(n=>/^halted-\d+\.json\.clear$/.test(n)).sort()){
   const clear=read(join(control,name));notify(clear.signal);
  }
  for(const [name,stage] of [['halted.json','halted'],['mirror-halted.json','mirror_halted'],['version-halted.json','version_mismatch']]){
   const p=join(control,name);
   if(existsSync(p)){const h=read(p);if(h.signal)notify(h.signal);return {ok:false,stage,built:0};}
  }
  if(installedCommit!==config.expectedCommit){
   notify(sig('started'));return halt('version-halted.json','version_mismatch');
  }
  notify(sig('started'));
  const rootNow=()=>read(join(control,'current.json')).root,mark=join(control,name+'.denied');
  if(all&&config.store_dir)moveStore(control,config.store_dir);
  // 断られた直後、記録する前に止まっていた時も、断られたことを忘れない。朝の拒否は昼も、前の開催日の拒否は次の開催日も見つける
  if(all){
   let st=prior;
   for(const n of readdirSync(control).filter(n=>/^surface-slot-\d{4}-\d{2}-\d{2}-[12]\.denied$/.test(n)).sort()){
    const day=n.slice(13,23),seg=Number(n.slice(24,25)),seen=join(control,n+'.seen');
    if(existsSync(seen)||refusedSaved(rootNow(),day,seg))continue;
    if(st.deniedDate!==day){
     const status=read(join(control,n)).status,count=st.lastDayOutcome==='denied'&&st.lastDay!==day?Math.min(2,st.consecutiveDenied+1):1,stop=status===401||count>=2;
     st={...st,consecutiveDenied:count,lastDay:day,lastDayOutcome:'denied',deniedDate:day};
     const signal=buildSignal({event:stop?'halted':'stopped',date:day,segment:seg,reason_class:status===401?'unauthorized':'refused',http_status:status,consecutive_denied:count});
     if(stop&&!existsSync(join(control,'halted.json')))putNew(join(control,'halted.json'),JSON.stringify({date:day,segment:seg,reason_class:signal.reason_class,signal})+'\n');
     tell(signal);replace(join(control,'resume.json'),st);
     if(stop){putNew(seen,'1\n');finish('refused');return {ok:false,stage:'halted',built:0};}
    }
    putNew(seen,'1\n');
   }
   const today=readdirSync(control).some(n=>n.startsWith('surface-slot-'+date+'-')&&n.endsWith('.denied'))||(st.deniedDate===date&&st.lastDayOutcome==='denied');
   if(today&&!deniedToday(rootNow(),date)){finish('refused');return {ok:false,stage:'held_same_day',built:0};}
  }
  // 取り終えていて送るだけの時は、時刻や回数の制限にかけない
  const sendOnly=all&&!!completed(rootNow(),date,segment);
  if(late(jst(now).minute)&&!sendOnly)return {ok:false,stage:'outside_window',built:0};
  const tries=readdirSync(control).filter(n=>n===name+'.claim'||n.startsWith(name+'.claim-')).length;
  // 取得元まで行った回数だけを数える。家の通信が切れている間の起動は数えない
  const reached=readdirSync(control).filter(n=>n.startsWith(name+'.reach-')).length;
  if(all&&reached>=MAX_TRIES&&!sendOnly)return {ok:false,stage:'too_many_tries',built:0};
  try{putNew(join(control,name+'.claim'+(all&&tries?'-'+(tries+1):'')),'claimed\n');}catch{return {ok:false,stage:'duplicate_or_claim_failed',built:0};}
  // 5分後に自分でやり直すので、通信切れや途中停止は3回続くまで知らせない。もう次の起動が来ない時刻なら、すぐ知らせる。
  // 断られた時と記録の食い違いは、いつでもすぐ知らせる
  notify=e=>{if(all&&tries<2&&jst(clock.now()).minute+6<startUntil&&e.event==='stopped'&&['transient','interrupted'].includes(e.reason_class))return;tell(e);};
  const pending=join(control,'mirror-pending.json');
  const baseRoot=rootNow();
  let base,remote,p;
  const failure=(stage='mirror_preflight_failed')=>{notify(sig('stopped','transient'));return {ok:false,stage,built:0};};
  try{
   base=heads(baseRoot,git);remote=remoteHeads(baseRoot,config.remotes,git);
   // 手元の保存を終えてから、控えを書く前に止まっていた時
   if(all&&existsSync(pending)){const q=read(pending),c=q&&!q.target&&q.date?completed(baseRoot,q.date,q.segment):null;if(c&&c.privateCommit===base.private&&c.publicCommit===base.public)replace(pending,{...q,target:base});}
   if(existsSync(pending)){
    p=read(pending);
    if(!p||!p.verified||typeof p.verified!=='object'||!validRefs(p.base)||!validRefs(p.target??p.base)||!equal(base,p.target??p.base))return halt('mirror-halted.json','mirror_local_mismatch');
    // A partial push is recoverable only from the exact saved pre/post refs.
    if(!['private','public'].every(k=>remote[k]===p.base[k]||remote[k]===(p.target??p.base)[k])
     ||(p.verified?.private&&remote.private!==(p.target??p.base).private)
     ||(p.verified?.public&&remote.public!==(p.target??p.base).public)
     ||(p.target&&p.base.private!==p.target.private&&remote.private!==p.target.private&&p.base.public!==p.target.public&&remote.public===p.target.public))
      return halt('mirror-halted.json','mirror_remote_mismatch');
    if(p.target){
     const sync=syncPending({root:baseRoot,config,git,p,pending,remote});
     if(!sync.ok)return sync.inconsistent?halt('mirror-halted.json','mirror_remote_mismatch'):failure();
    }
    unlinkSync(pending);
   }else if(!equal(base,remote))return halt('mirror-halted.json','mirror_remote_mismatch');
  }catch(e){return (e instanceof SyntaxError||/mismatch/.test(String(e)))?halt('mirror-halted.json','mirror_remote_mismatch'):failure();}
  if(all&&completed(baseRoot,date,segment)){finish('complete');return {ok:true,stage:'complete',built:0,resumedFrom:'mirror'};}   // 前の起動で取り終えていて、送るだけ残っていた
  let built=0;
  const actual=jst(clock.now());if(actual.date!==date||late(actual.minute))return {ok:false,stage:'missed_start_after_preparation',built};
  // Persist exact pre-observation basis before generating any local data.
  p={date,segment,base,target:null,verified:{}};putNew(pending,JSON.stringify(p)+'\n');
  const observe=()=>{const actual=jst(clock.now());if(actual.date!==date||late(actual.minute))throw Error('missed_start_after_preparation');if(all)putNew(join(control,name+'.reach-'+(reached+1)),'1\n');built++;return {...liveDeps({fetch,clock,full:all,...(all?{onSend,onDenied}:{})}),...(all?{maxRaces:Infinity,partial,...(live?{onHead:h=>(sender??=live()).push(h)}:{})}:{})};};
  const count=join(control,name+'.requests'),onSend=()=>{if((existsSync(count)?statSync(count).size:0)>=MAX_REQUESTS)throw Error('request_limit');appendFileSync(count,'.');},onDenied=status=>{if(!existsSync(mark))putNew(mark,JSON.stringify({status})+'\n');};
  const partial=all&&tries?leftover(control,date,segment):null;
  const policy={mode:'offline-only',enabled:true,approvedDates:config.raceDays,genesisApproved:true,...(all?{startUntil}:{}),...policyBase,...(config.initialBases?{initialBases:config.initialBases}:{})};
  const seenNotify=event=>{if(event.event!=='started')notify(event);};
  const r=await runAutoSlot({control,policy,now,segment,commit:PIN,packageSha:PACKAGE_SHA,notify:seenNotify,observe});
  if(all&&existsSync(mark)&&!existsSync(mark+'.seen'))putNew(mark+'.seen','1\n');   // ふつうの流れで、断られたことを記録し終えた
  const root=rootNow();
  p.target=heads(root,git);replace(pending,p);
  // On local inconsistency or incomplete publication do not export an unknown state.
  if(!r.ok&&r.stage!=='held_same_day'&&r.stage!=='refused_saved'&&r.stage!=='halted'&&!equal(p.target,base))return halt('mirror-halted.json','local_unverified_change');
  if(r.stage==='halted'&&r.reason_class==='inconsistent')return {...r,built};
  const m=syncPending({root,config,git,p,pending,remote:base});
  if(!m.ok){if(m.inconsistent)return {...halt('mirror-halted.json','mirror_remote_mismatch'),mirror:m,built};notify(sig('stopped','transient'));return {...r,built,ok:false,stage:'mirror_failed',mirror:m};}
  unlinkSync(pending);if(r.ok||['refused_saved','held_same_day'].includes(r.stage))finish(r.ok?'complete':'refused');return {...r,built,mirror:m};
 }finally{try{const c=await sender?.close();if(c&&(!c.ended||c.left||c.unknown||c.logFailed))process.stdout.write('VH_LIVE '+JSON.stringify(c)+'\n');}catch{process.stdout.write('VH_LIVE close_failed\n');}finally{release();}}
}
// 一時フォルダは掃除で消えることがあるので、記録一式を決まった場所へ写し、確かめてから切り替える。元は消さない。
// うまくいかない時は、その日の取得を優先して、今までの場所のまま動かす
function moveStore(control,dir){
 const old=Object.fromEntries(['TEMP','TMP','TMPDIR'].map(k=>[k,process.env[k]])),back=()=>{for(const [k,v] of Object.entries(old))if(v===undefined)delete process.env[k];else process.env[k]=v;};
 try{
  mkdirSync(dir,{recursive:true});const store=realpathSync(dir),flat=x=>x.replaceAll('\\','/').toLowerCase().replace(/\/+$/,''),ctl=flat(realpathSync(control));
  // 実際の場所が、書かれた場所と同じで、管理用のフォルダと重ならない時だけ使う（リンクやジャンクションは使わない）
  if(flat(store)!==flat(dir)||ctl===flat(store)||ctl.startsWith(flat(store)+'/')||flat(store).startsWith(ctl+'/'))throw Error('store_not_plain');
  const cur=join(control,'current.json'),was=read(cur).root,use=to=>{appendFileSync(join(control,'roots.log'),to+'\n');replace(cur,{root:to});};
  // 元が消えている時は、残った写しを推測で使わない。そのまま進み、送り先との照合ができずに止まって知らせる
  if(!existsSync(was))throw Error('store_lost');
  if(dirname(realpathSync(was))!==store){
   const root=realpathSync(was),same=fingerprint(root);let to=null;
   // 前に写し終えた直後で止まっていたら、中身が同じ時だけそれを使う。違えば触らず、別の名前で写し直す
   const names=[basename(root),...Array.from({length:3},(_,i)=>basename(root)+'-copy'+(i+2))];
   for(const n of names)if(existsSync(join(store,n))&&fingerprint(join(store,n))===same){to=join(store,n);break;}
   if(!to){
    const free=names.find(n=>!existsSync(join(store,n)));if(!free||readdirSync(store).filter(n=>n.startsWith('copying-')).length>=3)throw Error('store_needs_person');   // 失敗の残りを増やし続けない
    const part=join(store,'copying-'+Date.now()+'-'+process.pid);cpSync(root,part,{recursive:true,errorOnExist:true,preserveTimestamps:true});
    if(fingerprint(part)!==same)throw Error('copy_mismatch');
    to=join(store,free);renameSync(part,to);
   }
   use(to);
  }
  for(const k of ['TEMP','TMP','TMPDIR'])process.env[k]=store;
  if(realpathSync(tmpdir())!==store)throw Error('store_not_used');
  process.stdout.write('VH_STORE ok\n');
 }catch(e){
  back();process.stdout.write('VH_STORE kept_old '+(/^[a-z_]+$/.test(e.message)?e.message:'error')+'\n');
  // 前に切り替え済みなのに今回だけ失敗した時は、切り替え先のまま使う
  try{const r=realpathSync(read(join(control,'current.json')).root);if(dirname(r)!==realpathSync(tmpdir()))for(const k of ['TEMP','TMP','TMPDIR'])process.env[k]=dirname(r);}catch{}
 }
}
function fingerprint(dir){
 const h=createHash('sha256'),walk=(d,rel)=>{for(const e of readdirSync(d,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:1)){const p=join(d,e.name),r=rel+'/'+e.name;if(!e.isDirectory()&&!e.isFile())throw Error('unexpected_link');if(e.isDirectory()){h.update('d'+r+'\n');walk(p,r);}else{const b=readFileSync(p);h.update('f'+r+' '+b.length+'\n');h.update(b);}}};
 walk(dir,'');return h.digest('hex');
}
const holdOf=root=>{try{return read(join(root,'state','hold.json'));}catch{return null;}};
function refusedSaved(root,date,segment){const h=holdOf(root);return h?.stage==='refused_saved'&&h.run===runOf(date,segment);}
function deniedToday(root,date){const h=holdOf(root);return h?.stage==='refused_saved'&&String(h.run).startsWith('trial-'+date.replaceAll('-',''));}
function completed(root,date,segment){try{const c=read(join(root,'state',runOf(date,segment),'complete.json'));return c.stage==='complete'&&c.privateReadback===true&&c.publicReadback===true?c:null;}catch{return null;}}
// 途中で止まった起動が残した、この回の記録。書きかけの最後の行は捨てる。一番長く残っている物を使う
function leftover(control,date,segment){
 const log=join(control,'roots.log'),run=runOf(date,segment),roots=[read(join(control,'current.json')).root,...(existsSync(log)?readFileSync(log,'utf8').split('\n').filter(Boolean):[])];
 let best=null;
 for(const root of new Set(roots)){
  const p=join(root,'engine','runs','trial',date,'seg'+segment,run,'ledger.jsonl');if(!existsSync(p))continue;
  const b=readFileSync(p),kept=b.subarray(0,b.lastIndexOf(10)+1);let mine;
  try{mine=kept.toString('utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l)).filter(r=>r.run_id===run);}catch{continue;}
  if(mine[0]?.type!=='roster_snapshot'||mine.some(r=>['access_denied','roster_failed'].includes(r.type)))continue;
  if(!best||kept.length>best.length)best=kept;
 }
 return best;
}
function syncPending({root,config,git,p,pending,remote}){
 for(const side of ['private','public']){
  const dir=join(root,side+'.git'),target=config.remotes[side];let stage='push';
  try{
   if(remote[side]!==p.target[side]){
    assertRemoteHead(git,side,dir,target,remote[side]);
    git(side,dir,['push','--porcelain',target.url,'refs/heads/main:refs/heads/'+target.branch]);
   }
   stage='readback';assertRemoteHead(git,side,dir,target,p.target[side]);
   p.verified[side]=true;replace(pending,p);
  }catch(e){return {ok:false,store:side,stage,...(e.message==='remote_ref_mismatch'?{inconsistent:true}:{})};}
 }
 return {ok:true};
}

// ---- CLI (Surface). Not run in tests. ----
const isMain=process.argv[1]!==undefined&&import.meta.url===pathToFileURL(process.argv[1]).href;
if(isMain){
 const seg=Number(process.argv[process.argv.indexOf('--segment')+1]);
 const config=loadConfig(new URL('./surface-config.json',import.meta.url));
 validateInstallConfig(config);
 const here=fileURLToPath(new URL('.',import.meta.url));                           // C:\\... on Windows (umi rev5 point 3)
 const {envs,git}=sideRunners({source:process.env,config,launch:spawnSync});
 const head=spawnSync('git',['-C',here,'rev-parse','HEAD'],{encoding:'utf8',env:envs.private});
 if(head.status!==0||!HEX40.test(head.stdout.trim()))throw Error('installed_commit_unverified');
 const dirty=spawnSync('git',['-C',here,'status','--porcelain','--untracked-files=no'],{encoding:'utf8',env:envs.private});
 if(dirty.status!==0||dirty.stdout.trim()!=='')throw Error('installed_checkout_dirty');
 const now=Date.now(),date=jst(now).date;
 const eligible=config.raceDays.includes(date)&&[1,2].includes(seg);
 const delivery=eligible?createDelivery({outbox:config.outbox,slot:date+'-'+seg,publish:signalPublisher({remote:config.remotes.signal,git})}):null;
 const clock={now:()=>Date.now(),sleepUntil:t=>new Promise(r=>setTimeout(r,Math.max(0,t-Date.now())))};
 const live=eligible&&config.live_head===true&&config.all_races_from!==undefined&&date+'-'+seg>=config.all_races_from?()=>startLive({url:config.remotes.public.url,env:envs.public,log:join(config.control,'live-head.log')}):null;
 runSlot({live,config,segment:seg,now,installedCommit:head.stdout.trim(),fetch:globalThis.fetch,notify:delivery?.notify??(()=>{}),git,clock})
  .then(async r=>{if(delivery&&!delivery.flush()){process.stdout.write('VH_SIGNAL_PENDING\n');process.exitCode=1;}process.stdout.write('VH_SLOT '+(r.ok?'ok':r.stage??'stopped')+' series=trial counts_for_500R=false\n');if(!r.ok&&!['not_race_day'].includes(r.stage))process.exitCode=1;})
  .catch(()=>{process.stdout.write('VH_SLOT error\n');process.exitCode=1;});
}

