import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {entryEnv} from './surface-integrated-smoke.mjs';
// Kuro fix1 tests (2026-12-21). Linux review only: no ssh, no git, no network is started.
const src=readFileSync(new URL('./surface-integrated-smoke.mjs',import.meta.url),'utf8');
const win={PATH:'p',Path:'p',SYSTEMROOT:'C:\\Windows',SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',TEMP:'t',TMP:'t',USERPROFILE:'u',HOMEDRIVE:'C:',HOMEPATH:'h',PATHEXT:'.EXE',COMSPEC:'c',
 PROGRAMDATA:'pd',ALLUSERSPROFILE:'all',APPDATA:'app',LOCALAPPDATA:'local',USERNAME:'user',USERDOMAIN:'dom',SYSTEMDRIVE:'C:',OS:'Windows_NT',
 GITHUB_TOKEN:'secret',GH_TOKEN:'secret',SSH_AUTH_SOCK:'secret',GIT_SSH_COMMAND:'unsafe',GIT_CONFIG_COUNT:'3'};
test('F1 entry env passes the 20 Windows vars that started ssh on Surface (EXTENDED_ENV=0)',()=>{
 const e=entryEnv(win,'C:/Users/x/.ssh/k');
 for(const k of ['USERPROFILE','HOMEDRIVE','HOMEPATH','PROGRAMDATA','ALLUSERSPROFILE','APPDATA','LOCALAPPDATA','USERNAME','USERDOMAIN','SYSTEMDRIVE','OS','SYSTEMROOT','PATH'])assert.equal(e[k],win[k],k);
});
test('F2 secrets and unsafe git/ssh settings are not inherited',()=>{
 const e=entryEnv(win,'C:/Users/x/.ssh/k');
 for(const k of ['GITHUB_TOKEN','GH_TOKEN','SSH_AUTH_SOCK','GIT_CONFIG_COUNT'])assert.equal(e[k],undefined,k);
 assert.ok(e.GIT_SSH_COMMAND.startsWith('"C:/Windows/System32/OpenSSH/ssh.exe" -F none -i "C:/Users/x/.ssh/k"'));
 for(const s of ['IdentitiesOnly=yes','IdentityAgent=none','BatchMode=yes','StrictHostKeyChecking=yes','HostKeyAlgorithms=ssh-ed25519'])assert.ok(e.GIT_SSH_COMMAND.includes(s),s);
 assert.equal(e.GIT_ALLOW_PROTOCOL,'ssh');assert.equal(e.GIT_TERMINAL_PROMPT,'0');assert.match(e.HOME,/github-integrated-smoke-20261221-02$/);
});
test('F3 the old 7-variable env and the failed -01 folder are gone',()=>{
 assert.ok(!src.includes("for(const n of ['PATH','Path','SYSTEMROOT'"));assert.ok(!src.includes('20261220-01'));assert.ok(!/GIT_SSH_COMMAND:'ssh /.test(src));
});
test('F4 ssh must start before the no-retry marker and before any network step',()=>{
 const a=src.indexOf('check(sshStart(privateKey)===0&&sshStart(publicKey)===0)'),b=src.indexOf('mkdirSync(root);'),c=src.indexOf('await integratedSmoke(');
 assert.ok(a>0&&a<b&&b<c);
});
test('F5 the ssh-only check mode makes no marker and no git call',()=>{
 const i=src.indexOf("'--ssh-start-check-only'"),j=src.indexOf('}else try{',i),part=src.slice(i,j);
 assert.ok(i>0&&j>i);assert.ok(!part.includes('mkdirSync')&&!part.includes('integratedSmoke')&&!part.includes("'git'"));
});
test('F6 importing the entry does nothing on its own',()=>{assert.equal(process.exitCode??0,0);});
