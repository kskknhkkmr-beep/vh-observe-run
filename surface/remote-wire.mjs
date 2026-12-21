// Jin 2026-12-21: candidate only; tests inject local Git or fake launchers.
// Never call an external service from tests. No force pushes, no same-slot retries.
import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,writeFileSync,rmSync,openSync,closeSync,fsyncSync} from 'node:fs';
import {join,win32} from 'node:path';
import {tmpdir} from 'node:os';
import {buildEntryEnv,makeReviewedRunner} from './git-entry-policy.mjs';
import {toWire,fileNotifier} from './signal.mjs';
import {acquireLock} from './durable-state.mjs';
export const TARGETS=Object.freeze({
 private:Object.freeze({url:'git@github.com:kskknhkkmr-beep/vh-observe-store.git',branch:'main'}),
 public:Object.freeze({url:'git@github.com:kskknhkkmr-beep/vh-observe-run.git',branch:'vh-trial-head'}),
 signal:Object.freeze({url:'git@github.com:kskknhkkmr-beep/hub-signal.git',branch:'main'})
});
const sides=Object.keys(TARGETS),HEX=/^[a-f0-9]{40}$/;
export const keyPath=k=>typeof k==='string'&&/^[A-Za-z]:[\\/]/.test(k)&&/^[A-Za-z0-9_ .:\\/\-]+$/.test(k)
 &&!k.slice(2).includes(':')&&k.slice(3).split(/[\\/]/).every(x=>x&&x!=='.'&&x!=='..'&&!/[. ]$/.test(x)&&! /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(x));
