import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildEntryEnv,makeReviewedRunner} from './git-entry-policy.mjs';
const config={root:'C:/fixture',key:'C:/fixture/key',sshPath:'C:\\Windows\\System32\\OpenSSH\\ssh.exe'};
const env=buildEntryEnv({PATH:'x',USERPROFILE:'profile',PROGRAMDATA:'data',APPDATA:'app',SSH_AUTH_SOCK:'secret',GITHUB_TOKEN:'secret',GIT_CONFIG_COUNT:'5',GIT_SSH_COMMAND:'unsafe'},config);
test('expanded allowlist and fixed SSH policies, no inherited secrets or config',()=>{
 assert.equal(env.PROGRAMDATA,'data');assert.equal(env.APPDATA,'app');assert.equal(env.USERPROFILE,'profile');
 for(const n of ['SSH_AUTH_SOCK','GITHUB_TOKEN','GIT_CONFIG_COUNT'])assert.equal(env[n],undefined);
 for(const s of ['StrictHostKeyChecking=yes','IdentityAgent=none','BatchMode=yes','IdentitiesOnly=yes','-F none'])assert.ok(env.GIT_SSH_COMMAND.includes(s));
 assert.equal(env.GIT_ALLOW_PROTOCOL,'ssh');assert.ok(env.GIT_SSH_COMMAND.startsWith('"C:/Windows/System32/OpenSSH/ssh.exe"'));
});
test('reject unapproved SSH path or unsafe quote',()=>{
 assert.throws(()=>buildEntryEnv({}, {...config,sshPath:'other'}));assert.throws(()=>buildEntryEnv({}, {...config,key:'C:/bad"key'}));
});
test('failure exposes only side action category and exit; second call blocked',()=>{
 let calls=0;
 const run=makeReviewedRunner({side:'public',root:config.root,env,launch:()=>{calls++;return {status:128,stderr:'Permission denied (publickey) PRIVATE_FIXTURE_TEXT'};}});
 assert.throws(()=>run('C:/fixture','clone','fixture'),e=>e.message.includes('authentication_denied')&&e.message.includes('"side":"public"')&&e.message.includes('"verb":"clone"')&&!e.message.includes('PRIVATE_FIXTURE_TEXT'));
 assert.throws(()=>run('C:/fixture','clone','fixture'),/runner_stopped_no_retry/);assert.equal(calls,1);
});
test('success keeps byte content and sends only fixed options',()=>{
 const result=Buffer.from('abc\n');
 const run=makeReviewedRunner({side:'private',root:config.root,env,launch:(command,argv,opts)=>{
  assert.equal(command,'git');assert.equal(opts.env,env);assert.equal(opts.timeout,120000);assert.ok(argv.includes('core.autocrlf=false'));assert.ok(argv.includes('commit.gpgsign=false'));return {status:0,stdout:result};
 }});
 assert.equal(run('C:/fixture','show','HEAD:README.md'),result);
});
test('launcher throw fails closed and cannot be retried',()=>{
 let calls=0;const run=makeReviewedRunner({side:'private',root:config.root,env,launch:()=>{calls++;throw Error('secret');}});
 assert.throws(()=>run('C:/fixture','clone','fixture'),e=>e.message.includes('process_error')&&!e.message.includes('secret'));
 assert.throws(()=>run('C:/fixture','clone','fixture'),/runner_stopped_no_retry/);assert.equal(calls,1);
});

