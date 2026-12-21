import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {localGit} from './local-transaction.mjs';
import {PIN,PACKAGE_SHA} from './surface-start-gate.mjs';
import {runAutoSlot,initControl,fileNotifier,buildSignal,missingCheck,toWire,clearHalt} from './auto-resume.mjs';
// Kuro auto-resume / notification tests (2026-12-21). Fictional local Git only. No network.
const days=['2026-12-26','2026-12-27','2027-01-04','2027-01-05','2027-01-10'];
const policy={mode:'offline-only',enabled:true,approvedDates:days,genesisApproved:true};
const at=(date,time='09:20')=>Date.parse(date+'T'+time+':00+09:00');
function setup(t){
 const root=mkdtempSync(join(tmpdir(),'vh-connection-fixture-'));
 const control=mkdtempSync(join(tmpdir(),'vh-auto-control-'));
 t.after(()=>{const l=join(control,'roots.log');for(const d of [root,...(existsSync(l)?readFileSync(l,'utf8').split('\n').filter(Boolean):[])])rmSync(d,{recursive:true,force:true});rmSync(control,{recursive:true,force:true});});
 const g=localGit(root);
 for(const n of ['private','public']){
  const repo=join(root,n+'.git'),w=join(root,n+'-initial');
  g(root,'init','--bare','--initial-branch=main',repo);g(root,'init','-b','main',w);
  const f=n==='public'?'heads-trial.jsonl':'README.md';
  writeFileSync(join(w,f),n==='public'?'':'fictional only');g(w,'add','--',f);
  g(w,'commit','-m','fictional genesis');g(w,'push',repo,'HEAD:refs/heads/main');
 }
 initControl(control,root);
 const outbox=join(control,'outbox'),notify=fileNotifier(outbox);
 const slot=(date,segment=1,o={})=>runAutoSlot({control,policy,now:at(date,segment===1?'09:20':'12:50'),segment,commit:PIN,packageSha:PACKAGE_SHA,notify,...o});
 const signals=()=>existsSync(outbox)?readdirSync(outbox).sort().map(n=>JSON.parse(readFileSync(join(outbox,n),'utf8'))).filter(x=>x.event!=='started'):[];
 const all=()=>existsSync(outbox)?readdirSync(outbox).sort().map(n=>JSON.parse(readFileSync(join(outbox,n),'utf8'))):[];
 const cur=()=>JSON.parse(readFileSync(join(control,'current.json'),'utf8')).root;
 const state=()=>JSON.parse(readFileSync(join(control,'resume.json'),'utf8'));
 return {root,control,slot,signals,all,cur,state};
}

