import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {localGit} from './local-transaction.mjs';
import {PIN,PACKAGE_SHA} from './surface-start-gate.mjs';
import {runAutoSlot,initControl,fileNotifier} from './auto-resume.mjs';
import {liveDeps} from './live-bridge.mjs';
// Kuro (2026-12-21): v0.4.3 liveTransport + netkeiba parsers inside the 03 flow, with a FAKE fetch.
// Synthetic pages only; no real site is contacted.
const date='2026-12-26',policy={mode:'offline-only',enabled:true,approvedDates:[date,'2026-12-27'],genesisApproved:true};
const at=(d,t)=>Date.parse(d+'T'+t+':00+09:00');
const ID='202606050501';
const page=b=>({status:200,ok:true,headers:{get:()=>'text/html; charset=utf-8'},arrayBuffer:async()=>new TextEncoder().encode(b).buffer});
function fakeSite(oddsStatus=200){
 const calls=[];
 const f=async(url,opt)=>{calls.push({url,ua:opt.headers['User-Agent']});
  if(url.includes('/race/list/'))return page(`<a href="/race/${ID}/">R</a>`);
  if(url.includes('shutuba'))return page(`<div>09:40発走</div><table><tr class="HorseList"><td class="Waku1">1</td><td><a id="db_2026100001" href="#">x</a></td></tr></table>`);
  if(url.includes('api_get_jra_odds'))return oddsStatus===200?page('{"data":{"odds":{"1":{"01":["2.9"]}}}}'):{...page(''),status:oddsStatus,ok:false};
  return {...page(''),status:404,ok:false};};
 f.calls=calls;return f;
}
function setup(t){
 const root=mkdtempSync(join(tmpdir(),'vh-connection-fixture-')),control=mkdtempSync(join(tmpdir(),'vh-auto-control-'));
 t.after(()=>{const l=join(control,'roots.log');for(const d of [root,...(existsSync(l)?readFileSync(l,'utf8').split('\n').filter(Boolean):[])])rmSync(d,{recursive:true,force:true});rmSync(control,{recursive:true,force:true});});
 const g=localGit(root);
 for(const n of ['private','public']){const repo=join(root,n+'.git'),w=join(root,n+'-initial');g(root,'init','--bare','--initial-branch=main',repo);g(root,'init','-b','main',w);const f=n==='public'?'heads-trial.jsonl':'README.md';writeFileSync(join(w,f),n==='public'?'':'fictional only');g(w,'add','--',f);g(w,'commit','-m','fictional genesis');g(w,'push',repo,'HEAD:refs/heads/main');}
 initControl(control,root);
 return {root,control,g,notify:fileNotifier(join(control,'outbox'))};
}
const simClock=start=>{let now=start;return {now:()=>now,sleepUntil:async t=>{now=Math.max(now,t);}};};
test('L1 v0.4.3 acquisition runs inside 03: roster, recheck, odds; saved and published; browser names; 1s spacing',async t=>{
 const f=setup(t),site=fakeSite(),times=[];const clock=simClock(at(date,'09:20'));
 const fetch=async(u,o)=>{times.push(clock.now());return site(u,o);};
 const r=await runAutoSlot({control:f.control,policy,now:at(date,'09:20'),segment:1,commit:PIN,packageSha:PACKAGE_SHA,notify:f.notify,observe:()=>liveDeps({fetch,clock})});
 assert.equal(r.ok,true);assert.equal(r.privateReadback,true);assert.equal(r.publicReadback,true);
 assert.ok(site.calls.some(c=>c.url.startsWith('https://db.netkeiba.com/race/list/20261226/')));
 assert.ok(site.calls.filter(c=>c.url.includes('api_get_jra_odds')).length>=1);
 for(const c of site.calls)assert.match(c.ua,/^Mozilla\/5\.0 .* Chrome\/124\.0\.0\.0 (Mobile )?Safari\/537\.36$/);
 for(let i=1;i<times.length;i++)assert.ok(times[i]-times[i-1]>=1000);
 const led=f.g(join(f.root,'private.git'),'show','refs/heads/main:fixtures/trial/2026-12-26/seg1/trial-202612261-1/ledger.jsonl').toString();
 assert.ok(led.includes('odds_snapshot')&&led.includes(ID));
});
test('L2 403 from the source: stop at once, no further requests, status kept privately, signal says 403 only',async t=>{
 const f=setup(t),site=fakeSite(403);const clock=simClock(at(date,'09:20'));
 const r=await runAutoSlot({control:f.control,policy,now:at(date,'09:20'),segment:1,commit:PIN,packageSha:PACKAGE_SHA,notify:f.notify,observe:()=>liveDeps({fetch:site,clock})});
 assert.equal(r.ok,false);
 const odds=site.calls.filter(c=>c.url.includes('api_get_jra_odds')).length,last=site.calls.at(-1);
 assert.equal(odds,1);assert.ok(last.url.includes('api_get_jra_odds'));
 const led=f.g(join(f.root,'private.git'),'show','refs/heads/main:fixtures/trial/2026-12-26/seg1/trial-202612261-1/ledger.jsonl').toString();
 assert.ok(led.includes('"http_status":403'));
 assert.equal(f.g(join(f.root,'public.git'),'show','refs/heads/main:heads-trial.jsonl').toString(),'');
 const s=readdirSync(join(f.control,'outbox')).map(n=>JSON.parse(readFileSync(join(f.control,'outbox',n),'utf8')));
 assert.deepEqual(s.map(x=>[x.event,x.http_status]),[['started',null],['stopped',403]]);
});
test('L3 building live deps never fetches by itself and refuses without a fetch',()=>{
 assert.throws(()=>liveDeps({clock:simClock(0)}));
 let n=0;liveDeps({fetch:async()=>{n++;},clock:simClock(0)});assert.equal(n,0);
});

