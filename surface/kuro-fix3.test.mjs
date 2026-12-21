import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';import {join} from 'node:path';
import {localGit,runFixture} from './local-transaction.mjs';
// Kuro fix3 tests (2026-12-21). Fictional local Git only. No network.
function setup(t){const root=mkdtempSync(join(tmpdir(),'vh-integrated-git-'));t.after(()=>rmSync(root,{recursive:true,force:true}));const g=localGit(root);
 for(const name of ['private','public']){const bare=join(root,name+'.git'),work=join(root,name+'-initial');g(root,'init','--bare','--initial-branch=main',bare);g(root,'init','-b','main',work);const f=name==='public'?'heads-trial.jsonl':'README.md';writeFileSync(join(work,f),name==='public'?'':'fictional only');g(work,'add','--',f);g(work,'commit','-m','initial fixture');g(work,'push',bare,'HEAD:refs/heads/main');}
 const head=n=>g(join(root,n+'.git'),'rev-parse','refs/heads/main').toString().trim();
 const show=(n,p)=>g(join(root,n+'.git'),'show','refs/heads/main:'+p);
 const run=(opts={})=>runFixture({root,date:'2026-12-26',segment:1,genesisApproved:true,...opts});return {root,head,show,run};}
const pins=f=>({private:f.head('private'),public:f.head('public')});
test('K1 pinned initial bases match: genesis proceeds',async t=>{const f=setup(t);const r=await f.run({initialBases:pins(f)});assert.equal(r.ok,true);});
test('K2 private base differs from pin: stop before generation, refs unchanged, hold recorded',async t=>{const f=setup(t);const a=f.head('private'),b=f.head('public');
 const r=await f.run({initialBases:{private:'1'.repeat(40),public:b}});assert.equal(r.ok,false);assert.equal(r.reason,'initial_base_mismatch');
 assert.equal(f.head('private'),a);assert.equal(f.head('public'),b);assert.ok(!existsSync(join(f.root,'engine','runs')));assert.ok(existsSync(join(f.root,'state','hold.json')));
 assert.equal((await f.run({initialBases:pins(f)})).ok,false);});
test('K3 public base differs from pin: stop, refs unchanged',async t=>{const f=setup(t);const a=f.head('private'),b=f.head('public');
 const r=await f.run({initialBases:{private:a,public:'2'.repeat(40)}});assert.equal(r.reason,'initial_base_mismatch');assert.equal(f.head('private'),a);assert.equal(f.head('public'),b);});
test('K4 malformed pins are refused without writing',async t=>{for(const bad of [{},{private:'abc',public:'abc'},{private:'A'.repeat(40),public:'a'.repeat(40)},{private:'a'.repeat(40),public:'a'.repeat(40),extra:1},'x']){
 const f=setup(t);const a=f.head('private'),b=f.head('public');const r=await f.run({initialBases:bad});assert.equal(r.ok,false,JSON.stringify(bad));assert.equal(f.head('private'),a);assert.equal(f.head('public'),b);}});
test('K5 later segment keeps the existing continuity check with the pin present',async t=>{const f=setup(t);const p=pins(f);assert.equal((await f.run({initialBases:p})).ok,true);
 assert.equal((await f.run({segment:2,genesisApproved:false,initialBases:p})).ok,true);});

