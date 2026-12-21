import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,readdirSync,rmSync,mkdirSync,copyFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {TARGETS,validateRemoteConfig,sideRunners,mirror,signalPublisher,createDelivery} from './remote-wire.mjs';
import {buildSignal,toWire,missingCheck} from './signal.mjs';
const C='a'.repeat(40),D='b'.repeat(40);
const cfg=()=>({control:'C:/vh/control',remotes:Object.fromEntries(Object.entries(TARGETS).map(([n,r])=>[n,{...r,sshKey:'C:/vh/'+n}]))});
const sig=(event='started')=>buildSignal({event,date:'2026-12-26',segment:1,reason_class:'none',consecutive_denied:0});
const temp=t=>{const dir=mkdtempSync(join(tmpdir(),'vh-wire-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;};
test('three fixed remotes; wrong repository, branch, missing or equivalent key path refused',()=>{
 const c=cfg();assert.equal(validateRemoteConfig(c.remotes),true);
 for(const mutate of [o=>o.public.sshKey='c:/VH/private',o=>o.signal.sshKey='C:/vh/../vh/private',o=>o.public.branch='main',o=>o.signal.url='git@github.com:x/y.git',o=>delete o.private.sshKey,o=>delete o.signal]){
  const x=cfg();mutate(x.remotes);assert.equal(validateRemoteConfig(x.remotes),false);}
});
test('each reviewed runner chooses exactly its key, removes inherited secrets and retains the allowlist',()=>{
 const seen=[];const {git}=sideRunners({source:{PATH:'x',PROGRAMDATA:'data',GITHUB_TOKEN:'secret'},config:cfg(),launch:(cmd,args,o)=>{seen.push(o.env);return {status:0,stdout:Buffer.from('x')};}});
 for(const s of ['private','public','signal'])git(s,'C:/vh/control',['ls-remote','fixture']);
 for(const [i,n] of ['private','public','signal'].entries()){
  assert.ok(seen[i].GIT_SSH_COMMAND.includes('-i "C:/vh/'+n+'"'));assert.equal(seen[i].GITHUB_TOKEN,undefined);assert.equal(seen[i].PROGRAMDATA,'data');}
});
function fake(fail){
 const calls=[];const git=(side,dir,args)=>{calls.push([side,args[0]]);if(fail?.(side,args[0]))return args[0]==='ls-remote'?D+'\trefs/heads/'+TARGETS[side].branch:(()=>{throw Error('failed')})();
  if(args[0]==='rev-parse')return C;if(args[0]==='ls-remote')return C+'\trefs/heads/'+TARGETS[side].branch+'\n';return '';};
 return {git,calls};
}
test('private verified before any public push; public independently verified',()=>{
 const f=fake();assert.deepEqual(mirror({root:'r',remotes:TARGETS,git:f.git}),{ok:true});
 assert.deepEqual(f.calls,[['private','rev-parse'],['private','push'],['private','ls-remote'],['public','rev-parse'],['public','push'],['public','ls-remote']]);
});
test('private readback mismatch stops before public and does not retry',()=>{
 const f=fake((s,v)=>s==='private'&&v==='ls-remote');assert.deepEqual(mirror({root:'r',remotes:TARGETS,git:f.git}),{ok:false,store:'private',stage:'readback',inconsistent:true});assert.equal(f.calls.length,3);
});
test('public readback mismatch is not success',()=>{
 const f=fake((s,v)=>s==='public'&&v==='ls-remote');assert.deepEqual(mirror({root:'r',remotes:TARGETS,git:f.git}),{ok:false,store:'public',stage:'readback',inconsistent:true});assert.equal(f.calls.length,6);
});
test('failure retains pending, same slot cannot resend even after restart, next slot sends once and strips extras',t=>{
 const outbox=join(temp(t),'outbox');let attempts=0;const publish=wire=>{attempts++;assert.equal(Object.keys(JSON.parse(wire)).length,9);return {ok:attempts>1};};
 const a=createDelivery({outbox,slot:'2026-12-26-1',publish});
 a.notify({...sig(),secret:'DO NOT EXPORT'});a.notify(sig('stopped'));assert.equal(a.failed,true);assert.equal(attempts,1);
 const b=createDelivery({outbox,slot:'2026-12-26-1',publish});assert.equal(b.flush(),false);assert.equal(attempts,1);
 const c=createDelivery({outbox,slot:'2026-12-26-2',publish});assert.equal(c.flush(),true);assert.equal(attempts,3);assert.equal(c.flush(),true);assert.equal(attempts,3);
});
test('real local signal repo: one fixed-path file, exact nine fields, no duplicate commit on readback/restart',t=>{
 const dir=temp(t),repo=join(dir,'remote.git'),w=join(dir,'work');
 const git=(side,cwd,args)=>{const q=spawnSync('git',['-c','user.name=fixture','-c','user.email=fixture@invalid','-c','commit.gpgsign=false','-c','core.autocrlf=false',...args],{cwd,encoding:'utf8',env:{...process.env,GIT_ALLOW_PROTOCOL:'file'}});if(q.error||q.status!==0)throw Error('local_git_failed');return q.stdout;};
 const g=(d,...a)=>git('signal',d,a);
 g(dir,'init','--bare','--initial-branch=main',repo);g(dir,'init','-b','main',w);writeFileSync(join(w,'README.md'),'fixture');g(w,'add','README.md');g(w,'commit','-m','fixture');g(w,'push',repo,'HEAD:main');
 const publish=signalPublisher({remote:{url:repo,branch:'main'},git,tempRoot:dir}),wire=toWire(sig())+'\n';
 assert.deepEqual(publish(wire),{ok:true,existing:false});
 const head=g(repo,'rev-parse','main').trim(),paths=g(repo,'diff-tree','--no-commit-id','--name-only','-r',head).trim().split('\n');
 assert.equal(paths.length,1);assert.match(paths[0],/^signal\/vh\/2026-12-26-seg1-started-[a-f0-9]{64}\.json$/);assert.equal(g(repo,'show',head+':'+paths[0]),wire);
 assert.deepEqual(publish(wire),{ok:true,existing:true});assert.equal(g(repo,'rev-parse','main').trim(),head);
});

test('Windows aliases and alternate streams are rejected, not silently treated as separate keys',()=>{
 for(const key of ['C:/vh/private.','C:/vh/private ','C:/vh/private:stream','C:/vh/./private','C:/vh/../private','C:/vh/NUL.txt','C:/vh//private']){
  const c=cfg();c.remotes.public.sshKey=key;assert.equal(validateRemoteConfig(c.remotes),false,key);
 }
});
test('corrupt queue and ACK are preserved while later valid signals are delivered',t=>{
 const outbox=join(temp(t),'outbox');let sent=[];
 const a=createDelivery({outbox,slot:'2026-12-26-1',publish:w=>{sent.push(w);return {ok:true};}});
 a.notify(sig());const state=outbox+'.delivery';
 const ack=readdirSync(state).find(n=>n.endsWith('.ack'));writeFileSync(join(state,ack),'corrupt');
 writeFileSync(join(outbox,'0001-stopped.json'),'{damaged');
 const b=createDelivery({outbox,slot:'2026-12-26-2',publish:w=>{sent.push(w);return {ok:true};}});
 b.notify(sig('halted'));
 assert.deepEqual(sent.map(w=>JSON.parse(w).event),['started','started','halted']);
 assert.equal(b.failed,true);assert.equal(readFileSync(join(outbox,'0001-stopped.json'),'utf8'),'{damaged');
 assert.equal(readdirSync(join(state,'quarantine')).length,2);
});

test('watcher ignores malformed public records but reports their count without content',t=>{
 const h=temp(t);
 mkdirSync(join(h,'tools'));mkdirSync(join(h,'vh'));mkdirSync(join(h,'signal','vh'),{recursive:true});
 copyFileSync(new URL('./signal.mjs',import.meta.url),join(h,'tools','vh-signal.mjs'));
 copyFileSync(new URL('./tools/vh-missing-check.mjs',import.meta.url),join(h,'tools','vh-missing-check.mjs'));
 writeFileSync(join(h,'vh','race-days.json'),'["2026-12-26"]');
 writeFileSync(join(h,'signal','vh','corrupt.json'),'{SECRET_TEST_MARKER');
 const q=spawnSync(process.execPath,['tools/vh-missing-check.mjs'],{cwd:h,env:{PATH:process.env.PATH,VH_SEGMENT:'1',VH_NOW:String(Date.parse('2026-12-26T09:45:00+09:00'))},encoding:'utf8'});
 assert.equal(q.status,0);assert.match(q.stderr,/VH_SIGNAL_INVALID_RECORDS 1/);assert.ok(!q.stderr.includes('SECRET_TEST_MARKER'));
 assert.ok(existsSync(join(h,'signal','vh','2026-12-26-seg1-missing.json')));
});
test('same-slot halt dominates resumed; a future resume does not unsuppress earlier slots',()=>{
 const halt=buildSignal({event:'halted',date:'2026-12-26',segment:1,reason_class:'inconsistent',consecutive_denied:0});
 const resumed={...halt,event:'resumed',reason_class:'none'};
 const later={...resumed,date:'2026-12-27'};
 const check=(date,signals)=>missingCheck({signals,date,segment:1,raceDays:['2026-12-26','2026-12-27']});
 assert.equal(check('2026-12-26',[halt,resumed,later]),null);
 assert.equal(check('2026-12-27',[halt,resumed,later]).event,'missing');
});