test('R1 refusal: stop and notify; the same day is not resumed',async t=>{
 const f=setup(t);
 assert.equal((await f.slot(days[0],1)).ok,true);
 const r=await f.slot(days[0],2,{status:403});assert.equal(r.ok,false);
 assert.deepEqual(f.signals().map(s=>[s.event,s.reason_class,s.http_status]),[['stopped','refused',403]]);
 assert.equal((await f.slot(days[0],2)).stage,'held_same_day');
 assert.equal(f.signals().length,1);assert.equal(f.state().consecutiveDenied,1);
});
test('R2 refusal: the next race day resumes automatically, notifies, and a success resets the count',async t=>{
 const f=setup(t);
 await f.slot(days[0],1);await f.slot(days[0],2,{status:429});const before=f.cur();
 const r=await f.slot(days[1],1);assert.equal(r.ok,true);assert.equal(r.resumedFrom,'refused');
 assert.notEqual(f.cur(),before);assert.equal(f.state().consecutiveDenied,0);
 assert.deepEqual(f.signals().map(s=>s.event),['stopped','resumed']);
 assert.equal((await f.slot(days[1],2)).ok,true); // normal run continues in the successor
});
test('R3 two consecutive refused race days halt for good, and the halt survives a restart',async t=>{
 const f=setup(t);
 await f.slot(days[0],1);await f.slot(days[0],2,{status:403});
 const r=await f.slot(days[1],1,{status:403});assert.equal(r.stage,'halted');assert.equal(f.state().consecutiveDenied,2);
 assert.deepEqual(f.signals().map(s=>s.event),['stopped','resumed','halted']);
 // New process (restart): reads only the files on disk.
 const code=`import {runAutoSlot} from ${JSON.stringify(new URL('./auto-resume.mjs',import.meta.url).href)};
 const r=await runAutoSlot({control:${JSON.stringify(f.control)},policy:${JSON.stringify(policy)},now:${at(days[2])},segment:1,commit:'x',packageSha:'x',notify:()=>{throw Error('no')}});
 process.stdout.write(r.stage);`;
 const p=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8'});
 assert.equal(p.stdout,'halted');assert.equal(f.signals().length,3);
});
test('R4 a failed day between refusals does not count as consecutive; the counter is kept on disk',async t=>{
 const f=setup(t);
 await f.slot(days[0],1);await f.slot(days[0],2,{status:403});
 assert.equal((await f.slot(days[1],1)).ok,true);              // resumed day succeeds -> reset
 await f.slot(days[2],1,{status:403});assert.equal(f.state().consecutiveDenied,1);
 const r=await f.slot(days[3],1);assert.equal(r.ok,true);assert.equal(f.state().consecutiveDenied,0);
});
test('R5 save failure before any push: next slot resumes in a successor at the last verified state',async t=>{
 const f=setup(t);
 assert.equal((await f.slot(days[0],1)).ok,true);
 const r=await f.slot(days[0],2,{fault:'private-push'});assert.equal(r.ok,false);
 assert.deepEqual(f.signals().map(s=>[s.event,s.reason_class]),[['stopped','transient']]);
 const n=await f.slot(days[1],1);assert.equal(n.ok,true);assert.equal(n.resumedFrom,'transient');
 assert.deepEqual(f.signals().map(s=>s.event),['stopped','resumed']);
});
test('R6 failure after the private push (stores no longer at the verified state): halt, no resume',async t=>{
 const f=setup(t);
 await f.slot(days[0],1);
 const r=await f.slot(days[0],2,{fault:'public-push'});assert.equal(r.ok,false);
 const n=await f.slot(days[1],1);assert.equal(n.stage,'halted');assert.equal(n.reason_class,'inconsistent');
 assert.equal(f.signals().at(-1).event,'halted');
});
test('R7 interrupted run (power loss leaves the lock): resume only after the continuity check',async t=>{
 const f=setup(t);
 await f.slot(days[0],1);writeFileSync(join(f.cur(),'state','active.json'),'{"run":"x"}');
 const n=await f.slot(days[0],2);assert.equal(n.ok,true);assert.equal(n.resumedFrom,'interrupted');
});
test('R8 tampered records: never resumed automatically',async t=>{
 const f=setup(t);
 await f.slot(days[0],1);writeFileSync(join(f.cur(),'engine','work','trial','prior.jsonl'),'tampered');
 const r=await f.slot(days[0],2);assert.equal(r.ok,false);
 const n=await f.slot(days[1],1);assert.equal(n.stage,'halted');
 assert.ok(f.signals().some(s=>s.event==='halted'&&s.reason_class==='inconsistent'));
});
test('N1 signals carry state only: fixed keys, no observation data, no credentials',async t=>{
 const f=setup(t);
 await f.slot(days[0],1);await f.slot(days[0],2,{status:403});await f.slot(days[1],1,{status:403});
 const files=readdirSync(join(f.control,'outbox')).map(n=>readFileSync(join(f.control,'outbox',n),'utf8'));
 for(const s of files){
  assert.deepEqual(Object.keys(JSON.parse(s)).sort(),['consecutive_denied','date','event','http_status','project','reason_class','segment','series','v']);
  for(const bad of ['FICTIONAL','FAKE-1','2.9','odds','horse_id','race_id','ssh','key','token','BEGIN'])assert.ok(!s.includes(bad),bad);
 }
 assert.throws(()=>buildSignal({event:'stopped',date:'2026-12-26',segment:1,reason_class:'refused',http_status:500,consecutive_denied:1}));
 assert.throws(()=>buildSignal({event:'note',date:'2026-12-26',segment:1,reason_class:'refused',consecutive_denied:0}));
});

