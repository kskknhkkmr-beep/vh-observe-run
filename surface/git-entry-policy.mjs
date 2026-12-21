// Review candidate only. No executable entry point and no default process launcher.
import {join} from 'node:path';
import {pickWindowsEnv,sanitizedFailure} from './git-diagnostic.mjs';
const verbs=new Set(['clone','rev-parse','ls-tree','read-tree','add','diff','show','commit','push','ls-remote']);
const sides=new Set(['private','public','signal']);
function quote(p){
 const s=p.replaceAll('\\','/');
 if(!/^[A-Za-z0-9_ .:/-]+$/.test(s))throw Error('invalid_path');
 return '"'+s+'"';
}
export function buildEntryEnv(source,{root,key,sshPath}){
 if(!root||!key||sshPath!=='C:\\Windows\\System32\\OpenSSH\\ssh.exe')throw Error('invalid_entry_config');
 return {...pickWindowsEnv(source),HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(root,'empty-config'),GIT_ALLOW_PROTOCOL:'ssh',GIT_TERMINAL_PROMPT:'0',GIT_SSH_VARIANT:'ssh',
  GIT_SSH_COMMAND:quote(sshPath)+' -F none -i '+quote(key)+' -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -o ConnectTimeout=20 -o StrictHostKeyChecking=yes -o HostKeyAlgorithms=ssh-ed25519 -o UserKnownHostsFile='+quote(join(root,'known_hosts'))+' -o GlobalKnownHostsFile='+quote(join(root,'known_hosts'))};
}
// Pure preparation; tests pass a fake launcher. No default launcher available.
export function makeReviewedRunner({side,root,env,launch}){
 if(!sides.has(side)||typeof launch!=='function')throw Error('invalid_runner');
 let stopped=false;
 return (dir,...args)=>{
  if(stopped)throw Error('runner_stopped_no_retry');
  if(!verbs.has(args[0]))throw Error('invalid_git_verb');
  const argv=['-c','core.hooksPath='+join(root,'empty-hooks'),'-c','core.autocrlf=false','-c','user.name=vh-surface-smoke','-c','user.email=vh-surface-smoke@invalid','-c','commit.gpgsign=false','-C',dir,...args];
  let q;
  try{q=launch('git',argv,{env,timeout:120000,maxBuffer:8*1024*1024});}
  catch{q={error:{code:'LAUNCH_FAILED'},status:null};}
  if(q.error||q.status!==0){
   stopped=true;
   const d=sanitizedFailure(side,args[0],q);
   throw Error('git_failed_no_retry:'+JSON.stringify(d));
  }
  return q.stdout;
 };
}

