// Kuro (2026-12-26) 試作：1レースの4枠が終わるたびに、台帳の先端（seq・hash・run_id）だけを公開側の専用の枝へ送る。
// GitHub が受け付けた時刻が「発走より前に、この記録があった」ことの証拠になる。オッズ・レース名・時刻は送らない。
// 送るのは別のプロセス。取得はこれを待たない。送信の失敗で取得を止めず、同じ先端を送り直さない（次の先端が前の分も証明する）。
import {fork,spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {existsSync,mkdirSync,readFileSync,writeFileSync,appendFileSync,rmSync,mkdtempSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
export const LIVE_BRANCH='vh-live-head',FILE='heads-live.jsonl',GIT_MS=20000;
export const exact=h=>h&&typeof h==='object'&&Object.keys(h).sort().join()==='hash,run_id,seq'&&Number.isSafeInteger(h.seq)&&h.seq>=0&&typeof h.hash==='string'&&/^[0-9a-f]{64}$/.test(h.hash)&&typeof h.run_id==='string'&&/^(trial-)?\d{9}-1$/.test(h.run_id);
export function startLive({url,env=process.env,log,now=()=>Date.now(),gitMs=GIT_MS}){
 let child=null,open=0,idle=[];const note=o=>{try{appendFileSync(log,JSON.stringify({at:new Date(now()).toISOString(),...o})+'\n');}catch{}},wake=()=>{if(open===0){for(const f of idle)f();idle=[];}};
 const dead=why=>{if(!child)return;child=null;note({result:'sender_stopped',why});open=0;wake();};
 try{child=fork(fileURLToPath(import.meta.url),[JSON.stringify({url,gitMs})],{env,execArgv:[],stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});child.unref();child.channel?.unref?.();
  child.on('message',m=>{open=Math.max(0,open-m.count);note({result:m.ok?'sent':'failed',seq:m.seq,...(m.ok?{}:{why:m.why})});wake();});child.on('error',()=>dead('error'));child.on('exit',()=>dead('exit'));}catch{note({result:'sender_stopped',why:'start'});child=null;}
 return {
  push(h){const x={seq:h.seq,hash:h.hash,run_id:h.run_id};if(!exact(x)){note({result:'refused_shape'});return;}if(!child){note({result:'not_sent',seq:x.seq});return;}open++;try{child.send(x,e=>{if(e)dead('send');});}catch{dead('send');}},
  // 最後に、残りの送信を長くても ms だけ待つ
  async close(ms=45000){if(child&&open>0)await Promise.race([new Promise(f=>idle.push(f)),new Promise(f=>setTimeout(f,ms))]);if(child){const c=child;child=null;if(open>0)note({result:'gave_up',left:open});try{c.disconnect();}catch{}setTimeout(()=>{try{c.kill();}catch{}},1000).unref();}}
 };
}
// ---- 送る側（別プロセス）----
if(process.send&&process.argv[1]===fileURLToPath(import.meta.url)){
 const {url,gitMs}=JSON.parse(process.argv[2]),dir=mkdtempSync(join(tmpdir(),'vh-live-')),repo=join(dir,'repo');
 const git=(...a)=>{const r=spawnSync('git',['-c','core.autocrlf=false','-c','user.name=vh-live','-c','user.email=vh-live@invalid','-c','commit.gpgsign=false',...a],{encoding:'utf8',timeout:gitMs,windowsHide:true});if(r.error||r.status!==0)throw Error(a.find(x=>/^(clone|add|commit|push)$/.test(x))+'_failed');return r.stdout;};
 let queue=[],busy=false;const clean=()=>{try{rmSync(dir,{recursive:true,force:true});}catch{}};
 const work=()=>{if(busy||!queue.length)return;busy=true;const batch=queue;queue=[];const h=batch.at(-1);   // たまっていたら一番新しい先端だけ。鎖なので前の分も含む
  try{
   if(!existsSync(join(repo,'.git')))git('clone','-q','--depth','1','--single-branch','--branch',LIVE_BRANCH,url,repo);
   appendFileSync(join(repo,FILE),JSON.stringify(h)+'\n');git('-C',repo,'add','--',FILE);git('-C',repo,'commit','-q','-m','live head');git('-C',repo,'push','-q',url,'HEAD:refs/heads/'+LIVE_BRANCH);
   process.send({ok:true,seq:h.seq,count:batch.length});
  }catch(e){try{process.send({ok:false,seq:h.seq,count:batch.length,why:String(e.message).slice(0,30)});}catch{}}
  busy=false;setImmediate(work);};
 process.on('message',h=>{if(exact(h)){queue.push(h);setImmediate(work);}});process.on('disconnect',()=>{clean();process.exit(0);});
}
