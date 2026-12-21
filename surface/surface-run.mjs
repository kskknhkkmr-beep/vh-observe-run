// Kuro (2026-12-21): Surface entry point — the one file the Windows task calls once per slot.
//   node surface-run.mjs --segment 1|2
// Order (umi rev2/rev3): race day -> started -> version + time/slot -> build acquisition parts -> run -> mirror.
// Development only: no real fetch, GitHub push or hub-signal write happens in tests (all injected).
// Real use needs separate owner approval (connection test, keys, enabling the task).
import {readFileSync,existsSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {buildEntryEnv} from './git-entry-policy.mjs';
import {jst,PIN,PACKAGE_SHA} from './surface-start-gate.mjs';
import {runAutoSlot,buildSignal,fileNotifier} from './auto-resume.mjs';
import {liveDeps} from './live-bridge.mjs';

// Same start cutoffs as surface-start-gate (09:20–09:30, 12:50–13:00 JST).
const SLOT={1:{start:560,cutoff:570},2:{start:770,cutoff:780}};
const HEX40=/^[0-9a-f]{40}$/;
const realDay=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;

export function loadConfig(p){
 const c=JSON.parse(readFileSync(p,'utf8'));
 const ok=c&&typeof c.control==='string'&&HEX40.test(c.expectedCommit??'')&&Array.isArray(c.raceDays)&&c.raceDays.length>0&&c.raceDays.every(realDay)
  &&c.remotes&&['private','public'].every(n=>c.remotes[n]&&typeof c.remotes[n].url==='string'&&/^[A-Za-z0-9._-]+$/.test(c.remotes[n].branch??''))
  &&c.remotes.public.branch!=='main'&&typeof c.outbox==='string'&&typeof c.sshKey==='string'
  // Trial label (owner 12/21 13:26: the 12/26-28 records are a trial and do not count toward 500R).
  &&c.series==='trial'&&c.counts_for_500R===false;
 // The public store is a dedicated branch (never the code branch 'main' of vh-observe-run).
 if(!ok)throw Error('bad_config');
 return c;
}

// Mirror the local stores to their remotes (each to its own branch). Fast-forward only; never force.
export function mirror({root,remotes,git}){
 for(const n of ['private','public']){
  const r=git(join(root,n+'.git'),['push','--porcelain',remotes[n].url,'refs/heads/main:refs/heads/'+remotes[n].branch]);
  if(r.status!==0)return {ok:false,store:n};
 }
 return {ok:true};
}

export async function runSlot({config,segment,now=Date.now(),installedCommit,fetch,notify,git,clock,policyBase={}}){
 const t=jst(now),date=t.date;
 // 1. race day (nothing at all on other days)
 if(!config.raceDays.includes(date))return {ok:false,stage:'not_race_day'};
 // runAutoSlot sends 'started' first, then the inner gate checks hold/time/slot before anything is built.
 // 2. version: the installed checkout must be exactly the commit the owner merged (expectedCommit).
 if(installedCommit!==config.expectedCommit){
  const mark=join(config.control,'version-halted.json');
  if(existsSync(mark))return {ok:false,stage:'version_mismatch'};          // already reported once (umi rev5 point 6)
  writeFileSync(mark,JSON.stringify({date,segment,installedCommit:String(installedCommit).slice(0,40)})+'\n',{flag:'wx'});
  notify(buildSignal({event:'started',date,segment,reason_class:'none',consecutive_denied:0}));
  notify(buildSignal({event:'halted',date,segment,reason_class:'inconsistent',consecutive_denied:0}));
  return {ok:false,stage:'version_mismatch'};
 }
 // 3. time/slot is checked again by the inner gate; acquisition parts are built only inside the run (lazy).
 const s=SLOT[segment];if(!s)return {ok:false,stage:'bad_segment'};
 let built=0;
 const observe=()=>{built++;return liveDeps({fetch,clock});};
 const policy={mode:'offline-only',enabled:true,approvedDates:config.raceDays,genesisApproved:true,...policyBase,...(config.initialBases?{initialBases:config.initialBases}:{})};
 // The inner 03 gate keeps its own fictional-package pin; the real version check is step 2 above.
 const r=await runAutoSlot({control:config.control,policy,now,segment,commit:PIN,packageSha:PACKAGE_SHA,notify,observe});
 const out={...r,built};
 // Mirror on every race-day slot (even when the gate refused), so a remote left behind catches up (umi rev5 point 4).
 const root=JSON.parse(readFileSync(join(config.control,'current.json'),'utf8')).root;
 const m=mirror({root,remotes:config.remotes,git});
 if(!m.ok){notify(buildSignal({event:'stopped',date,segment,reason_class:'transient',consecutive_denied:0}));return {...out,ok:false,stage:'mirror_failed',mirror:m};} // umi rev5 point 1
 return {...out,mirror:m};
}

// ---- CLI (Surface). Not run in tests. ----
const isMain=process.argv[1]!==undefined&&import.meta.url===pathToFileURL(process.argv[1]).href;
if(isMain){
 const seg=Number(process.argv[process.argv.indexOf('--segment')+1]);
 const config=loadConfig(new URL('./surface-config.json',import.meta.url));
 const here=fileURLToPath(new URL('.',import.meta.url));                           // C:\\... on Windows (umi rev5 point 3)
 const env=buildEntryEnv(process.env,{root:config.control,key:config.sshKey,sshPath:'C:\\Windows\\System32\\OpenSSH\\ssh.exe'});
 const head=spawnSync('git',['-C',here,'rev-parse','HEAD'],{encoding:'utf8',env});
 const git=(cwd,args)=>spawnSync('git',args,{cwd,encoding:'utf8',env});
 const clock={now:()=>Date.now(),sleepUntil:t=>new Promise(r=>setTimeout(r,Math.max(0,t-Date.now())))};
 runSlot({config,segment:seg,installedCommit:head.stdout.trim(),fetch:globalThis.fetch,notify:fileNotifier(config.outbox),git,clock})
  .then(r=>{process.stdout.write('VH_SLOT '+(r.ok?'ok':r.stage??'stopped')+' series=trial counts_for_500R=false\n');if(!r.ok&&!['not_race_day'].includes(r.stage))process.exitCode=1;})
  .catch(()=>{process.stdout.write('VH_SLOT error\n');process.exitCode=1;});
}
