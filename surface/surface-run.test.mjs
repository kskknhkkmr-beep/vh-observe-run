import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {localGit} from './local-transaction.mjs';
import {initControl,fileNotifier} from './auto-resume.mjs';
import {runSlot,loadConfig} from './surface-run.mjs';
import {TARGETS} from './remote-wire.mjs';
// Kuro entry-point tests (2026-12-21). Fake fetch, local remotes only. No network.
const days=['2026-12-26','2026-12-27'],C='a'.repeat(40);
const at=(d,t)=>Date.parse(d+'T'+t+':00+09:00');
const ID='202606050501';
const page=b=>({status:200,ok:true,headers:{get:()=>'text/html; charset=utf-8'},arrayBuffer:async()=>new TextEncoder().encode(b).buffer});
function site(){const calls=[];const f=async u=>{calls.push(u);
 if(u.includes('/race/list/'))return page(`<a href="/race/${ID}/">R</a>`);
 if(u.includes('shutuba'))return page(`<div>09:40発走</div><table><tr class="HorseList"><td class="Waku1">1</td><td><a id="db_2026100001" href="#">x</a></td></tr></table>`);
 if(u.includes('api_get_jra_odds'))return page('{"data":{"odds":{"1":{"01":["2.9"]}}}}');
 return {...page(''),status:404,ok:false};};f.calls=calls;return f;}
const sim=s=>{let n=s;return {now:()=>n,sleepUntil:async t=>{n=Math.max(n,t);}};};
const git=(cwd,args)=>spawnSync('git',args,{cwd,encoding:'utf8',env:{...process.env,GIT_ALLOW_PROTOCOL:'file'}});
const scopedGit=(side,cwd,args)=>{const r=git(cwd,args);if(r.status!==0||r.error)throw Error('local_git_failed');return r.stdout;};
function setup(t){
 const root=mkdtempSync(join(tmpdir(),'vh-connection-fixture-')),control=mkdtempSync(join(tmpdir(),'vh-auto-control-')),rem=mkdtempSync(join(tmpdir(),'vh-remotes-'));
 t.after(()=>{const l=join(control,'roots.log');for(const d of [root,rem,...(existsSync(l)?readFileSync(l,'utf8').split('\n').filter(Boolean):[])])rmSync(d,{recursive:true,force:true});rmSync(control,{recursive:true,force:true});});
 const g=localGit(root);
 for(const n of ['private','public']){const repo=join(root,n+'.git'),w=join(root,n+'-initial');g(root,'init','--bare','--initial-branch=main',repo);g(root,'init','-b','main',w);const f=n==='public'?'heads-trial.jsonl':'README.md';writeFileSync(join(w,f),n==='public'?'':'fictional only');g(w,'add','--',f);g(w,'commit','-m','fictional genesis');g(w,'push',repo,'HEAD:refs/heads/main');
  assert.equal(git(rem,['clone','-q','--bare',repo,join(rem,n+'.git')]).status,0);
  if(n==='public')assert.equal(git(join(rem,n+'.git'),['branch','vh-trial-head','main']).status,0);}
 initControl(control,root);
 const outbox=join(control,'outbox');
 const config={control,expectedCommit:C,raceDays:days,remotes:{private:{url:join(rem,'private.git'),branch:'main'},public:{url:join(rem,'public.git'),branch:'vh-trial-head'}},outbox,sshKey:'C:/Users/x/.ssh/k'};
 const ref=p=>git(p,['rev-parse','refs/heads/main']).stdout.trim();
 const sig=()=>existsSync(outbox)?readdirSync(outbox).sort().map(n=>JSON.parse(readFileSync(join(outbox,n),'utf8')).event):[];
 return {root,control,rem,config,ref,sig,notify:fileNotifier(outbox)};
}
const go=(f,o={})=>{const fetch=o.fetch??site();return runSlot({config:f.config,segment:1,now:at(days[0],'09:20'),installedCommit:C,fetch,notify:f.notify,git:scopedGit,clock:sim(at(days[0],'09:20')),...o}).then(r=>({r,fetch}));};
test('E1 not a race day: no signal, no fetch, nothing built',async t=>{
 const f=setup(t);const {r,fetch}=await go(f,{now:at('2026-12-28','09:20')});
 assert.equal(r.stage,'not_race_day');assert.equal(fetch.calls.length,0);assert.deepEqual(f.sig(),[]);
});
test('E2 installed commit differs from the merged commit: started then halted, nothing fetched',async t=>{
 const f=setup(t);const {r,fetch}=await go(f,{installedCommit:'b'.repeat(40)});
 assert.equal(r.stage,'version_mismatch');assert.equal(fetch.calls.length,0);assert.deepEqual(f.sig(),['started','halted']);
 const again=await go(f,{installedCommit:'b'.repeat(40),segment:2,now:at(days[0],'12:50')});assert.equal(again.r.stage,'version_mismatch');assert.deepEqual(f.sig(),['started','halted']); // once only
});
test('E3 outside the slot window (too early / too late): started only, acquisition parts never built',async t=>{
 for(const time of ['09:10','09:31']){const f=setup(t);const {r,fetch}=await go(f,{now:at(days[0],time)});
  assert.equal(r.built,0);assert.equal(fetch.calls.length,0);assert.deepEqual(f.sig(),['started']);}
});
test('E4 normal slot: fetch through v0.4.3, save locally, then mirror both stores fast-forward to the remotes',async t=>{
 const f=setup(t);const {r,fetch}=await go(f);
 assert.equal(r.ok,true);assert.equal(r.built,1);assert.ok(fetch.calls.length>=3);assert.deepEqual(r.mirror,{ok:true});
 assert.equal(git(f.config.remotes.private.url,['rev-parse','refs/heads/main']).stdout.trim(),f.ref(join(f.root,'private.git')));
 assert.equal(git(f.config.remotes.public.url,['rev-parse','refs/heads/vh-trial-head']).stdout.trim(),f.ref(join(f.root,'public.git')));
});
test('E5 remote changed by someone else: no force push, local kept, stopped is signalled',async t=>{
 const f=setup(t);const w=mkdtempSync(join(tmpdir(),'vh-w-'));t.after(()=>rmSync(w,{recursive:true,force:true}));
 git(w,['clone','-q',f.config.remotes.private.url,'x']);writeFileSync(join(w,'x','other.txt'),'x');git(join(w,'x'),['add','other.txt']);
 git(join(w,'x'),['-c','user.name=t','-c','user.email=t@t','commit','-qm','other']);git(join(w,'x'),['push','-q','origin','HEAD:main']);
 const before=f.ref(f.config.remotes.private.url);const {r}=await go(f);
 assert.equal(r.ok,false);assert.equal(r.stage,'mirror_remote_mismatch');assert.equal(r.built,0);assert.equal(f.ref(f.config.remotes.private.url),before);
 assert.deepEqual(f.sig(),['started','halted']);
});
test('E6 config is checked strictly',t=>{
 const d=mkdtempSync(join(tmpdir(),'vh-cfg-'));t.after(()=>rmSync(d,{recursive:true,force:true}));
 const ok={control:'x',expectedCommit:C,raceDays:['2026-12-26'],remotes:Object.fromEntries(Object.entries(TARGETS).map(([n,r])=>[n,{...r,sshKey:'C:/test/'+n} ])),outbox:'o',series:'trial',counts_for_500R:false};
 writeFileSync(join(d,'c.json'),JSON.stringify(ok));assert.equal(loadConfig(join(d,'c.json')).control,'x');
 for(const bad of [{},{...ok,expectedCommit:'abc'},{...ok,raceDays:['2026/12/26']},{...ok,remotes:{private:'a',public:'b'}},{...ok,remotes:{...ok.remotes,public:{url:'b',branch:'main'}}},{...ok,remotes:{...ok.remotes,public:{url:'b',branch:'x y'}}},{...ok,raceDays:[]},{...ok,raceDays:['2026-13-99']},{...ok,raceDays:['2026-02-30']},{...ok,series:undefined},{...ok,series:'main'},{...ok,counts_for_500R:true},{...ok,counts_for_500R:undefined},{...ok,counts_for_500R:'false'}]){
  writeFileSync(join(d,'c.json'),JSON.stringify(bad));assert.throws(()=>loadConfig(join(d,'c.json')));}
});

