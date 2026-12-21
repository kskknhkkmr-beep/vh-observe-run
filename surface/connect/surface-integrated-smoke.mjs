// Execute only on Surface after independent review and explicit scope approval.
// Kuro fix1 (2026-12-21): child env comes from the reviewed git-entry-policy (20 Windows vars, absolute ssh path).
// New attempt folder -02; the failed -01 folder is preserved and never reused.
import {integratedSmoke} from './integrated-smoke.mjs';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,writeFileSync,lstatSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {buildEntryEnv} from './git-entry-policy.mjs';
import {pathToFileURL} from 'node:url';
const isMain=process.argv[1]!==undefined&&import.meta.url===pathToFileURL(process.argv[1]).href;
const sshPath='C:\\Windows\\System32\\OpenSSH\\ssh.exe';
const home=homedir(),root=join(home,'VH-Surface','github-integrated-smoke-20261221-02');
const privateKey=join(home,'.ssh','vh_surface_store_ed25519'),publicKey=join(home,'.ssh','vh_surface_head_smoke_ed25519');
const privateRemote='git@github.com:kskknhkkmr-beep/vh-observe-store.git',publicRemote='git@github.com:kskknhkkmr-beep/vh-head-smoke.git';
const privateBase='da06db516e90b120631aa279f668031e65d40989',publicBase='af96c25bbcb34e25a22d2589ed1f72b0ddda8112';
function check(x){if(!x)throw Error('preflight_failed');}
function quote(p){const s=p.replaceAll('\\','/');check(/^[A-Za-z0-9_ .:/-]+$/.test(s));return '"'+s+'"';}
export function entryEnv(source,key){return buildEntryEnv(source,{root,key,sshPath});}
function gitFor(key){
 const env=entryEnv(process.env,key);
 return (dir,...args)=>{const q=spawnSync('git',['-c','core.hooksPath='+join(root,'empty-hooks'),'-c','core.autocrlf=false','-c','user.name=vh-surface-smoke','-c','user.email=vh-surface-smoke@invalid','-c','commit.gpgsign=false','-C',dir,...args],{env,timeout:120000,maxBuffer:8*1024*1024});if(q.error||q.status!==0)throw Error('git_failed_no_retry');return q.stdout;};
}
// No network: only starts ssh.exe with the same child env and prints its exit code.
function sshStart(key){const q=spawnSync(sshPath,['-V'],{env:entryEnv(process.env,key),timeout:20000});return q.error?-1:q.status;}
if(!isMain){/* imported for review tests only: no action */}
else if(process.platform==='win32'&&process.argv.length===3&&process.argv[2]==='--ssh-start-check-only'){
 try{const a=sshStart(privateKey),b=sshStart(publicKey);console.log('SSH_START private='+a+' public='+b);process.exitCode=a===0&&b===0?0:1;}
 catch{console.log('SSH_START_FAILED: setup');process.exitCode=1;}
}else try{
 check(process.platform==='win32'&&process.argv.length===3&&process.argv[2]==='--owner-approved-integrated-smoke');
 for(const k of [privateKey,publicKey])check(existsSync(k)&&lstatSync(k).isFile());
 check(realpathSync(privateKey)!==realpathSync(publicKey));
 check(sshStart(privateKey)===0&&sshStart(publicKey)===0); // ssh must start before any marker or network
 mkdirSync(root); // persistent marker: no retry, even if setup fails
 mkdirSync(join(root,'empty-hooks'));writeFileSync(join(root,'empty-config'),'');
 writeFileSync(join(root,'known_hosts'),'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl\n');
 const r=await integratedSmoke({root,privateGit:gitFor(privateKey),publicGit:gitFor(publicKey),privateRemote,publicRemote,privateBase,publicBase});
 console.log(JSON.stringify(r));console.log(r.ok?'INTEGRATED_SMOKE_OK':'INTEGRATED_SMOKE_FAILED');process.exitCode=r.ok?0:1;
}catch{console.log('INTEGRATED_SMOKE_FAILED: setup_or_already_attempted');process.exitCode=1;}