export function validateRemoteConfig(remotes){
 if(!remotes||Object.keys(remotes).length!==3||!sides.every(n=>remotes[n]?.url===TARGETS[n].url&&remotes[n]?.branch===TARGETS[n].branch&&keyPath(remotes[n]?.sshKey)))return false;
 return new Set(sides.map(n=>win32.normalize(remotes[n].sshKey).toLowerCase())).size===3;
}
export function sideRunners({source,config,launch}){
 if(!validateRemoteConfig(config.remotes))throw Error('bad_config');
 const envs=Object.fromEntries(sides.map(n=>[n,buildEntryEnv(source,{root:config.control,key:config.remotes[n].sshKey,sshPath:'C:\\Windows\\System32\\OpenSSH\\ssh.exe'})]));
 const runners=Object.fromEntries(sides.map(n=>[n,makeReviewedRunner({side:n,root:config.control,env:envs[n],launch})]));
 return {envs,git:(side,dir,args)=>runners[side](dir,...args)};
}
const txt=b=>String(b).trim();
function localHead(git,side,dir,ref='refs/heads/main'){
 const h=txt(git(side,dir,['rev-parse','--verify',ref]));if(!HEX.test(h))throw Error('bad_local_ref');return h;
}
export function assertRemoteHead(git,side,dir,remote,expected){
 const ref='refs/heads/'+remote.branch;
 const actual=txt(git(side,dir,['ls-remote','--exit-code',remote.url,ref]));
 if(actual!==expected+'\t'+ref)throw Error('remote_ref_mismatch');
}
export function heads(root,git){
 return Object.fromEntries(['private','public'].map(side=>[side,localHead(git,side,join(root,side+'.git'))]));
}
export function remoteHeads(root,remotes,git){
 return Object.fromEntries(['private','public'].map(side=>{
  const remote=remotes[side],ref='refs/heads/'+remote.branch;
  const reply=txt(git(side,join(root,side+'.git'),['ls-remote','--exit-code',remote.url,ref]));
  const [hash,actual]=reply.split('\t');
  if(!HEX.test(hash)||actual!==ref)throw Error('remote_ref_mismatch');
  return [side,hash];
 }));
}
export function mirror({root,remotes,git}){
 for(const side of ['private','public']){
  const dir=join(root,side+'.git'),remote=remotes[side];
  let stage='local_ref';
  try{
   const expected=localHead(git,side,dir);
   stage='push';git(side,dir,['push','--porcelain',remote.url,'refs/heads/main:refs/heads/'+remote.branch]);
   stage='readback';assertRemoteHead(git,side,dir,remote,expected);
  }catch(e){return {ok:false,store:side,stage,...(e.message==='remote_ref_mismatch'?{inconsistent:true}:{})};}
 }
 return {ok:true};
}
const digest=s=>createHash('sha256').update(s).digest('hex');
function writeNew(p,v){const fd=openSync(p,'wx',0o600);try{writeFileSync(fd,v);fsyncSync(fd);}finally{closeSync(fd);}}
export function signalPublisher({remote,git,tempRoot=tmpdir()}){
 return wire=>{
  const obj=JSON.parse(wire);
  if(obj.event==='missing'||toWire(obj)+'\n'!==wire)throw Error('bad_signal_wire');
  const path='signal/vh/'+obj.date+'-seg'+obj.segment+'-'+obj.event+'-'+digest(wire)+'.json';
  const dir=mkdtempSync(join(tempRoot,'vh-signal-publish-')),side='signal',repo=join(dir,'repo');
  const call=(cwd,args)=>git(side,cwd,args);
  try{
   call(dir,['clone','--no-checkout','--single-branch','--branch',remote.branch,remote.url,repo]);
   const head=localHead(git,side,repo,'HEAD');
   const existing=txt(call(repo,['ls-tree','HEAD','--',path]));
   if(existing){
    if(String(call(repo,['show','HEAD:'+path]))!==wire)throw Error('signal_collision');
    assertRemoteHead(git,side,repo,remote,head);return {ok:true,existing:true};
   }
   call(repo,['read-tree','HEAD']);
   // Never check out arbitrary remote files; create one new path only.
   mkdirSync(join(repo,'signal','vh'),{recursive:true});
   writeNew(join(repo,path),wire);
   call(repo,['add','--',path]);
   if(txt(call(repo,['diff','--cached','--name-only']))!==path||String(call(repo,['show',':'+path]))!==wire)throw Error('unexpected_signal_diff');
   call(repo,['commit','-m','signal']);
   const sha=localHead(git,side,repo,'HEAD');
   call(repo,['push','--porcelain',remote.url,'HEAD:refs/heads/'+remote.branch]);
   assertRemoteHead(git,side,repo,remote,sha);
   return {ok:true,existing:false};
  }finally{rmSync(dir,{recursive:true,force:true});}
 };
}
// One attempt per content and slot, including across process restarts. Keep local evidence.
// After a failure no further signal network operation in the same invocation.
export function createDelivery({outbox,slot,publish}){
 if(!/^\d{4}-\d{2}-\d{2}-[12]$/.test(slot))throw Error('bad_slot');
 const record=fileNotifier(outbox),state=outbox+'.delivery',quarantine=state+'/quarantine';
 mkdirSync(quarantine,{recursive:true});
 let failed=false,damaged=false;
 const deliveryLock=join(state,'delivery-lock.sqlite');
 const isolate=(path,name)=>{
  damaged=true;
  // Keep the original bytes; no overwrite, no silent acceptance of a corrupt receipt.
  const bytes=readFileSync(path),dest=join(quarantine,name+'-'+digest(bytes));
  if(!existsSync(dest))writeNew(dest,bytes);
  // Keep originals in place as evidence. A bad ACK is never treated as acknowledged.
 };
 function flush(){
  if(failed)return false;
  let release;try{release=acquireLock(deliveryLock);}catch{failed=true;return false;}
  try{
   const names=readdirSync(outbox).filter(n=>/^\d+-[a-z]+\.json$/.test(n)).sort((a,b)=>Number(a.split('-')[0])-Number(b.split('-')[0]));
   for(const name of names){
    const path=join(outbox,name);
    let wire;try{const obj=JSON.parse(readFileSync(path,'utf8'));if(obj.event==='missing'||!name.endsWith('-'+obj.event+'.json'))throw Error('bad_signal_event');wire=toWire(obj)+'\n';}catch{isolate(path,name);continue;}
    const id=digest(wire),ack=join(state,id+'.ack'),attempt=join(state,id+'.'+slot+'.attempt');
    if(existsSync(ack)){
     if(readFileSync(ack,'utf8')===id+'\n')continue;
     isolate(ack,id+'.ack');
     // Preserve the corrupt ACK before removal; a later publish checks the exact remote content.
     rmSync(ack);
    }
    if(existsSync(attempt)){failed=true;return false;}
    writeNew(attempt,id+'\n');
    if(publish(wire)?.ok!==true)throw Error('delivery_unverified');
    writeNew(ack,id+'\n');
   }
   return !damaged;
  }catch{failed=true;return false;}finally{release();}
 }
 return {notify:s=>{record(s);flush();},flush,get failed(){return failed||damaged;}};
}