test('E7 a remote left behind catches up at the next race-day slot even when the gate refuses',async t=>{
 const f=setup(t);
 const w=join(f.rem,'private.git');const {spawnSync:sp}=await import('node:child_process');
 // make the private remote unwritable for one slot by pointing it at a missing path
 const good=f.config.remotes.private.url;f.config.remotes.private={url:join(f.rem,'missing.git'),branch:'main'};
 const a=await go(f);assert.equal(a.r.stage,'mirror_preflight_failed');assert.equal(a.r.built,0);
 f.config.remotes.private={url:good,branch:'main'};
 const b=await go(f,{now:at(days[0],'12:50'),segment:2,clock:sim(at(days[0],'12:50'))});
 assert.equal(b.r.built,1);assert.deepEqual(b.r.mirror,{ok:true});
 assert.equal(f.ref(good),f.ref(join(f.cur?f.cur():JSON.parse(readFileSync(join(f.control,'current.json'),'utf8')).root,'private.git')));
});
test('E8 the CLI uses a Windows-safe path and the reviewed git environment; failures give a non-zero exit',()=>{
 const src=readFileSync(new URL('./surface-run.mjs',import.meta.url),'utf8');
 assert.ok(src.includes("fileURLToPath(new URL('.',import.meta.url))")&&!src.includes(".pathname"));
 assert.ok(src.includes('sideRunners({source:process.env,config,launch:spawnSync})'));
 assert.ok(src.includes("process.exitCode=1;})"));
});

