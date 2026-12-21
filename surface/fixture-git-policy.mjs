// Offline fixture adapter. No remote URLs, SSH connections, keys or production authority.
import {spawnSync} from 'node:child_process';
import {existsSync,realpathSync,mkdirSync,writeFileSync,openSync,fsyncSync,closeSync} from 'node:fs';
import {join,basename,relative,isAbsolute,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {pickWindowsEnv,classifyGitFailure} from './git-diagnostic.mjs';
const blocked=new Set();
const readVerbs=new Set(['rev-parse','show','ls-tree','diff','diff-tree']);
const writeVerbs=new Set(['init','clone','read-tree','add','commit','push']);
const check=(v,m)=>{if(!v)throw Error(m);};
const within=(root,p)=>{const r=relative(root,p);return r===''||(!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+(process.platform==='win32'?'\\':'/')));};
function fixtureRoot(root){const r=realpathSync(root),tmp=realpathSync(tmpdir());check(within(tmp,r)&&/^vh-(integrated-git|connection-fixture|connection-successor)-/.test(basename(r)),'not_fixture_root');return r;}
export function hasGitHold(root){const r=fixtureRoot(root);return blocked.has(r)||existsSync(join(r,'git-hold.json'));}
function envFor(root){return {...pickWindowsEnv(process.env),HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(root,'empty-config'),GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0',GIT_LFS_SKIP_SMUDGE:'1',GIT_OPTIONAL_LOCKS:'0'};}
function recordFailure(r,verb,q){
 blocked.add(r);
 const d={scope:'fictional-only',verb,category:classifyGitFailure(q),exitCode:Number.isInteger(q.status)?q.status:null,evaluation_eligible:false};
 let fd;
 try{fd=openSync(join(r,'git-hold.json'),'wx',0o600);writeFileSync(fd,JSON.stringify(d)+'\n');fsyncSync(fd);}
 catch(e){if(e.code!=='EEXIST')throw Error('git_hold_write_uncertain');}
 finally{if(fd!==undefined)closeSync(fd);}
 return d;
}
function launch(root,cwd,args,readOnly){
 const r=fixtureRoot(root),dir=realpathSync(cwd),verb=args[0];
 check(within(r,dir),'not_fixture_cwd');
 check(readVerbs.has(verb)||(!readOnly&&writeVerbs.has(verb)),'unsupported_git_verb');
 if(!readVerbs.has(verb)&&hasGitHold(r))throw Error('shared_git_hold_no_retry');
 if(verb==='clone'){
  const src=args.at(-2),dest=args.at(-1),s=realpathSync(src);
  // Sources inside current fixture, or a separate local held fixture for recovery clone.
  const parent=fixtureRoot(within(r,s)?r:join(s,'..'));
  check(within(parent,s)&&within(r,realpathSync(dirname(resolve(dest))))&&!existsSync(dest),'not_fixture_clone');
 }
 const env=envFor(r);
 const prefix=['-c','core.hooksPath='+join(r,'empty-hooks'),'-c','core.autocrlf=false','-c','user.name=fictional','-c','user.email=fictional@invalid','-c','commit.gpgsign=false','-C',dir];
 if(verb==='push'){
  const target=args[1];
  let remote=target;
  if(target==='origin'){
   const lookup=spawnSync('git',[...prefix,'remote','get-url','--push','--all','origin'],{env,timeout:30000,maxBuffer:1024*1024});
   if(lookup.error||lookup.status!==0){const d=recordFailure(r,'push',lookup);throw Error('git_failed_no_retry:'+JSON.stringify(d));}
   const values=lookup.stdout.toString('utf8').trim().split(/\r?\n/);check(values.length===1,'not_fixture_push');remote=values[0];
  }
  check(typeof remote==='string'&&isAbsolute(remote)&&within(r,realpathSync(remote)),'not_fixture_push');
 }
 const q=spawnSync('git',[...prefix,...args],{env,timeout:30000,maxBuffer:32*1024*1024});
 if(q.error||q.status!==0){
  if(readOnly)throw Error('git_read_failed:'+classifyGitFailure(q));
  const d=recordFailure(r,verb,q);throw Error('git_failed_no_retry:'+JSON.stringify(d));
 }
 return q.stdout;
}
export function fixtureGit(root){
 const r=fixtureRoot(root),hooks=join(r,'empty-hooks'),conf=join(r,'empty-config');
 mkdirSync(hooks,{recursive:true});if(!existsSync(conf))writeFileSync(conf,'',{flag:'wx'});
 return (cwd,...args)=>launch(r,cwd,args,false);
}
export function fixtureRead(root,repo,...args){return launch(root,repo,args,true);}

