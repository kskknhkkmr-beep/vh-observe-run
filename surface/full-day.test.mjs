import {acquireLock} from './durable-state.mjs';
// Kuro (2026-12-26): 実際の番組表3日分で、朝と昼の2回だけで全レースが取れることを確かめる（通信なし）
import {canon,sha256} from './engine/adapter/src/canon.mjs';import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {proofCheck} from './proof-check.mjs';import {countDay} from './full-day-count.mjs';import {runSlot,loadConfig,validateInstallConfig} from './surface-run.mjs';import {TARGETS} from './remote-wire.mjs';import {initControl} from './auto-resume.mjs';import {DAYS,races,site} from './full-day-fixture.mjs';
const E={...process.env,GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@t',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@t'},C='a'.repeat(40);
const g=(cwd,a)=>{const r=spawnSync('git',a,{cwd,encoding:'utf8',env:E,maxBuffer:1<<26});if(r.status!==0)throw Error(a.join(' ')+r.stderr);return r.stdout;};
const J=n=>new Date(n+9*3600e3).toISOString().slice(11,19);
function world(raceDays,more){
 const rem=mkdtempSync(join(tmpdir(),'rem-')),control=join(mkdtempSync(join(tmpdir(),'ctl-')),'control');mkdirSync(control);const remotes={},bases={};
 for(const [s,b,f] of [['private','main','README.md'],['public','vh-trial-head','heads-trial.jsonl']]){const w=join(rem,s),bare=join(rem,s+'.git');g(rem,['init','-q','-b',b,w]);writeFileSync(join(w,f),s==='public'?'':'x');g(w,['add','.']);g(w,['commit','-qm','i']);g(rem,['clone','-q','--bare',w,bare]);remotes[s]={url:bare,branch:b};bases[s]=g(bare,['rev-parse','refs/heads/'+b]).trim();}
 const root=mkdtempSync(join(tmpdir(),'vh-connection-fixture-surface-'));for(const s of ['private','public']){const d=join(root,s+'.git');g(root,['clone','-q','--bare','--single-branch','--branch',remotes[s].branch,remotes[s].url,d]);if(s==='public'){g(d,['update-ref','refs/heads/main','refs/heads/vh-trial-head']);g(d,['symbolic-ref','HEAD','refs/heads/main']);}}
 initControl(control,root);const config={control,expectedCommit:C,raceDays,remotes,initialBases:bases,...more};
 return {config,async run(day,segment,{latency=800,denyAfter=Infinity,extra={},failAt=0,move=null,oversleep=null,stall=null,live=null}={}){
  const sent=[];let n=Date.parse(day+'T'+(segment===1?'09:20:00':'11:50:00')+'+09:00'),calls=0;const events=[],base=site(races(day,extra),{latency,tick:x=>{n+=x;},change:id=>move&&id===move.id&&J(n)>=move.after?move.to:null});
  const fetch=async u=>{if(u.includes('api_get_jra_odds'))sent.push([/race_id=(\d{12})/.exec(u)[1],n]);if(++calls===failAt)throw Error('net');return calls>denyAfter?{status:403,ok:false}:base(u);};
  const r=await runSlot({config,segment,now:n,live:live&&(()=>({push:h=>live(h,n),close:async()=>live.close?.(config)})),installedCommit:C,fetch,notify:e=>events.push(e.event),git:(s,c,a)=>g(c,a),clock:{now:()=>n,sleepUntil:async t=>{n=Math.max(n,t);if(oversleep&&J(t)===oversleep.at)n=t+oversleep.ms;if(stall&&J(t)>=stall.from&&J(t)<=stall.to)n=t+stall.ms;}}});
  const tally=(date,s)=>{const f=x=>spawnSync('git',['-C',remotes.private.url,'show',`main:fixtures/trial/${date}/seg${s}/trial-${date.replaceAll('-','')}${s}-1/${x}`],{encoding:'utf8',maxBuffer:1<<26}).stdout,ledger=f('ledger.jsonl'),head=f('head.json');return {ledger,head,count:countDay({ledger,head,date,segment:s})};};
  const pub=g(remotes.public.url,['show','vh-trial-head:heads-trial.jsonl']).split('\n').filter(Boolean).map(JSON.parse);
  const p=`fixtures/trial/${day}/seg${segment}/trial-${day.replaceAll('-','')}${segment}-1/ledger.jsonl`;
  const rows=spawnSync('git',['-C',remotes.private.url,'show','main:'+p],{encoding:'utf8',maxBuffer:1<<26}).stdout.split('\n').filter(Boolean).map(JSON.parse),per={};
  for(const x of rows)if(x.type==='odds_snapshot'&&x.run_id===`trial-${day.replaceAll('-','')}${segment}-1`)per[x.body.race_id]=(per[x.body.race_id]??0)+1;
  return {r,sent,end:J(n),per,events,calls,pub,...tally(day,segment)};
 }};
}
for(const latency of [800,9000])for(const day of Object.keys(DAYS))test(`全レース：${day}（通信${latency}ms）は、朝と昼で全レース4回ずつ取れ、時間もぶつからない`,async()=>{
 const w=world([day],{all_races_from:day+'-1'}),a=await w.run(day,1,{latency}),b=await w.run(day,2,{latency});
 assert.equal(a.r.ok,true);assert.equal(b.r.ok,true);
 const per={...a.per,...b.per},all=[...races(day).keys()];assert.equal(Object.keys(a.per).length+Object.keys(b.per).length,all.length);
 for(const id of all)assert.equal(per[id],4,id+' '+races(day).get(id));
 assert.ok(a.end<'11:48:00','朝の終わり '+a.end);assert.ok(b.end<'16:25:00');
 assert.deepEqual(b.pub.map(x=>x.run_id),[1,2].map(s=>`trial-${day.replaceAll('-','')}${s}-1`));
 process.stderr.write(`${day} ${all.length}レース 朝${Object.keys(a.per).length}（〜${a.end}） 昼${Object.keys(b.per).length}（〜${b.end}） 通信回数 ${a.calls}+${b.calls}\n`);
});
test('何も書かなければ、今までどおり1レースだけ',async()=>{const w=world(['2026-12-26']);const a=await w.run('2026-12-26',1);assert.equal(a.r.ok,true);assert.equal(Object.keys(a.per).length,1);});
test('途中で断られたら、そこまでの記録は残し、以後は通信しない',async()=>{const w=world(['2026-12-26'],{all_races_from:'2026-12-26-1'});const a=await w.run('2026-12-26',1,{denyAfter:60});assert.equal(a.r.ok,false);assert.equal(a.calls,61);assert.ok(Object.keys(a.per).length>3);assert.ok(a.events.includes('stopped'));});
test('明日の形：朝は1レース、昼から全レース',async()=>{
 const d='2026-12-27',w=world([d],{all_races_from:d+'-2'}),a=await w.run(d,1),b=await w.run(d,2);assert.equal(a.r.ok,true);assert.equal(b.r.ok,true);
 assert.deepEqual(Object.values(a.per),[4]);assert.equal(Object.keys(b.per).length,14);assert.ok(Object.values(b.per).every(n=>n===4));
});
const REMOTES=Object.fromEntries(Object.entries(TARGETS).map(([k,v])=>[k,{url:v.url,branch:v.branch,sshKey:'C:/keys/'+k}]));
test('設定：書き間違いの all_races_from は受け付けない',()=>{
 const p=join(mkdtempSync(join(tmpdir(),'cfg-')),'c.json'),base={control:'C:/vh/control',expectedCommit:C,raceDays:['2026-12-27'],outbox:'C:/vh/outbox',series:'trial',counts_for_500R:false};
 const code=v=>{writeFileSync(p,JSON.stringify({...base,remotes:REMOTES,...(v===undefined?{}:{all_races_from:v})}));try{loadConfig(p);return 'ok';}catch(e){return e.message;}};
 assert.equal(code(),'ok');assert.equal(code('2026-12-27-2'),'ok');for(const v of ['2026-12-27','2026-12-27-3','2026-13-01-1','all',1,null])assert.notEqual(code(v),'ok');
});
const SAME={'202609050199':'14:15','202607050199':'14:15','202606050198':'14:16'};
for(const latency of [300,800,3000])test(`同じ時刻に3レース、1分後にもう1レースあっても、全部4回ずつ取れる（通信${latency}ms）`,async()=>{
 const d='2026-12-27',w=world([d],{all_races_from:d+'-2'}),b=await w.run(d,2,{latency,extra:SAME});
 assert.deepEqual([b.count.listed,b.count.complete,b.count.missing],[17,17,[]]);
 for(const r of b.ledger.trim().split('\n').map(JSON.parse).filter(r=>r.type==='odds_snapshot')){const before=Date.parse(r.body.post_time)-Date.parse(r.body.fetch_started_at);assert.ok(before<=360000&&before>300000,String(before));}
});
test('通信がとても遅い時（9秒）は、同時刻2レースでも取れる。3レースで欠けたら隠さず出し、発走5分前は越えない',async()=>{
 const d='2026-12-27';let w=world([d],{all_races_from:d+'-2'}),b=await w.run(d,2,{latency:7000,extra:{'202609050199':'14:15'}});assert.deepEqual([b.count.listed,b.count.complete],[15,15]);
 w=world([d],{all_races_from:d+'-2'});b=await w.run(d,2,{latency:9000,extra:SAME});assert.equal(b.r.ok,true);assert.equal(b.count.listed-b.count.complete,b.count.missing.length);
 for(const r of b.ledger.trim().split('\n').map(JSON.parse).filter(r=>r.type==='odds_snapshot'))assert.ok(Date.parse(r.body.post_time)-Date.parse(r.body.fetch_started_at)>300000);
});
test('発走時刻が変わって別のレースと同じ時刻になっても、両方取れる',async()=>{
 const d='2026-12-27',w=world([d],{all_races_from:d+'-2'}),b=await w.run(d,2,{move:{id:'202609050109',after:'13:30:00',to:'14:15'}});
 assert.deepEqual([b.count.listed,b.count.complete],[14,14]);assert.equal(b.ledger.split('\n').filter(l=>l.includes('"schedule_version"')&&l.includes('202609050109')).length>=2,true);
});
test('封印した元の版を1文字も変えていない。写しは元の行をほぼ全部そのまま持つ',()=>{
 const f=p=>readFileSync(new URL(p,import.meta.url),'utf8'),a=f('./engine/adapter/src/run.mjs');assert.equal(sha256(a),'7caeb97c6ae605ff07532d166db1c36118f90f9af2f0eba9cd46226e9bfb9767');
 const n=t=>t.replaceAll('./adapter/src/','./').split('\n'),b=n(f('./engine/run-all.mjs'));assert.equal(n(a).filter(l=>!b.includes(l)).length,6);
});
test('分け目：11:55発走までは朝、12:00発走は昼で取れる。11:56発走は間に合わず、理由が出る',async()=>{
 const d='2026-12-27',extra={'202607050101':'11:55','202607050102':'11:56','202607050103':'12:00'},w=world([d],{all_races_from:d+'-1'}),a=await w.run(d,1,{extra}),b=await w.run(d,2,{extra});
 assert.equal(a.per['202607050101'],4);assert.equal(b.per['202607050101'],undefined);assert.equal(a.per['202607050102'],undefined);assert.equal(b.per['202607050103'],4);assert.deepEqual(b.count.missing.map(m=>[m.race_id,m.reason]),[['202607050102','started_late']]);assert.ok(a.end<'11:50:50',a.end);
});
test('全部取れた回は欠けなし。通信の失敗も理由つきで出る',async()=>{
 const d='2026-12-27',w=world([d],{all_races_from:d+'-1'}),a=await w.run(d,1);assert.deepEqual([a.count.listed,a.count.complete,a.count.missing],[10,10,[]]);
 const b=await w.run(d,2,{failAt:30});assert.equal(b.r.ok,true);assert.equal(b.count.listed-b.count.complete,b.count.missing.length);assert.ok(b.count.missing.every(m=>m.reason==='fetch_failed'));
});
const rechain=rows=>{let prev='0'.repeat(64);const out=rows.map((r,i)=>{const x={...r,seq:i,prev_hash:prev};x.hash=sha256(canon({seq:x.seq,prev_hash:x.prev_hash,type:x.type,recorded_at:x.recorded_at,run_id:x.run_id,body:x.body}));prev=x.hash;return x;});const t=out.at(-1);return {ledger:out.map(x=>JSON.stringify(x)+'\n').join(''),head:JSON.stringify({seq:t.seq,hash:t.hash,run_id:t.run_id})};};
test('ジンの指摘：同じ記録が4回重なっても、取れたのは1枠。壊れた記録は数を出さず不明',async()=>{
 const d='2026-12-27',w=world([d]),a=await w.run(d,1),rows=a.ledger.trim().split('\n').map(JSON.parse),first=rows.find(r=>r.type==='odds_snapshot'),c=x=>countDay({...x,date:d,segment:1});
 assert.deepEqual([a.count.listed,a.count.complete,a.count.status],[1,1,'ok']);
 const dup=c(rechain([...rows.filter(r=>r.type!=='odds_snapshot'),first,first,first,first]));assert.deepEqual([dup.listed,dup.complete,dup.missing[0].got],[1,0,1]);
 assert.equal(c(rechain([...rows,first])).complete,1);
 const changed=structuredClone(first);changed.body.odds_count=99;assert.deepEqual([c(rechain([...rows,changed])).status,c(rechain([...rows,changed])).complete],['incomplete',null]);
 assert.equal(c({ledger:a.ledger+a.ledger.split('\n').at(-2)+'\n',head:a.head}).listed,null);assert.equal(c({ledger:a.ledger,head:'{}'}).status,'incomplete');
});
test('発走時刻が変わったら、最後の時刻の4枠だけを数える',async()=>{
 const d='2026-12-27',w=world([d]);const a=await w.run(d,1),rows=a.ledger.trim().split('\n').map(JSON.parse),v=rows.find(r=>r.type==='schedule_version'),id=v.body.race_id;
 const later=structuredClone(v);later.body.version=2;later.body.post_time=new Date(Date.parse(v.body.post_time)+600000).toISOString();later.body.observed_at=new Date(Date.parse(rows.at(-1).recorded_at)+1000).toISOString();
 const x=countDay({...rechain([...rows,later]),date:d,segment:1});assert.deepEqual([x.listed,x.complete,x.missing[0].race_id,x.missing[0].got],[1,0,id,0]);
});
test('起きるのが遅れても、発走5分前ちょうど・それより後には取りに行かない',async()=>{
 const d='2026-12-27',id='202606050109',near=async ms=>{const w=world([d],{all_races_from:d+'-2'}),b=await w.run(d,2,{latency:300,oversleep:{at:'14:09:45',ms}});assert.equal(b.r.ok,true);
  const left=b.ledger.trim().split('\n').map(JSON.parse).filter(r=>r.type==='odds_snapshot'&&r.body.race_id===id).map(r=>Date.parse(r.body.post_time)-Date.parse(r.body.fetch_started_at));assert.ok(left.every(x=>x>300000),String(left));return left.length;};
 assert.equal(await near(0),4);assert.equal(await near(12000),4);assert.equal(await near(12001),3);assert.equal(await near(15000),3);assert.equal(await near(16000),3);assert.equal(await near(600000),3);
});
test('通信を出す直前の待ちが延びて発走5分前を過ぎたら、通信は出ない（実際に送った時刻で確かめる）',async()=>{
 const d='2026-12-27',w=world([d],{all_races_from:d+'-2'}),post=Date.parse(d+'T14:15:00+09:00');
 // 14:15発走が2つ。最後の枠で、1つ目の後の「1秒あける」待ちが20秒に延びる
 const b=await w.run(d,2,{latency:300,extra:{'202609050199':'14:15'},stall:{from:'14:09:46',to:'14:09:47',ms:20000}});assert.equal(b.r.ok,true);
 const at=b.sent.filter(([id])=>['202606050109','202609050199'].includes(id)).map(([,n])=>post-n);assert.equal(at.length,7);assert.ok(at.every(x=>x>300000&&x<=360000),String(at));
 assert.deepEqual(b.count.missing.map(m=>[m.got,m.reason]),[[3,'fetch_failed']]);
 for(const [id,n] of b.sent){const p=[...races(d,{'202609050199':'14:15'})].find(([k])=>k===id)[1];assert.ok(Date.parse(d+'T'+p+':00+09:00')-n>300000);}
});
test('設定：置き場所は、正しい形の場所だけを受け付ける',()=>{
 const p=join(mkdtempSync(join(tmpdir(),'cfg-')),'c.json'),base={control:'C:/vh/control',expectedCommit:C,raceDays:['2026-12-27'],outbox:'C:/vh/outbox',series:'trial',counts_for_500R:false,remotes:REMOTES};
 const good=v=>{writeFileSync(p,JSON.stringify({...base,store_dir:v}));try{loadConfig(p);return true;}catch{return false;}};
 assert.ok(good('C:\\vh\\store'));for(const v of ['','store','../x','C:/vh/../x',1,null])assert.equal(good(v),false,String(v));
});
test('置き場所が、鍵・設定・知らせの箱・プログラムの場所と重なる設定は受け付けない',()=>{
 const base={control:'C:\\vh\\control',outbox:'C:\\vh\\outbox',expectedCommit:C,initialBases:{private:C,public:C},remotes:REMOTES},bad=v=>{try{validateInstallConfig({...base,store_dir:v});return false;}catch{return true;}};
 assert.equal(bad('C:\\vh\\store'),false);assert.equal(bad(undefined),false);
 for(const v of ['C:\\vh','C:\\vh\\control','C:/VH/Control/x','C:\\vh\\outbox','C:\\keys','C:\\keys\\private','C:\\vh\\other\\..\\control','C:\\vh\\.\\control','vh\\store'])assert.equal(bad(v),true,v);
});
test('発走前の証拠：GitHubの受付時刻（模擬）で照合する。送ってから5秒なら全レースの最後の1回まで証明、20秒なら最後の1回だけ間に合わない',async()=>{
 const d='2026-12-27',run='trial-202612272-1',extra={'202609050199':'14:15','202607050199':'14:15','202606050198':'14:16'},hs=[],w=world([d],{all_races_from:d+'-2'}),b=await w.run(d,2,{extra,live:(h,n)=>hs.push({h:{seq:h.seq,hash:h.hash,run_id:h.run_id},n})});
 assert.equal(b.count.complete,17);const ledger=b.ledger.trim().split('\n').map(l=>JSON.parse(l)),ref='refs/heads/vh-live-head';
 // 本物の git に、先端ごとに1コミット積む
 const mk=xs=>{const dir=mkdtempSync(join(tmpdir(),'vh-proof-')),g=(...a)=>{const r=spawnSync('git',['-C',dir,'-c','user.name=t','-c','user.email=t@t',...a],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};g('init','-q','-b','vh-live-head');writeFileSync(join(dir,'heads-live.jsonl'),'');g('add','.');g('commit','-qm','0');let p=g('rev-parse','HEAD');const start=p;
  const push=xs.map(x=>{writeFileSync(join(dir,'heads-live.jsonl'),JSON.stringify(x.h)+'\n',{flag:'a'});if(x.other)writeFileSync(join(dir,'x'),'1');g('add','.');g('commit','-qm','h');const o={before:p,after:g('rev-parse','HEAD'),n:x.n};p=o.after;return o;});return {dir,push,g,start};};
 const m=mk(hs),rec=(ms,o={},k=m)=>k.push.map(({n,...x})=>({...x,timestamp:new Date(n+ms).toISOString().slice(0,19)+'Z',activity_type:'push',ref,...o})),chk=(r,l=ledger,k=m,q=run,o={})=>proofCheck({ledger:l,repo:k.dir,receipts:{repo_id:7,complete:true,items:r,...o},run:q,trust:{repo_id:7,start:k.start}});
 const a=chk(rec(5000));assert.ok(a.ok&&a.races.length===17&&a.races.every(x=>x.latest_proven&&x.proven===4),JSON.stringify(a));
 const c=chk(rec(20000));assert.ok(c.races.every(x=>!x.latest_proven&&x.reason==='late_receipt'&&x.proven>=2));
 assert.ok(chk(rec(3600e3)).races.every(x=>x.proven===0));                                            // 終わってからの一括では証明にならない
 assert.ok(chk(rec(-60000)).races.every(x=>!x.latest_proven&&x.reason==='clock_mismatch'));            // 記録より前に受け付けた矛盾
 // 最後の先端だけを、書くより2秒前に受け付けた事にする：その先端は、自分も、間の行も証明しない（最後の1回だけが対象から外れる）
 {const last=hs.at(-1).h,before=ledger[hs.at(-2).h.seq],two=[hs.at(-1)],k=mk(two),one=ms=>chk(rec(ms,{},k),ledger,k).races.reduce((n,x)=>n+x.proven,0);assert.ok(last.seq>before.seq);const late=Date.parse(ledger[last.seq].recorded_at);
  assert.equal(chk([{...rec(0,{},k)[0],timestamp:new Date(late-2000).toISOString().slice(0,19)+'Z'}],ledger,k).races.reduce((n,x)=>n+x.proven,0),0);assert.ok(one(1000)>=1);
  // 同じ秒の中で前後が分からない受付（先端の記録が、受付の秒の始まりより後）も証明に使わない。ちょうどの時は使う
  const sec=Math.floor(late/1000)*1000,at=ms=>chk([{...rec(0,{},k)[0],timestamp:new Date(ms).toISOString()}],ledger,k).races.reduce((n,x)=>n+x.proven,0);assert.equal(at(late-1),0);assert.equal(at(late-500),0);assert.ok(at(late)>=1);assert.equal(at(sec)>0,sec===late);}
 assert.equal(chk([]).reason,'receipt_gap');                                      // 受付の記録が無い
 assert.equal(chk(rec(5000).slice(0,-1)).reason,'receipt_gap');                                         // 受付記録の取り漏れ
 assert.equal(chk(rec(5000).filter((_,i)=>i!==3)).reason,'receipt_gap');
 assert.equal(chk([...rec(5000),{...rec(5000)[0],activity_type:'force_push'}]).reason,'branch_rewritten');
 {const r=rec(5000);[r[2].after,r[3].after]=[r[3].after,r[2].after];assert.equal(chk(r).ok,false);}        // 受付とコミットの付け替え
 assert.equal(chk(rec(5000),ledger,m,'x').ok,false);
 assert.equal(chk(rec(5000).slice(1)).reason,'receipt_gap');                                            // 受付記録の前の方の抜け
 // 後から同じ版を作り直す・締切を過ぎてから発走を遅らせる
 const re=rows=>{let p='0'.repeat(64);return rows.map((r,i)=>{const x={seq:i,prev_hash:p,type:r.type,recorded_at:r.recorded_at,run_id:r.run_id,body:r.body};p=sha256(canon(x));return {...x,hash:p};});};
 {const v=ledger.find(r=>r.type==='schedule_version'),dup=re([...ledger,{...v,recorded_at:ledger.at(-1).recorded_at}]);assert.equal(chk(rec(5000),dup).reason,'schedule_conflict');}
 assert.equal(chk(rec(5000),ledger,m,run,{complete:false}).reason,'receipts_incomplete');assert.equal(chk(rec(5000),ledger,m,run,{repo_id:8}).reason,'other_repo');assert.equal(chk([...rec(5000),{...rec(5000)[0],activity_type:'branch_creation'}]).reason,'branch_rewritten');
 {const x=rec(5000),z=x.at(-1);assert.equal(chk([z,{...z,before:z.after,after:z.before}]).ok,false);}      // 輪になった受付記録でも止まる
 {const x=rec(5000);x[4].timestamp='2026-12-27T01:00:00Z';assert.equal(chk(x).reason,'time_reversed');}
 // 発走を14:15→14:20に遅らせた変更：変更そのものが、前の締切（14:10）より前に受け付けられた時だけ、締切が延びる。鎖も受付もすべて作り直して確かめる
 {const J=t=>Date.parse('2026-12-27T'+t+'+09:00'),row=(type,t,body)=>({type,recorded_at:'2026-12-27T'+t+'.000+09:00',run_id:run,body}),sv=(version,p)=>({race_id:'R',version,post_time:'2026-12-27T'+p+':00+09:00'}),l=re([row('schedule_version','14:00:00',sv(1,'14:15')),row('schedule_version','14:09:59',sv(2,'14:20')),row('odds_snapshot','14:10:30',{race_id:'R',schedule_version:2,odds_count:9,fetch_started_at:'2026-12-27T14:10:29.000+09:00'})]);
  const go=(...ts)=>{const k=mk(ts.map(([seq,t])=>({h:{seq,hash:l[seq].hash,run_id:run},n:J(t)})));return chk(rec(0,{},k),l,k).races[0];};
  assert.equal(go([2,'14:11:00']).latest_proven,false);assert.equal(go([1,'14:10:00'],[2,'14:11:00']).latest_proven,false);assert.equal(go([1,'14:09:59'],[2,'14:11:00']).latest_proven,true);   // 秒の切り捨てを見込んでも14:10より前
  const l2=l;l2.splice(0,3,...re([row('schedule_version','14:00:00',sv(1,'14:15')),row('schedule_version','14:09:40',sv(2,'14:20')),row('odds_snapshot','14:10:30',{race_id:'R',schedule_version:2,odds_count:9,fetch_started_at:'2026-12-27T14:10:29.000+09:00'})]));
  assert.equal(go([1,'14:09:45'],[2,'14:11:00']).latest_proven,true);assert.equal(go([1,'14:09:30'],[2,'14:11:00']).latest_proven,false);}
 const small=hs.slice(0,3);{const k=mk(small.map((x,i)=>i===1?{...x,other:true}:x));assert.equal(chk(rec(5000,{},k),ledger,k).reason,'commit_content');}   // 別の物も足したコミット
 {const k=mk(hs.map(x=>({...x,h:{...x.h,hash:'0'.repeat(64)}})));assert.ok(chk(rec(5000,{},k),ledger,k).races.every(x=>x.proven===0));}                  // 中身が台帳と違う
 {const k=mk(hs.map(x=>({...x,h:{...x.h,run_id:'trial-202612271-1'}})));assert.ok(chk(rec(5000,{},k),ledger,k).races.every(x=>x.proven===0));}             // 別の回
 const bad=structuredClone(ledger);bad[5].body.odds_count=99;assert.equal(chk(rec(5000),bad).ok,false);
});
test('送る係が例外を出しても、取得は全部続く',async()=>{const d='2026-12-27',w=world([d],{all_races_from:d+'-2'}),b=await w.run(d,2,{live:()=>{throw Error('x');}});assert.equal(b.count.complete,14);});
test('送る係は、回の鍵を持っている間に始まり、終わりを確かめてから鍵を放す',async()=>{const d='2026-12-27',w=world([d],{all_races_from:d+'-2'}),seen=[];const f=()=>{};f.close=async c=>{await new Promise(r=>setTimeout(r,200));try{acquireLock(join(c.control,'surface-slot-lock.sqlite'))();seen.push('free');}catch{seen.push('locked');}return {ended:true,left:0,unknown:0,logFailed:0};};const b=await w.run(d,2,{live:f});assert.equal(b.count.complete,14);assert.deepEqual(seen,['locked']);});
