// 発走前の証拠を送る係の試験（手元の git だけ。通信なし）
import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync,spawn} from 'node:child_process';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,readdirSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {startLive,exact,LIVE_BRANCH} from './live-head.mjs';
const E={...process.env,GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@t',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@t'},g=(cwd,...a)=>{const r=spawnSync('git',a,{cwd,encoding:'utf8',env:E});if(r.status!==0)throw Error(r.stderr);return r.stdout;};
const nap=ms=>new Promise(f=>setTimeout(f,ms)),H=n=>({seq:n,hash:n.toString(16).padStart(64,'0'),run_id:'trial-202612272-1'});
function remote({slow=0,branch=LIVE_BRANCH}={}){const d=mkdtempSync(join(tmpdir(),'lr-')),w=join(d,'w'),b=join(d,'b.git');g(d,'init','-q','-b',branch,w);writeFileSync(join(w,'heads-live.jsonl'),'');g(w,'add','.');g(w,'commit','-qm','i');g(d,'clone','-q','--bare',w,b);
 if(slow)writeFileSync(join(b,'hooks','pre-receive'),'#!/bin/sh\nsleep '+slow+'\n',{mode:0o755});return {b,log:join(d,'log'),lines:()=>g(b,'show',LIVE_BRANCH+':heads-live.jsonl').split('\n').filter(Boolean).map(l=>JSON.parse(l)),notes:()=>existsSync(join(d,'log'))?readFileSync(join(d,'log'),'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l)):[]};}
test('順に送り、公開側には seq・hash・run_id だけが残る',async()=>{const r=remote(),l=startLive({url:r.b,log:r.log});l.push({...H(5),odds:'2.9'});await nap(900);l.push(H(9));await l.close();assert.deepEqual(r.lines(),[H(5),H(9)]);assert.deepEqual(r.notes().map(x=>x.result),['sent','sent']);});
test('送信が1回3秒かかっても、取得側は止まらない。たまった分は一番新しい先端1つで送る',async()=>{
 const r=remote({slow:3}),l=startLive({url:r.b,log:r.log});let worst=0,last=Date.now();const t=setInterval(()=>{const n=Date.now();worst=Math.max(worst,n-last-20);last=n;},20);
 for(let i=1;i<=6;i++){l.push(H(i));await nap(300);}clearInterval(t);assert.ok(worst<250,'取得側の止まり '+worst+'ms');await l.close();const got=r.lines();assert.deepEqual(got.at(-1),H(6));assert.ok(got.length<6);
});
test('送り先が無い・断られる時：記録に残し、すぐ終わる。取得側は例外にならない',async()=>{const r=remote({branch:'other'}),l=startLive({url:r.b,log:r.log});l.push(H(1));const s=Date.now();await l.close();assert.ok(Date.now()-s<8000);assert.equal(r.notes()[0].result,'failed');l.push(H(2));assert.equal(r.notes().at(-1).result,'not_sent');});
test('1回失敗しても、次の先端で前の分も含めて送れる',async()=>{const r=remote(),h=join(r.b,'hooks','pre-receive');writeFileSync(h,'#!/bin/sh\nexit 1\n',{mode:0o755});const l=startLive({url:r.b,log:r.log});l.push(H(1));await nap(1200);writeFileSync(h,'#!/bin/sh\nexit 0\n',{mode:0o755});l.push(H(2));await l.close();assert.deepEqual(r.notes().map(x=>x.result),['failed','sent']);assert.deepEqual(r.lines(),[H(1),H(2)]);});
test('終わる時に送信が固まっていても、決めた時間で切り上げる',async()=>{const r=remote({slow:30}),l=startLive({url:r.b,log:r.log});l.push(H(1));const s=Date.now();await l.close(1500);assert.ok(Date.now()-s<3000);assert.ok(r.notes().some(x=>x.result==='gave_up'));});
test('本体が強制終了したら、送る係も自分で終わり、作業フォルダを残さない',async()=>{
 const r=remote(),src=`import {startLive} from ${JSON.stringify(new URL('./live-head.mjs',import.meta.url).href)};const l=startLive({url:${JSON.stringify(r.b)},log:${JSON.stringify(r.log)}});l.push(${JSON.stringify(H(1))});setInterval(()=>{},1000);`,tmp=mkdtempSync(join(tmpdir(),'kt-'));
 const p=spawn(process.execPath,['--input-type=module','-e',src],{env:{...process.env,TMPDIR:tmp,TEMP:tmp,TMP:tmp}});await nap(1500);const made=readdirSync(tmp).length;p.kill('SIGKILL');assert.equal(made,1);await nap(1200);assert.equal(readdirSync(tmp).length,0);assert.deepEqual(r.lines(),[H(1)]);
});
test('形が違う物は送らない',()=>{for(const x of [null,{},{...H(1),x:1},{...H(1),hash:['a'.repeat(64)]},{...H(1),run_id:'x'},{...H(1),seq:-1}])assert.equal(!!exact(x),false);assert.equal(exact({...H(1),run_id:'202701042-1'}),true);});
