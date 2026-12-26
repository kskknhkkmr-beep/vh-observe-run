// Kuro (2026-12-21): Surface entry point — the one file the Windows task calls once per slot.
//   node surface-run.mjs --segment 1|2
// Order (umi rev2/rev3): race day -> started -> version + time/slot -> build acquisition parts -> run -> mirror.
// Development only: no real fetch, GitHub push or hub-signal write happens in tests (all injected).
// Real use needs separate owner approval (connection test, keys, enabling the task).
import {readFileSync,existsSync,writeFileSync,unlinkSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {validateRemoteConfig,sideRunners,mirror,signalPublisher,createDelivery,heads,remoteHeads,assertRemoteHead,keyPath} from './remote-wire.mjs';
export {mirror} from './remote-wire.mjs';
import {jst,PIN,PACKAGE_SHA} from './surface-start-gate.mjs';
import {runAutoSlot,buildSignal} from './auto-resume.mjs';
import {liveDeps} from './live-bridge.mjs';
import {putNew,replace,read,acquireLock} from './durable-state.mjs';

// Same start cutoffs as surface-start-gate (09:20–09:30, 11:50–12:00 JST).
// 昼の始まりは、昼休みの切れ目（午前の最後の取得 11:45 まで、午後の最初の準備 11:58 から）に合わせる
const SLOT={1:{start:560,cutoff:570},2:{start:710,cutoff:720}};
const HEX40=/^[0-9a-f]{40}$/;
const realDay=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;

export function loadConfig(p){
 const c=JSON.parse(readFileSync(p,'utf8'));
 const ok=c&&typeof c.control==='string'&&HEX40.test(c.expectedCommit??'')&&Array.isArray(c.raceDays)&&c.raceDays.length>0&&c.raceDays.every(realDay)&&new Set(c.raceDays).size===c.raceDays.length
  &&validateRemoteConfig(c.remotes)&&typeof c.outbox==='string'&&!Object.hasOwn(c,'sshKey')
  // Trial label (owner 12/21 13:26: the 12/26-28 records are a trial and do not count toward 500R).
  &&c.series==='trial'&&c.counts_for_500R===false
  // 書かなければ今までどおり1レース。書けば、その回（例 2026-12-27-2 ＝12/27の昼）から後は全レース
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
}
export async function runSlot({config,segment,now=Date.now(),installedCommit,fetch,notify,git,clock,policyBase={}}){
 const t=jst(now),date=t.date,s=SLOT[segment],control=config.control;
 if(!config.raceDays.includes(date))return {ok:false,stage:'not_race_day'};
 if(!s)return {ok:false,stage:'bad_segment'};
 let release;
 try{release=acquireLock(join(control,'surface-slot-lock.sqlite'));}catch(e){return {ok:false,stage:'busy_or_interrupted'};}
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
  if(t.minute<s.start||t.minute>=s.cutoff)return {ok:false,stage:'outside_window',built:0};
  const claim=join(control,'surface-slot-'+date+'-'+segment+'.claim');
  try{putNew(claim,'claimed\n');}catch{return {ok:false,stage:'duplicate_or_claim_failed',built:0};}
  const rootNow=()=>read(join(control,'current.json')).root;
  const pending=join(control,'mirror-pending.json');
  const baseRoot=rootNow();
  let base,remote,p;
  const failure=(stage='mirror_preflight_failed')=>{notify(sig('stopped','transient'));return {ok:false,stage,built:0};};
  try{
   base=heads(baseRoot,git);remote=remoteHeads(baseRoot,config.remotes,git);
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
  let built=0;
  const actual=jst(clock.now());if(actual.date!==date||actual.minute<s.start||actual.minute>=s.cutoff)return {ok:false,stage:'missed_start_after_preparation',built};
  // Persist exact pre-observation basis before generating any local data.
  p={date,segment,base,target:null,verified:{}};putNew(pending,JSON.stringify(p)+'\n');
  const observe=()=>{const actual=jst(clock.now());if(actual.date!==date||actual.minute<s.start||actual.minute>=s.cutoff)throw Error('missed_start_after_preparation');built++;return {...liveDeps({fetch,clock}),...(config.all_races_from!==undefined&&date+'-'+segment>=config.all_races_from?{maxRaces:Infinity}:{})};};
  const policy={mode:'offline-only',enabled:true,approvedDates:config.raceDays,genesisApproved:true,...policyBase,...(config.initialBases?{initialBases:config.initialBases}:{})};
  const seenNotify=event=>{if(event.event!=='started')notify(event);};
  const r=await runAutoSlot({control,policy,now,segment,commit:PIN,packageSha:PACKAGE_SHA,notify:seenNotify,observe});
  const root=rootNow();
  p.target=heads(root,git);replace(pending,p);
  // On local inconsistency or incomplete publication do not export an unknown state.
  if(!r.ok&&r.stage!=='held_same_day'&&r.stage!=='refused_saved'&&r.stage!=='halted'&&!equal(p.target,base))return halt('mirror-halted.json','local_unverified_change');
  if(r.stage==='halted'&&r.reason_class==='inconsistent')return {...r,built};
  const m=syncPending({root,config,git,p,pending,remote:base});
  if(!m.ok){if(m.inconsistent)return {...halt('mirror-halted.json','mirror_remote_mismatch'),mirror:m,built};notify(sig('stopped','transient'));return {...r,built,ok:false,stage:'mirror_failed',mirror:m};}
  unlinkSync(pending);return {...r,built,mirror:m};
 }finally{release();}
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
 runSlot({config,segment:seg,now,installedCommit:head.stdout.trim(),fetch:globalThis.fetch,notify:delivery?.notify??(()=>{}),git,clock})
  .then(r=>{if(delivery&&!delivery.flush()){process.stdout.write('VH_SIGNAL_PENDING\n');process.exitCode=1;}process.stdout.write('VH_SLOT '+(r.ok?'ok':r.stage??'stopped')+' series=trial counts_for_500R=false\n');if(!r.ok&&!['not_race_day'].includes(r.stage))process.exitCode=1;})
  .catch(()=>{process.stdout.write('VH_SLOT error\n');process.exitCode=1;});
}