test('U1 401: halt at once (no resume on the next race day), signal says unauthorized/401',async t=>{
 const f=setup(t);
 await f.slot(days[0],1);const r=await f.slot(days[0],2,{status:401});assert.equal(r.stage,'halted');assert.equal(r.reason_class,'unauthorized');
 assert.deepEqual(f.signals().map(s=>[s.event,s.reason_class,s.http_status]),[['halted','unauthorized',401]]);
 assert.equal((await f.slot(days[1],1)).stage,'halted');
});
test('S1 every slot on a race day first sends started; halted or non-race days send nothing',async t=>{
 const f=setup(t);
 await f.slot(days[0],1);await f.slot(days[0],2);
 assert.deepEqual(f.all().map(s=>[s.event,s.segment]),[['started',1],['started',2]]);
 assert.equal((await runAutoSlot({control:f.control,policy,now:at('2026-12-28'),segment:1,commit:'x',packageSha:'x',notify:()=>{throw Error('no');}})).stage,'not_race_day');
});
test('S2 hub-signal side watcher: missing only when started did not arrive, only on race days, only once',()=>{
 const st=buildSignal({event:'started',date:'2026-12-26',segment:1,reason_class:'none',consecutive_denied:0});
 assert.equal(missingCheck({signals:[st],date:'2026-12-26',segment:1,raceDays:days}),null);
 const m=missingCheck({signals:[st],date:'2026-12-26',segment:2,raceDays:days});assert.equal(m.event,'missing');assert.equal(m.segment,2);
 assert.equal(missingCheck({signals:[st,m],date:'2026-12-26',segment:2,raceDays:days}),null);
 assert.equal(missingCheck({signals:[],date:'2026-12-28',segment:1,raceDays:days}),null);
});
test('S3 writer side keeps only the 9 fields and rejects anything outside the fixed values',()=>{
 const w=JSON.parse(toWire({event:'stopped',date:'2026-12-26',segment:1,reason_class:'refused',http_status:403,consecutive_denied:1,odds:'2.9',token:'x'}));
 assert.deepEqual(Object.keys(w).sort(),['consecutive_denied','date','event','http_status','project','reason_class','segment','series','v']);
 assert.throws(()=>toWire({event:'stopped',date:'2026-12-26 x',segment:1,reason_class:'refused',consecutive_denied:1}));
});

test('S4 after a halt the watcher stays quiet (no missing every race day)',()=>{
 const h=buildSignal({event:'halted',date:'2026-12-26',segment:2,reason_class:'refused',http_status:403,consecutive_denied:2});
 for(const d of ['2026-12-27','2027-01-04'])for(const seg of [1,2])assert.equal(missingCheck({signals:[h],date:d,segment:seg,raceDays:days}),null);
});
test('S5 watcher script in a fake hub-signal checkout: writes one missing file, then nothing more; quiet after halt',async t=>{
 const {cpSync,mkdirSync:md}=await import('node:fs');
 const h=mkdtempSync(join(tmpdir(),'vh-hubsignal-'));t.after(()=>rmSync(h,{recursive:true,force:true}));
 md(join(h,'tools'));md(join(h,'vh'));cpSync(new URL('./signal.mjs',import.meta.url),join(h,'tools','vh-signal.mjs'));cpSync(new URL('./tools/vh-missing-check.mjs',import.meta.url),join(h,'tools','vh-missing-check.mjs'));
 writeFileSync(join(h,'vh','race-days.json'),JSON.stringify(days));
 const run=(now,seg=1)=>spawnSync(process.execPath,['tools/vh-missing-check.mjs'],{cwd:h,env:{PATH:process.env.PATH,VH_NOW:String(now),VH_SEGMENT:String(seg)},encoding:'utf8'});
 assert.equal(run(at(days[0],'09:45'),1).status,0);
 assert.deepEqual(readdirSync(join(h,'signal','vh')),['2026-12-26-seg1-missing.json']);
 assert.equal(run(at(days[0],'09:46'),1).status,0);assert.equal(readdirSync(join(h,'signal','vh')).length,1);
 writeFileSync(join(h,'signal','vh','x-halted.json'),toWire({event:'halted',date:days[0],segment:1,reason_class:'refused',http_status:403,consecutive_denied:2}));
 assert.equal(run(at(days[1],'09:45'),1).status,0);assert.equal(readdirSync(join(h,'signal','vh')).length,2);
 const w=JSON.parse(readFileSync(join(h,'signal','vh','2026-12-26-seg1-missing.json'),'utf8'));assert.equal(Object.keys(w).length,9);
});

