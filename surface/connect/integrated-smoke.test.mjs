import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {integratedSmoke,PRIVATE_PATH,PUBLIC_PATH} from './integrated-smoke.mjs';
const text=b=>b.toString().trim();
function setup(t){
 const root=mkdtempSync(join(tmpdir(),'vh-remote-integration-test-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const hooks=join(root,'hooks'),config=join(root,'config');mkdirSync(hooks);writeFileSync(config,'');
 const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:config,GIT_ALLOW_PROTOCOL:'file',GIT_TERMINAL_PROMPT:'0'};
 const git=(dir,...args)=>{const r=spawnSync('git',['-c','core.hooksPath='+hooks,'-c','core.autocrlf=false','-c','user.name=fixture','-c','user.email=fixture@invalid','-c','commit.gpgsign=false','-C',dir,...args],{env});if(r.error||r.status!==0)throw Error('git_failed');return r.stdout;};
 function init(name,files){
  const bare=join(root,name+'.git'),work=join(root,name+'-init');git(root,'init','--bare','--initial-branch=main',bare);git(root,'init','-b','main',work);
  for(const [p,s] of Object.entries(files))writeFileSync(join(work,p),s);
  git(work,'add','.');git(work,'commit','-m','initial');git(work,'push',bare,'HEAD:refs/heads/main');return bare;
 }
 const privateRemote=init('private',{'README.md':'fictional private'}),publicRemote=init('public',{'README.md':'fictional public','heads-smoke.jsonl':'prior isolated test'});
 const head=p=>text(git(p,'rev-parse','refs/heads/main'));
 const privateBase=head(privateRemote),publicBase=head(publicRemote),calls=[];
 const wrap=(side,fn)=> (d,...a)=>{calls.push([side,...a]);return fn(d,...a);};
 const opt={root,privateGit:wrap('private',git),publicGit:wrap('public',git),privateRemote,publicRemote,privateBase,publicBase};
 const run=(patch={})=>integratedSmoke({...opt,...patch});
 return {root,git,wrap,calls,head,privateRemote,publicRemote,privateBase,publicBase,run};
}
test('full integration saves exactly two files then publishes only three head fields, independent readback',async t=>{
 const x=setup(t),r=await x.run();assert.equal(r.ok,true,JSON.stringify(r));assert.equal(r.privateVerified,true);assert.equal(r.publicVerified,true);
 assert.equal(x.head(x.privateRemote),r.privateCommit);assert.equal(x.head(x.publicRemote),r.publicCommit);
 assert.equal(text(x.git(x.privateRemote,'diff','--name-only',x.privateBase,r.privateCommit)),PRIVATE_PATH+'/head.json\n'+PRIVATE_PATH+'/ledger.jsonl');
 assert.equal(text(x.git(x.publicRemote,'diff','--name-only',x.publicBase,r.publicCommit)),PUBLIC_PATH);
 assert.deepEqual(Object.keys(JSON.parse(x.git(x.publicRemote,'show','HEAD:'+PUBLIC_PATH))).sort(),['hash','run_id','seq']);
 const pushes=x.calls.filter(a=>a[1]==='push');assert.deepEqual(pushes.map(a=>a[0]),['private','public']);
 assert.ok(x.calls.findIndex(a=>a[0]==='private'&&a[1]==='show'&&a[2].startsWith('HEAD:'+PRIVATE_PATH))<x.calls.findIndex(a=>a[0]==='public'&&a[1]==='push'));
 assert.equal((await x.run()).ok,false);assert.equal(x.calls.filter(a=>a[1]==='push').length,2);
});
test('wrong pinned ref stops before either push',async t=>{
 const x=setup(t),r=await x.run({privateBase:'0'.repeat(40)});assert.equal(r.stage,'preflight');assert.equal(x.calls.filter(a=>a[1]==='push').length,0);
});
test('private push failure never allows public push',async t=>{
 const x=setup(t),r=await x.run({privateGit:x.wrap('private',(d,...a)=>{if(a[0]==='push')throw Error('denied');return x.git(d,...a);})});
 assert.equal(r.stage,'private-push');assert.equal(r.privateAck,false);assert.equal(x.head(x.publicRemote),x.publicBase);assert.ok(existsSync(join(x.root,'attempt','hold.json')));
});
test('private readback mismatch preserves committed private evidence, no public push',async t=>{
 const x=setup(t),r=await x.run({privateGit:x.wrap('private',(d,...a)=>{if(d.endsWith('private-readback')&&a[0]==='show')return Buffer.from('wrong');return x.git(d,...a);})});
 assert.equal(r.stage,'private-readback');assert.equal(r.privateAck,true);assert.equal(r.privateVerified,false);assert.equal(x.head(x.publicRemote),x.publicBase);
});
test('public push competition fails without overwriting the rival commit',async t=>{
 const x=setup(t),rival=join(x.root,'rival');x.git(x.root,'clone',x.publicRemote,rival);let rivalHead;
 const r=await x.run({publicGit:x.wrap('public',(d,...a)=>{
  if(a[0]==='push'){writeFileSync(join(rival,'rival.txt'),'other');x.git(rival,'add','rival.txt');x.git(rival,'commit','-m','rival');x.git(rival,'push','origin','HEAD:refs/heads/main');rivalHead=text(x.git(rival,'rev-parse','HEAD'));}
  return x.git(d,...a);
 })});
 assert.equal(r.stage,'public-push');assert.equal(r.privateVerified,true);assert.equal(r.publicAck,false);assert.equal(x.head(x.publicRemote),rivalHead);
});
test('public readback mismatch is not counted as success; no retry',async t=>{
 const x=setup(t),r=await x.run({publicGit:x.wrap('public',(d,...a)=>{if(d.endsWith('public-readback')&&a[0]==='show')return Buffer.from('bad');return x.git(d,...a);})});
 assert.equal(r.stage,'public-readback');assert.equal(r.publicAck,true);assert.equal(r.publicVerified,false);assert.equal(r.ok,false);assert.equal((await x.run()).ok,false);assert.equal(x.calls.filter(a=>a[1]==='push').length,2);
});
test('wrong public tree with otherwise matching pin fails before writes',async t=>{
 const x=setup(t),r=await x.run({publicGit:x.wrap('public',(d,...a)=>a[0]==='ls-tree'?Buffer.from('README.md\nwrong.txt'):x.git(d,...a))});
 assert.equal(r.stage,'preflight');assert.equal(x.calls.filter(a=>a[1]==='push').length,0);
});