test('E9 explicit remote readback mismatch makes a durable halt, later slot builds no acquisition',async t=>{
 const f=setup(t);let called=0;
 const fault=(side,cwd,args)=>{if(side==='private'&&args[0]==='ls-remote'){called++;if(called===2)return 'b'.repeat(40)+'\trefs/heads/main';}return scopedGit(side,cwd,args);};
 const a=await go(f,{git:fault});assert.equal(a.r.mirror.inconsistent,true);assert.equal(called,2);assert.ok(existsSync(join(f.control,'mirror-halted.json')));assert.deepEqual(f.sig(),['started','halted']);
 const b=await go(f,{segment:2,now:at(days[0],'12:50'),git:()=>{throw Error('no mirror allowed');}});assert.equal(b.r.stage,'mirror_halted');assert.equal(b.fetch.calls.length,0);
});
test('E10 delayed notification preparation must not start acquisition beyond cutoff',async t=>{
 const f=setup(t);const a=await go(f,{clock:sim(at(days[0],'09:31'))});assert.equal(a.fetch.calls.length,0);assert.equal(a.r.built,0);
});

test('E11 partial remote push is recovered before the next observation; same slot cannot retry',async t=>{
 const f=setup(t);let fail=true;
 const fault=(side,dir,args)=>{if(side==='public'&&args[0]==='push'&&fail)throw Error('fictional_failure');return scopedGit(side,dir,args);};
 const a=await go(f,{git:fault});assert.equal(a.r.stage,'mirror_failed');assert.equal(a.r.built,1);
 assert.ok(existsSync(join(f.control,'mirror-pending.json')));
 const dup=await go(f,{git:()=>{throw Error('no git');}});assert.equal(dup.r.built,0);assert.equal(dup.fetch.calls.length,0);
 fail=false;
 const order=[];const fetch=site();const logFetch=async u=>{order.push('fetch');return fetch(u);};
 const b=await go(f,{segment:2,now:at(days[0],'12:50'),clock:sim(at(days[0],'12:50')),fetch:logFetch,git:(side,dir,args)=>{order.push(side+':'+args[0]);return fault(side,dir,args);}});
 assert.equal(b.r.ok,true);assert.ok(order.indexOf('public:push')>=0);assert.ok(order.indexOf('fetch')>order.indexOf('public:push'));assert.equal(existsSync(join(f.control,'mirror-pending.json')),false);
});
test('E12 halted marker written before notification is replayed; no observation',async t=>{
 const f=setup(t);const signal={v:1,project:'value-horse',series:'trial',event:'halted',date:days[0],segment:1,reason_class:'inconsistent',http_status:null,consecutive_denied:0};
 writeFileSync(join(f.control,'mirror-halted.json'),JSON.stringify({date:days[0],segment:1,signal}));
 const a=await go(f,{segment:2,now:at(days[0],'12:50'),git:()=>{throw Error('no git');}});assert.equal(a.r.stage,'mirror_halted');assert.equal(a.fetch.calls.length,0);assert.deepEqual(f.sig(),['halted']);
 const b=await go(f,{segment:2,now:at(days[0],'12:50')});assert.equal(b.r.stage,'mirror_halted');assert.deepEqual(f.sig(),['halted']);
});

test('E13 concurrent slot lock blocks acquisition; released lock permits next slot',async t=>{
 const {acquireLock}=await import('./durable-state.mjs');const f=setup(t);
 const release=acquireLock(join(f.control,'surface-slot-lock.sqlite'));
 try{const a=await go(f);assert.equal(a.r.stage,'busy_or_interrupted');assert.equal(a.fetch.calls.length,0);}finally{release();}
 const b=await go(f);assert.equal(b.r.ok,true);
});
test('E14 owner clear interrupted before notification remains blocked and explicit later review is required',async t=>{
 const {clearHalt}=await import('./auto-resume.mjs');const f=setup(t);
 const signal={v:1,project:'value-horse',series:'trial',event:'halted',date:days[0],segment:1,reason_class:'inconsistent',http_status:null,consecutive_denied:0};
 writeFileSync(join(f.control,'mirror-halted.json'),JSON.stringify({date:days[0],segment:1,signal}));
 assert.throws(()=>clearHalt({control:f.control,date:days[0],segment:2,marker:'mirror-halted.json',notify:f.notify}));
 assert.throws(()=>clearHalt({control:f.control,date:days[0],segment:2,marker:'mirror-halted.json',reviewed:true,notify:()=>{throw Error('offline failure');}}));
 const a=await go(f,{segment:2,now:at(days[0],'12:50')});assert.equal(a.r.stage,'clear_interrupted');assert.equal(a.fetch.calls.length,0);
 clearHalt({control:f.control,date:days[0],segment:2,marker:'mirror-halted.json',reviewed:true,notify:f.notify});
 const b=await go(f,{segment:2,now:at(days[0],'12:50'),clock:sim(at(days[0],'12:50'))});assert.equal(b.r.ok,true);assert.deepEqual(f.sig(),['halted','resumed','started']);
});