test('W1 the slot comes from the schedule, not the clock: a run late into the afternoon still checks segment 1',async t=>{
 const {cpSync,mkdirSync:md}=await import('node:fs');
 const h=mkdtempSync(join(tmpdir(),'vh-hubsignal-'));t.after(()=>rmSync(h,{recursive:true,force:true}));
 md(join(h,'tools'));md(join(h,'vh'));cpSync(new URL('./signal.mjs',import.meta.url),join(h,'tools','vh-signal.mjs'));cpSync(new URL('./tools/vh-missing-check.mjs',import.meta.url),join(h,'tools','vh-missing-check.mjs'));
 writeFileSync(join(h,'vh','race-days.json'),JSON.stringify(['2027-01-11']));                 // a Monday race day
 md(join(h,'signal','vh'),{recursive:true});writeFileSync(join(h,'signal','vh','s1.json'),toWire({event:'started',date:'2027-01-11',segment:1,reason_class:'none',consecutive_denied:0}));
 const run=(now,seg)=>spawnSync(process.execPath,['tools/vh-missing-check.mjs'],{cwd:h,env:{PATH:process.env.PATH,VH_NOW:String(now),VH_SEGMENT:String(seg)},encoding:'utf8'});
 assert.equal(run(at('2027-01-11','14:30'),1).status,0);assert.equal(readdirSync(join(h,'signal','vh')).length,1); // late seg-1 run: started seen, nothing written
 assert.equal(run(at('2027-01-11','13:20'),2).status,0);assert.ok(readdirSync(join(h,'signal','vh')).includes('2027-01-11-seg2-missing.json'));
 assert.notEqual(run(at('2027-01-11','13:20'),undefined).status,0);                        // no slot given: refuse
 const yml=readFileSync(new URL('./hub-signal-watch.yml',import.meta.url),'utf8');
 assert.ok(yml.includes("cron: '45 0 * * *'")&&yml.includes("cron: '15 4 * * *'")&&!yml.includes('0,6'));
});
test('W2 after the owner resumes a halt, the watcher works again; a later halt silences it again',async t=>{
 const f=setup(t);
 await f.slot(days[0],1);await f.slot(days[0],2,{status:401});
 clearHalt({control:f.control,date:days[1],segment:1,notify:fileNotifier(join(f.control,'outbox'))});
 const sig=f.all();
 assert.equal(missingCheck({signals:sig,date:days[1],segment:1,raceDays:days}).event,'missing');
 assert.ok(existsSync(join(f.control,'halted-001.json'))&&!existsSync(join(f.control,'halted.json')));
 const h2=buildSignal({event:'halted',date:days[2],segment:1,reason_class:'inconsistent',consecutive_denied:0});
 assert.equal(missingCheck({signals:[...sig,h2],date:days[3],segment:1,raceDays:days}),null);
});

test('W3 owner resume after a 401 halt: the next race day runs again; broken records still halt',async t=>{
 const f=setup(t);
 await f.slot(days[0],1);await f.slot(days[0],2,{status:401});
 clearHalt({control:f.control,date:days[1],segment:1,notify:fileNotifier(join(f.control,'outbox'))});
 const r=await f.slot(days[1],1);assert.equal(r.ok,true);assert.equal(r.resumedFrom,'refused');
 const g=setup(t);await g.slot(days[0],1);writeFileSync(join(g.cur(),'engine','work','trial','prior.jsonl'),'tampered');await g.slot(days[0],2);await g.slot(days[1],1);
 clearHalt({control:g.control,date:days[2],segment:1,notify:fileNotifier(join(g.control,'outbox'))});
 assert.equal((await g.slot(days[2],1)).stage,'halted');
});

