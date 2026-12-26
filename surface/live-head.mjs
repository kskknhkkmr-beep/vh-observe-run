// Kuro (2026-12-26) 試作：オッズを1回取るたびに、台帳の先端（seq・hash・run_id）だけを公開側の専用の枝へ送る。
// GitHub が受け付けた時刻（リポジトリの activity 記録の timestamp）が「その時、この記録があった」証拠になる。照合は proof-check.mjs。
// オッズ・レース名・時刻は送らない。送るのは別のプロセスで、取得は待たない。
// GitHub 側の都合で断られた時（remote rejected）：その先端は二度と送らず、次の新しい先端だけを、最後に受け付けられた所の続きに作る。
// 権限・送り先・枝の食い違い・見分けの付かない失敗：その回はもう送らない（取得は続ける）。
// 時間切れ：送り直さず、読むだけで確かめる。届いていなければ次の新しい先端から続ける。遅れて届いても、早送りしか許さないので次の送信が断られて止まる（上書きや混入は起きない）。
import {fork,spawn,spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {existsSync,readFileSync,appendFileSync,rmSync,mkdtempSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
export const LIVE_BRANCH='vh-live-head',FILE='heads-live.jsonl',GIT_MS=20000;
export const exact=h=>!!h&&typeof h==='object'&&Object.keys(h).sort().join()==='hash,run_id,seq'&&Number.isSafeInteger(h.seq)&&h.seq>=0&&typeof h.hash==='string'&&/^[0-9a-f]{64}$/.test(h.hash)&&typeof h.run_id==='string'&&/^(trial-)?\d{9}-1$/.test(h.run_id);
export function startLive({url,env=process.env,log,now=()=>Date.now(),gitMs=GIT_MS}){
 let child=null,open=0,idle=[],logFailed=0;const note=o=>{try{appendFileSync(log,JSON.stringify({at:new Date(now()).toISOString(),...o})+'\n');}catch{logFailed++;}},wake=()=>{if(open===0){for(const f of idle)f();idle=[];}};
 const dead=why=>{if(!child)return;child=null;note({result:'sender_stopped',why});open=0;wake();};
 try{child=fork(fileURLToPath(import.meta.url),[JSON.stringify({url,gitMs})],{env,execArgv:[],stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});child.unref();child.channel?.unref?.();
  child.on('message',m=>{open=Math.max(0,open-m.count);note({result:m.result,seq:m.seq,...(m.commit?{commit:m.commit}:{}),...(m.why?{why:m.why}:{})});wake();});child.on('error',()=>dead('error'));child.on('exit',()=>dead('exit'));}catch{note({result:'sender_stopped',why:'start'});child=null;}
 return {
  push(h){const x={seq:h.seq,hash:h.hash,run_id:h.run_id};if(!exact(x)){note({result:'refused_shape'});return;}if(!child){note({result:'not_sent',seq:x.seq});return;}open++;try{child.send(x,e=>{if(e)dead('send');});}catch{dead('send');}},
  // 最後に、残りの送信を長くても ms だけ待つ。切り上げた分は「結果不明」と残す。送る係には git ごと終わらせ、終わったことを確かめる
  async close(ms=45000){
   if(child&&open>0)await Promise.race([new Promise(f=>idle.push(f)),new Promise(f=>setTimeout(f,ms))]);
   if(!child)return {ended:true,left:0,logFailed};const c=child,left=open;child=null;if(left>0)note({result:'unknown_at_close',left});
   const gone=new Promise(f=>c.once('exit',()=>f(true)));try{c.disconnect();}catch{}
   const wait=ms=>Promise.race([gone,new Promise(f=>setTimeout(()=>f(false),ms))]);let ended=await wait(5000);
   if(!ended){if(process.platform==='win32')try{spawnSync('taskkill',['/pid',String(c.pid),'/T','/F'],{windowsHide:true,timeout:4000});}catch{}try{c.kill('SIGKILL');}catch{}ended=await wait(3000);note({result:ended?'sender_killed':'sender_left'});}
   return {ended,left,logFailed};
  }
 };
}
// ---- 送る側（別プロセス）----
if(process.send&&process.argv[1]===fileURLToPath(import.meta.url)){
 const {url,gitMs}=JSON.parse(process.argv[2]),dir=mkdtempSync(join(tmpdir(),'vh-live-')),repo=join(dir,'repo'),win=process.platform==='win32';
 let running=null,ending=false,base=null,queue=[],busy=false,stopped=false,tried=null;
 // git が呼んだ ssh なども含めて、まとめて終わらせる
 const killTree=p=>{if(!p?.pid)return;try{if(win)spawnSync('taskkill',['/pid',String(p.pid),'/T','/F'],{windowsHide:true,timeout:4000});else process.kill(-p.pid,'SIGKILL');}catch{}};
 const git=(...a)=>new Promise((ok,ng)=>{
  if(ending)return ng(Object.assign(Error('ending'),{timed:true}));let out='',err='',timed=false;
  const p=spawn('git',['-c','core.autocrlf=false','-c','user.name=vh-live','-c','user.email=vh-live@invalid','-c','commit.gpgsign=false',...a],{windowsHide:true,detached:!win,stdio:['ignore','pipe','pipe']});running=p;
  const t=setTimeout(()=>{timed=true;killTree(p);},gitMs);p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);
  const end=c=>{clearTimeout(t);running=null;c===0?ok(out.trim()):ng(Object.assign(Error('git_failed'),{timed:timed||c===null,remote:/\[remote rejected\]/.test(out+err)&&!/permission|denied|protected|not allowed|403|429/i.test(out+err)}));};
  p.on('error',()=>end(-1));p.on('close',end);
 });
 const inRepo=(...a)=>git('-C',repo,...a),far=async()=>(await inRepo('ls-remote','--exit-code',url,'refs/heads/'+LIVE_BRANCH)).split('\t')[0];
 const tell=m=>{try{process.send(m);}catch{}};
 async function one(h,count){
  let commit=null;
  if(tried&&(h.run_id!==tried.run_id||h.seq<=tried.seq))return tell({result:'not_new',seq:h.seq,count});tried=h;
  try{
   if(!base){await git('clone','-q','--depth','1','--single-branch','--branch',LIVE_BRANCH,url,repo);base=await inRepo('rev-parse','HEAD');}
   // 途中で起動し直した時も、同じ先端や古い先端は送らない
   const p=join(repo,FILE),old=existsSync(p)?readFileSync(p,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)):[];if(old.some(o=>o.run_id===h.run_id&&o.seq>=h.seq))return tell({result:'already',seq:h.seq,count});
   await inRepo('reset','-q','--hard',base);appendFileSync(join(repo,FILE),JSON.stringify(h)+'\n');
   await inRepo('add','--',FILE);await inRepo('commit','-q','-m','live head');commit=await inRepo('rev-parse','HEAD');
  }catch(e){if(!existsSync(join(repo,'.git')))stopped=true;return tell({result:'failed',seq:h.seq,count,why:'prepare'});}
  try{await inRepo('push','--porcelain',url,commit+':refs/heads/'+LIVE_BRANCH);base=commit;return tell({result:'sent',seq:h.seq,count,commit});}
  catch(e){
   if(e.remote)return tell({result:'rejected',seq:h.seq,count});
   if(!e.timed){stopped=true;return tell({result:'refused_stopped',seq:h.seq,count});}
   let at=null;try{at=await far();}catch{}
   if(at===commit){base=commit;return tell({result:'sent_confirmed_late',seq:h.seq,count,commit});}
   if(at===base)return tell({result:'not_received',seq:h.seq,count});
   stopped=true;return tell({result:'unknown_stopped',seq:h.seq,count,commit});
  }
 }
 const work=async()=>{if(busy)return;busy=true;while(queue.length&&!ending){const batch=queue;queue=[];const h=batch.at(-1);if(stopped)tell({result:'not_sent_stopped',seq:h.seq,count:batch.length});else await one(h,batch.length);}busy=false;};
 const finish=()=>{if(ending)return;ending=true;killTree(running);setTimeout(()=>{try{rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}catch{}process.exit(0);},150);};
 process.on('message',h=>{if(exact(h)){queue.push(h);work();}});process.on('disconnect',finish);
}
