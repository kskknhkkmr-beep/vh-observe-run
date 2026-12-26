// retry.test.mjs 専用：1回の起動を別のプロセスで動かす（本当に強制終了させるため）。通信なし
import {readFileSync,writeFileSync,appendFileSync,readdirSync} from 'node:fs';import {spawnSync} from 'node:child_process';
import {runSlot} from './surface-run.mjs';import {realSite} from './full-day-fixture.mjs';
const f=process.argv[2],W=JSON.parse(readFileSync(f,'utf8')),J=n=>new Date(n+9*3600e3).toISOString().slice(11,19),J2=x=>Date.parse(W.day+'T'+x+'+09:00');
let n=W.now;const E={...process.env,GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@t',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@t'};
const log=x=>appendFileSync(W.log,JSON.stringify({t:J(n),...x})+'\n');
const move=t=>{const k=(W.kills??[]).filter(x=>J2(x)>n&&J2(x)<=t)[0];if(k){n=J2(k);writeFileSync(W.clock,String(n));process.kill(process.pid,'SIGKILL');}n=t;writeFileSync(W.clock,String(n));};
const down=()=>(W.down??[]).some(([a,b])=>n>=J2(a)&&n<J2(b));
const s=realSite(W.day,W.meets,{latency:W.latency??500,tick:x=>move(n+x),fault:q=>{
 log({fetch:q.kind,id:q.id});if(down()||W.badSite)return 'net';if(W.deny&&n>=J2(W.deny)){return W.denyStatus??403;}
 if(q.kind==='page'&&W.badPage===q.id)return 'net';if(q.kind==='page'&&W.blip&&n<J2(W.blip)&&q.id.endsWith('07'))return 'net';return null;}});
const die=(side,a)=>{if(W.dieAt&&a[0]==='push'&&W.dieAt===side&&!readdirSync(W.dir).includes('died')){writeFileSync(W.dir+'/died','1');process.kill(process.pid,'SIGKILL');}};
const git=(side,dir,a)=>{if(['push','ls-remote'].includes(a[0])){if(down()||(W.downGit??[]).some(([a,b])=>n>=J2(a)&&n<J2(b)))throw Error('net');die(side,a);}const r=spawnSync('git',a,{cwd:dir,encoding:'utf8',env:E,maxBuffer:1<<27});if(r.status!==0)throw Error(a.join(' ')+r.stderr);return r.stdout;};
// 断られたことを控えた直後、ほかの処理が答えを見る前に落とす（答えの番号を3回目に読んだ時）
const fetch=async u=>{const q=await s.fetch(u);if(!W.dieOnDeny||q.ok)return q;let k=0;return {ok:false,get status(){if(++k===3)process.kill(process.pid,'SIGKILL');return q.status;}};};
const r=await runSlot({config:W.config,segment:W.segment,now:n,installedCommit:W.config.expectedCommit,fetch,notify:e=>log({event:e.event,reason:e.reason_class}),git,clock:{now:()=>n,sleepUntil:async t=>{if(t>n)move(t);}}});
log({end:r.stage??null,ok:r.ok,built:r.built});
