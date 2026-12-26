// Kuro (2026-12-26) 試作：オッズを1回取るたびに、台帳の先端（seq・hash・run_id）だけを公開側の専用の枝へ送る。
// GitHub が受け付けた時刻（リポジトリの activity 記録の timestamp）が「その時、この記録があった」証拠になる。照合は proof-check.mjs。
// オッズ・レース名・時刻は送らない。送るのは別のプロセスで、取得は待たない。
// サーバーの一時的な不調だと明記して断られた時だけ：その先端は二度と送らず、次の新しい先端を、最後に受け付けられた所の続きに作る。それ以外の断りは、その回はもう送らない（取得は続ける）。
// 結果が分からない時（時間切れ・途中で本体が落ちた）：届いたと確かめられるまで、何も送らない。新しい先端が来るたびに、読むだけで確かめ直す。
import {fork,spawn,spawnSync} from 'node:child_process';import {randomUUID} from 'node:crypto';import {fileURLToPath} from 'node:url';
import {existsSync,readFileSync,appendFileSync,rmSync,mkdtempSync,openSync,writeSync,fsyncSync,closeSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
export const LIVE_BRANCH='vh-live-head',FILE='heads-live.jsonl',GIT_MS=20000;
export const exact=h=>!!h&&typeof h==='object'&&Object.keys(h).sort().join()==='hash,run_id,seq'&&Number.isSafeInteger(h.seq)&&h.seq>=0&&typeof h.hash==='string'&&/^[0-9a-f]{64}$/.test(h.hash)&&typeof h.run_id==='string'&&/^(trial-)?\d{9}-1$/.test(h.run_id);
// 親は1つずつ送る係に渡し、結果を受け取ってから次を渡す（待っている間に増えた分は、一番新しい1つだけ残す）。だから記録は必ず「try→その結果」の順に並ぶ
const KEEP=new Set(['unknown','unknown_stopped']),SENT=new Set(['sent','sent_confirmed_late']),ENDS=/^(sent|sent_confirmed_late|rejected|failed|already|unknown|held_unknown|(unknown|prepare|refused)_stopped)$/,NOTES=new Set(['sender_gone','unknown_at_close','sender_killed','refused_shape']);
const win32=process.platform==='win32',killTree=pid=>{if(!pid)return;try{if(win32)spawnSync('taskkill',['/pid',String(pid),'/T','/F'],{windowsHide:true,timeout:4000});else process.kill(-pid,'SIGKILL');}catch{}};
// 送る係と git が動いているかの印（log+'.state'）。親が送る係を作る前に forking、その後は送る係が、git を始める直前に starting、始めたら git と番号、終わったら idle、全部片付けたら ended と、必ず事を起こす前に自分で書く。
// 後から書く「終われなかった」の記録には頼らない。印が ended でない・読めない間は、番号の組が消えたと確かめられるまで、日付や回が変わっても送らない。時計は根拠にしない（forking・starting のまま残った時は、人が確かめて直す）
const putState=(file,o)=>{const f=openSync(file,'w');try{const b=Buffer.from(JSON.stringify(o)+'\n');if(writeSync(f,b)!==b.length)throw Error('short');fsyncSync(f);}finally{closeSync(f);}};
const readState=file=>{try{const o=JSON.parse(readFileSync(file,'utf8'));return ['starting','git','idle','ended'].includes(o.state)&&Number.isSafeInteger(o.child)&&o.child>1&&(o.state!=='git'||(Number.isSafeInteger(o.git)&&o.git>1))?o:null;}catch{return null;}};
const alone=pid=>{try{process.kill(pid,0);return false;}catch(e){return e.code==='ESRCH';}};
export const quiet=file=>{const o=readState(file);return !!o&&(o.state==='ended'||(alone(o.child)&&(o.state==='idle'||(o.state==='git'&&gone(o.git)))));};
// 組の全員が、もう動かない抜け殻（ゾンビ）だけなら、消えたとみなす（Linux）。調べられなければ、残っている扱い
// 一覧に1人もいない時は、もう一度存在を確かめ、「いない」と返った時だけ消えたとみなす
const exists=pid=>{try{process.kill(win32?pid:-pid,0);return true;}catch(e){return e.code!=='ESRCH';}},table=()=>{const r=spawnSync('ps',['-eo','pgid=,stat='],{encoding:'utf8',timeout:3000});return r.status===0?r.stdout:null;};
export const gone=(pid,{there=exists,list=table,win=win32}={})=>{if(!there(pid))return true;if(win)return false;const t=list();if(t===null)return false;const m=t.trim().split('\n').map(l=>l.trim().split(/\s+/)).filter(([g])=>g===String(pid));return m.length?m.every(([,st])=>st?.startsWith('Z')):!there(pid);};
// error は「失敗した」という印だけ。終わりは close だけで決め、1回だけ扱う
export const whenClosed=(p,done)=>{let failed=false,over=false;p.on('error',()=>{failed=true;});p.on('close',c=>{if(over)return;over=true;done(failed?-1:c);});};
const id=x=>exact({seq:x.seq,run_id:x.run_id,hash:'0'.repeat(64)});
export function startLive({url,env=process.env,log,now=()=>Date.now(),gitMs=GIT_MS,win=process.platform==='win32'}){
 let child=null,started=false,ending=false,flying=null,waiting=null,idle=[],logFailed=0,bad=false,safe=false,confirmed=true;const state=log+'.state';
 // Windows では送らない。git が呼んだ子まで終わったと確かめる仕組み（一括の管理）が無いため。送る係も印も作らず、記録だけ残す
 if(win||process.platform==='win32')return{push(h){try{appendFileSync(log,JSON.stringify({at:new Date(now()).toISOString(),result:'not_sent',why:'windows',seq:h?.seq,run_id:h?.run_id})+'\n');}catch{logFailed++;}},async close(){return {ended:true,left:0,unknown:0,logFailed};}};
 const runs=new Map();   // run_id ごとに {seq:最後に試した, open:[届いたか分からない先端], blocked, last:結果待ちの先端}
 const note=o=>{let f=null;try{f=openSync(log,'a');const b=Buffer.from(JSON.stringify({at:new Date(now()).toISOString(),...o})+'\n');if(writeSync(f,b)!==b.length)throw Error('short');fsyncSync(f);return true;}catch{logFailed++;return false;}finally{if(f!==null)try{closeSync(f);}catch{}}};
 const of=r=>{if(!runs.has(r))runs.set(r,{seq:-1,open:[],blocked:false,last:null});return runs.get(r);};
 const tried=x=>{const s=of(x.run_id);s.seq=x.seq;s.last=x;s.open.push(x);};
 // 届いたと分かった：それより前の不明も、送る係が先に確かめ終えている。送らなかった・断られた：その先端だけを外す。不明：残す
 const settle=x=>{const s=of(x.run_id);if(SENT.has(x.result))s.open=[];else if(!KEEP.has(x.result))s.open=s.open.filter(o=>o.seq!==x.seq);if(/_stopped$/.test(x.result))s.blocked=true;s.last=null;};
 // 起動し直した時に、前の記録から引き継ぐ。1行でも、形・順番・つじつまが合わなければ、その記録全体を信じず、送らない
 try{const t=existsSync(log)?readFileSync(log,'utf8'):'';if(t&&!t.endsWith('\n'))throw Error('cut');for(const l of t.split('\n').slice(0,-1)){const {at,result,...x}=JSON.parse(l),need=c=>{if(!c)throw Error('line');};need(Number.isFinite(Date.parse(at)));
  if(result==='try'){need(exact(x)&&x.seq>of(x.run_id).seq&&!of(x.run_id).blocked&&[...runs.values()].every(s=>!s.last));tried(x);}
  else if(ENDS.test(result)){need(id(x)&&of(x.run_id).last?.seq===x.seq);settle({result,...x});}
  else if(result==='carried'){need(id(x)&&of(x.run_id).last?.seq===x.seq);of(x.run_id).last=null;}   // 起動し直しの境目。不明の一覧には残す
  else if(result==='not_sent')need(id(x));else need(NOTES.has(result));}
  safe=existsSync(state)?quiet(state):!runs.size;}catch{bad=true;}
 if(!bad)for(const [run_id,s] of runs)if(s.last){if(!note({result:'carried',seq:s.last.seq,run_id}))bad=true;s.last=null;}
 const wake=()=>{if(!flying&&!waiting){for(const f of idle)f();idle=[];}},no=(x,why)=>{note({result:'not_sent',seq:x.seq,run_id:x.run_id,why});};
 // 送る係が落ちた後、残った git を終わらせて確かめる（いま自分が始めた分だけ。前の回の番号には手を出さない）
 const sure=async()=>{for(let i=0;i<20;i++){if(quiet(state))return true;const o=readState(state);if(o?.state==='git')killTree(o.git);await new Promise(f=>setTimeout(f,100));}return false;};
 let settling=null;
 const dead=why=>{if(!child)return;child=null;note({result:'sender_gone',why});settling=(async()=>{confirmed=await sure();})();waiting=null;for(const g of idle)g();idle=[];};
 const start=()=>{started=true;const token=randomUUID();try{putState(state,{state:'forking',token});}catch{note({result:'sender_gone',why:'mark'});return;}
  try{child=fork(fileURLToPath(import.meta.url),[JSON.stringify({url,gitMs,state,token})],{env,execArgv:[],stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});if(!child.pid)throw Error('no_child');child.unref();child.channel?.unref?.();
  child.on('message',m=>{const x={result:m.result,seq:m.seq,run_id:m.run_id};flying=null;settle(x);if(!note({...x,...(m.commit?{commit:m.commit}:{}),...(m.why?{why:m.why}:{})}))bad=true;next();});   // 結果を残せなければ、もう送らない
  child.on('error',()=>dead('error'));child.on('exit',()=>{if(!ending)dead('exit');});}catch{note({result:'sender_gone',why:'start'});if(!child?.pid)try{putState(state,{state:'ended',child:process.pid,token});}catch{}child=null;}};
 const next=()=>{if(flying||!waiting)return wake();const x=waiting,s=of(x.run_id);waiting=null;if(bad||s.blocked){no(x,bad?'log':'blocked');return wake();}
  const pending=[...s.open];if(!note({result:'try',...x}))return wake();tried(x);flying=x;try{child.send({h:x,pending},e=>{if(e)dead('send');});}catch{dead('send');}};   // 送る前の印がディスクに残せなければ送らない
 return {
  push(h){const x={seq:h.seq,hash:h.hash,run_id:h.run_id};if(!exact(x)){note({result:'refused_shape'});return;}const s=of(x.run_id);
   if(bad)return no(x,'log');if(s.blocked)return no(x,'blocked');if(x.seq<=Math.max(s.seq,waiting?.run_id===x.run_id?waiting.seq:-1))return no(x,'not_new');
   if(!safe&&!(safe=existsSync(state)&&quiet(state)))return no(x,'not_ended');if(!started)start();if(!child)return no(x,'sender_gone');waiting=x;next();},
  // 最後に、残りの送信を長くても ms だけ待つ。切り上げた分は「結果不明」のまま残す。送る係と git の終わりを確かめ、確かめられなければ ended:false。印が残るので、次の回も送らない
  async close(ms=45000){
   if(child&&(flying||waiting))await Promise.race([new Promise(f=>idle.push(f)),new Promise(f=>setTimeout(f,ms))]);
   const out=()=>({ended:confirmed,left:(flying?1:0)+(waiting?1:0),unknown:[...runs.values()].filter(s=>s.open.length).length,logFailed});
   if(child){ending=true;const c=child,x=flying;if(x)note({result:'unknown_at_close',seq:x.seq,run_id:x.run_id});const exit=new Promise(f=>c.once('exit',()=>f(true))),wait=ms=>Promise.race([exit,new Promise(f=>setTimeout(()=>f(false),ms))]);
    try{c.send({end:true},()=>{});}catch{}let left=!(await wait(6000));if(left){note({result:'sender_killed'});try{c.kill('SIGKILL');}catch{}left=!(await wait(3000));}
    child=null;confirmed=!left&&await sure();}
   await settling;return out();
  }
 };
}
// ---- 送る側（別プロセス）----
if(process.send&&process.argv[1]===fileURLToPath(import.meta.url)){
 const {url,gitMs,state,token}=JSON.parse(process.argv[2]),dir=mkdtempSync(join(tmpdir(),'vh-live-')),repo=join(dir,'repo'),win=process.platform==='win32';
 const mark=(st,git)=>putState(state,{state:st,child:process.pid,token,...(git?{git}:{})});
 // 親が残した印が、自分を作るための物でなければ、何もせずに終わる
 try{const o=JSON.parse(readFileSync(state,'utf8'));if(o.state!=='forking'||o.token!==token)process.exit(1);}catch{process.exit(1);}mark('idle');
 let running=null,prev=null,ending=false,base=null,doubt=null,checked=false;
 // git の組（呼んだ子も）が残っていれば終わらせ、消えるまで見届ける。消えなければ true
 const left=async pid=>{for(let i=0;i<25;i++){if(gone(pid))return false;killTree(pid);await new Promise(f=>setTimeout(f,80));}return true;};
 const git=async(...a)=>{if(prev&&await left(prev))throw Object.assign(Error('left'),{timed:false});return new Promise((ok,ng)=>{
  if(ending)return ng(Object.assign(Error('ending'),{timed:true}));try{mark('starting');}catch{return ng(Object.assign(Error('mark'),{timed:false}));}let out='',err='',timed=false;
  const p=spawn('git',['-c','core.autocrlf=false','-c','user.name=vh-live','-c','user.email=vh-live@invalid','-c','commit.gpgsign=false','-c','gc.auto=0','-c','maintenance.auto=false',...a],{windowsHide:true,detached:!win,stdio:['ignore','pipe','pipe']});running=p;if(p.pid){prev=p.pid;mark('git',p.pid);}
  const t=setTimeout(()=>{timed=true;killTree(p.pid);},gitMs);p.stdout.on('data',x=>out+=x);p.stderr.on('data',x=>err+=x);
  const end=c=>{clearTimeout(t);if(running===p)running=null;if(!ending&&gone(p.pid))mark('idle');c===0?ok(out.trim()):ng(Object.assign(Error('git_failed'),{timed:timed||c===null,net:timed||c===null||/Could not resolve|Connection (timed out|reset|refused)|Network is unreachable|early EOF|unexpected disconnect/i.test(err),remote:/\[remote rejected\]/.test(out+err)&&/internal server error/i.test(out+err)&&!/permission|denied|protected|not allowed|403|429|lock|expected|fast-forward|stale/i.test(out+err)}));};
  whenClosed(p,end);
 });};
 const inRepo=(...a)=>git('-C',repo,...a),far=async()=>(await inRepo('ls-remote','--exit-code',url,'refs/heads/'+LIVE_BRANCH)).split('\t')[0];
 const lines=()=>{const p=join(repo,FILE);return existsSync(p)?readFileSync(p,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)):[];};
 async function one(h,pending){
  const tell=m=>{try{process.send({...m,seq:h.seq,run_id:h.run_id});}catch{}};let commit=null;
  try{
   if(!base){rmSync(repo,{recursive:true,force:true});await git('clone','-q','--depth','1','--single-branch','--branch',LIVE_BRANCH,url,repo);base=await inRepo('rev-parse','HEAD');}
   // 本体が落ちる前に送った分の結果が無い時：枝にその先端が載っていれば届いた物と認める。無ければ送らず、次に読み直す
   if(!checked&&!pending.every(p=>lines().some(o=>o.run_id===p.run_id&&o.seq===p.seq&&o.hash===p.hash))){base=null;return tell({result:'held_unknown',why:'before_restart'});}checked=true;
   // 時間切れの分：自分のその先端が枝の先に載ったと読めるまで、送らない
   if(doubt){const at=await far();if(at===base)return tell({result:'held_unknown',why:'timeout'});if(at!==doubt){return tell({result:'unknown_stopped'});}base=doubt;doubt=null;}
   await inRepo('reset','-q','--hard',base);if(lines().some(o=>o.run_id===h.run_id&&o.seq>=h.seq))return tell({result:'already'});
   appendFileSync(join(repo,FILE),JSON.stringify(h)+'\n');await inRepo('add','--',FILE);await inRepo('commit','-q','-m','live head');commit=await inRepo('rev-parse','HEAD');
  }catch(e){if(doubt||(pending.length&&!checked))return tell({result:'held_unknown',why:'unreadable'});if(!base&&!e.net){return tell({result:'prepare_stopped'});}return tell({result:'failed',why:'prepare'});}   // ここまでは何も送っていない
  try{await inRepo('push','--porcelain',url,commit+':refs/heads/'+LIVE_BRANCH);base=commit;return tell({result:'sent',commit});}
  catch(e){
   if(e.remote&&!e.timed)return tell({result:'rejected'});if(!e.timed){return tell({result:'refused_stopped'});}
   let at=null;try{at=await far();}catch{}if(at===commit){base=commit;return tell({result:'sent_confirmed_late',commit});}
   if(at&&at!==base){return tell({result:'unknown_stopped',commit});}doubt=commit;return tell({result:'unknown',commit});
  }
 }
 // git を（呼んだ ssh なども含めて）終わらせ、終わったのを見届けてから、そう伝えて終わる
 const finish=async()=>{if(ending)return;ending=true;const p=running?.pid??prev;if(p&&await left(p))process.exit(1);   // 消えたと確かめられなければ、ended を書かずに終わる
  try{rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}catch{}mark('ended');process.exit(0);};
 process.on('message',m=>{if(m?.end)finish();else if(exact(m?.h)&&Array.isArray(m.pending)&&m.pending.every(exact))one(m.h,m.pending);});process.on('disconnect',finish);
}
