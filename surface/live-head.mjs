// Kuro (2026-12-26) 試作：オッズを1回取るたびに、台帳の先端（seq・hash・run_id）だけを公開側の専用の枝へ送る。
// GitHub が受け付けた時刻（リポジトリの activity 記録の timestamp）が「その時、この記録があった」証拠になる。照合は proof-check.mjs。
// オッズ・レース名・時刻は送らない。送るのは別のプロセスで、取得は待たない。
// サーバーの一時的な不調だと明記して断られた時だけ：その先端は二度と送らず、次の新しい先端を、最後に受け付けられた所の続きに作る。それ以外の断りは、その回はもう送らない（取得は続ける）。
// 結果が分からない時（時間切れ・途中で本体が落ちた）：届いたと確かめられるまで、何も送らない。新しい先端が来るたびに、読むだけで確かめ直す。
import {fork,spawn,spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {existsSync,readFileSync,appendFileSync,rmSync,mkdtempSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
export const LIVE_BRANCH='vh-live-head',FILE='heads-live.jsonl',GIT_MS=20000;
export const exact=h=>!!h&&typeof h==='object'&&Object.keys(h).sort().join()==='hash,run_id,seq'&&Number.isSafeInteger(h.seq)&&h.seq>=0&&typeof h.hash==='string'&&/^[0-9a-f]{64}$/.test(h.hash)&&typeof h.run_id==='string'&&/^(trial-)?\d{9}-1$/.test(h.run_id);
const DONE=new Set(['sent','sent_confirmed_late','rejected','failed','already','not_new']);   // 結果がはっきりした物。これ以外は「不明」か「停止」
const OTHER=new Set(['sender_gone','unknown_at_close','sender_killed','sender_left','refused_shape']),ENDS=/^(sent|sent_confirmed_late|rejected|failed|already|unknown|held_unknown|(unknown|prepare|refused|not_sent)_stopped)$/;
const killTree=pid=>{if(!pid)return;try{if(process.platform==='win32')spawnSync('taskkill',['/pid',String(pid),'/T','/F'],{windowsHide:true,timeout:4000});else process.kill(-pid,'SIGKILL');}catch{}};
export function startLive({url,env=process.env,log,now=()=>Date.now(),gitMs=GIT_MS}){
 let child=null,started=false,gitPid=null,broken=false,open=0,lost=0,idle=[],logFailed=0,unreadable=false;const runs=new Map();   // run_id ごとに {seq:最後に試した, open:まだ結果の無い先端, blocked}
 const note=o=>{let f=null;try{f=openSync(log,'a');const b=Buffer.from(JSON.stringify({at:new Date(now()).toISOString(),...o})+'\n');if(writeSync(f,b)!==b.length)throw Error('short');fsyncSync(f);return true;}catch{logFailed++;return false;}finally{if(f!==null)try{closeSync(f);}catch{}}};
 const wake=()=>{if(open===0){for(const f of idle)f();idle=[];}},of=id=>{if(!runs.has(id))runs.set(id,{seq:-1,open:null,blocked:false});return runs.get(id);};
 const settle=x=>{const s=of(x.run_id);if(/_stopped$/.test(x.result))s.blocked=true;else if(DONE.has(x.result)&&s.open&&x.seq>=s.open.seq)s.open=null;};
 // 起動し直した時：前の自分が試した先端・止められたこと・結果の無いままの先端を、回ごとに引き継ぐ
 // 1行でも、形・順番・つじつまが合わなければ、その記録全体を信じず、送らない
 try{const t=existsSync(log)?readFileSync(log,'utf8'):'';if(t&&!t.endsWith('\n'))throw Error('cut');for(const l of t.split('\n').slice(0,-1)){const {at,result,...x}=JSON.parse(l),s=()=>of(x.run_id),bad=()=>{throw Error('line');};if(!Number.isFinite(Date.parse(at)))bad();
  if(result==='try'){if(!exact(x)||x.seq<=s().seq||s().blocked)bad();s().seq=x.seq;s().open??=x;}
  else if(result==='not_sent'){if(!exact({seq:x.seq,run_id:x.run_id,hash:'0'.repeat(64)}))bad();}
  else if(ENDS.test(result)){if(!exact({seq:x.seq,run_id:x.run_id,hash:'0'.repeat(64)})||x.seq>s().seq)bad();settle({result,...x});}
  else if(!OTHER.has(result))bad();}}catch{unreadable=true;note({result:'log_unreadable'});}
 // 送る係だけが落ちた時：残った git も終わらせる。遠くで確定した可能性は消せないので、「終わった」とは言わず、結果の無い印も残す
 const dead=why=>{if(!child)return;child=null;broken=true;killTree(gitPid);lost+=open;note({result:'sender_gone',why,left:open});open=0;wake();};
 const start=()=>{started=true;try{child=fork(fileURLToPath(import.meta.url),[JSON.stringify({url,gitMs})],{env,execArgv:[],stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});child.unref();child.channel?.unref?.();
  child.on('message',m=>{if('git' in m){gitPid=m.git;return;}open=Math.max(0,open-m.count);const x={result:m.result,seq:m.seq,run_id:m.run_id};settle(x);note({...x,...(m.commit?{commit:m.commit}:{}),...(m.why?{why:m.why}:{})});wake();});child.on('error',()=>dead('error'));child.on('exit',()=>dead('exit'));}catch{note({result:'sender_gone',why:'start'});child=null;}};
 return {
  push(h){const x={seq:h.seq,hash:h.hash,run_id:h.run_id},no=why=>{note({result:'not_sent',seq:x.seq,run_id:x.run_id,why});};
   if(!exact(x)){note({result:'refused_shape'});return;}const s=of(x.run_id);if(unreadable)return no('log');if(s.blocked)return no('blocked');if(x.seq<=s.seq)return no('not_new');
   if(!started)start();if(!child)return no('sender_gone');
   const pending=s.open;if(!note({result:'try',...x}))return;s.seq=x.seq;s.open=pending??x;   // 送る前の印がディスクに残せなければ送らない。古い「不明」が片付くまで、それを持ち続ける
   open++;try{child.send({h:x,pending:pending??null},e=>{if(e)dead('send');});}catch{dead('send');}},
  // 最後に、残りの送信を長くても ms だけ待つ。切り上げた分は「結果不明」と残す。送る係には git ごと終わらせ、終わったことを確かめる
  async close(ms=45000){
   if(child&&open>0)await Promise.race([new Promise(f=>idle.push(f)),new Promise(f=>setTimeout(f,ms))]);
   const unknown=()=>[...runs.values()].filter(s=>s.open).length;
   if(!child)return {ended:!broken,left:lost,unknown:unknown(),logFailed};const c=child,left=open+lost;child=null;if(open>0)note({result:'unknown_at_close',left:open});
   const gone=new Promise(f=>c.once('exit',()=>f(true)));try{c.disconnect();}catch{}
   const wait=ms=>Promise.race([gone,new Promise(f=>setTimeout(()=>f(false),ms))]);let ended=await wait(5000);
   if(!ended){if(process.platform==='win32')try{spawnSync('taskkill',['/pid',String(c.pid),'/T','/F'],{windowsHide:true,timeout:4000});}catch{}try{c.kill('SIGKILL');}catch{}ended=await wait(3000);note({result:ended?'sender_killed':'sender_left'});}
   return {ended,left,unknown:unknown(),logFailed};
  }
 };
}
// ---- 送る側（別プロセス）----
if(process.send&&process.argv[1]===fileURLToPath(import.meta.url)){
 const {url,gitMs}=JSON.parse(process.argv[2]),dir=mkdtempSync(join(tmpdir(),'vh-live-')),repo=join(dir,'repo'),win=process.platform==='win32';
 let running=null,ending=false,base=null,queue=[],busy=false,stopped=false,doubt=null,checked=false;
 const git=(...a)=>new Promise((ok,ng)=>{
  if(ending)return ng(Object.assign(Error('ending'),{timed:true}));let out='',err='',timed=false;
  const p=spawn('git',['-c','core.autocrlf=false','-c','user.name=vh-live','-c','user.email=vh-live@invalid','-c','commit.gpgsign=false',...a],{windowsHide:true,detached:!win,stdio:['ignore','pipe','pipe']});running=p;try{process.send({git:p.pid??null});}catch{}
  const t=setTimeout(()=>{timed=true;killTree(p.pid);},gitMs);p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);
  const end=c=>{clearTimeout(t);running=null;try{process.send({git:null});}catch{}c===0?ok(out.trim()):ng(Object.assign(Error('git_failed'),{timed:timed||c===null,net:timed||c===null||/Could not resolve|Connection (timed out|reset|refused)|Network is unreachable|early EOF|unexpected disconnect/i.test(err),remote:/\[remote rejected\]/.test(out+err)&&/internal server error/i.test(out+err)&&!/permission|denied|protected|not allowed|403|429|lock|expected|fast-forward|stale/i.test(out+err)}));};
  p.on('error',()=>end(-1));p.on('close',end);
 });
 const inRepo=(...a)=>git('-C',repo,...a),far=async()=>(await inRepo('ls-remote','--exit-code',url,'refs/heads/'+LIVE_BRANCH)).split('\t')[0];
 const lines=()=>{const p=join(repo,FILE);return existsSync(p)?readFileSync(p,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)):[];};
 async function one(h,count,pending){
  const tell=m=>{try{process.send({...m,seq:h.seq,run_id:h.run_id,count});}catch{}};let commit=null;
  try{
   if(!base){rmSync(repo,{recursive:true,force:true});await git('clone','-q','--depth','1','--single-branch','--branch',LIVE_BRANCH,url,repo);base=await inRepo('rev-parse','HEAD');}
   // 本体が落ちる前に送った分の結果が無い時：枝にその先端が載っていれば届いた物と認める。無ければ送らず、次に読み直す
   if(!checked&&pending&&!lines().some(o=>o.run_id===pending.run_id&&o.seq===pending.seq&&o.hash===pending.hash)){base=null;return tell({result:'held_unknown',why:'before_restart'});}checked=true;
   // 時間切れの分：自分のその先端が枝の先に載ったと読めるまで、送らない
   if(doubt){const at=await far();if(at===base)return tell({result:'held_unknown',why:'timeout'});if(at!==doubt){stopped=true;return tell({result:'unknown_stopped'});}base=doubt;doubt=null;}
   await inRepo('reset','-q','--hard',base);if(lines().some(o=>o.run_id===h.run_id&&o.seq>=h.seq))return tell({result:'already'});
   appendFileSync(join(repo,FILE),JSON.stringify(h)+'\n');await inRepo('add','--',FILE);await inRepo('commit','-q','-m','live head');commit=await inRepo('rev-parse','HEAD');
  }catch(e){if(doubt||(pending&&!checked))return tell({result:'held_unknown',why:'unreadable'});if(!base&&!e.net){stopped=true;return tell({result:'prepare_stopped'});}return tell({result:'failed',why:'prepare'});}   // ここまでは何も送っていない
  try{await inRepo('push','--porcelain',url,commit+':refs/heads/'+LIVE_BRANCH);base=commit;return tell({result:'sent',commit});}
  catch(e){
   if(e.remote&&!e.timed)return tell({result:'rejected'});if(!e.timed){stopped=true;return tell({result:'refused_stopped'});}
   let at=null;try{at=await far();}catch{}if(at===commit){base=commit;return tell({result:'sent_confirmed_late',commit});}
   if(at&&at!==base){stopped=true;return tell({result:'unknown_stopped',commit});}doubt=commit;return tell({result:'unknown',commit});
  }
 }
 const work=async()=>{if(busy)return;busy=true;while(queue.length&&!ending){const batch=queue;queue=[];const {h}=batch.at(-1),pending=batch.find(x=>x.pending)?.pending??null;if(stopped)try{process.send({result:'not_sent_stopped',seq:h.seq,run_id:h.run_id,count:batch.length});}catch{}else await one(h,batch.length,pending);}busy=false;};
 const finish=()=>{if(ending)return;ending=true;killTree(running?.pid);setTimeout(()=>{try{rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}catch{}process.exit(0);},150);};
 process.on('message',m=>{if(exact(m?.h)){queue.push({h:m.h,pending:exact(m.pending)?m.pending:null});work();}});process.on('disconnect',finish);
}
