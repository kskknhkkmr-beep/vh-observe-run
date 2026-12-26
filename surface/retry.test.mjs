// Kuro (2026-12-26): わざと壊す試験。5分おきの起動を1回分まわし、強制終了・通信断・出遅れ・送信失敗・拒否を起こす（通信なし）
import test from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,readdirSync,cpSync,appendFileSync,symlinkSync} from 'node:fs';import {join,dirname} from 'node:path';import {tmpdir} from 'node:os';import {fileURLToPath} from 'node:url';
import {liveDeps} from './live-bridge.mjs';import {initControl} from './auto-resume.mjs';import {countDay} from './full-day-count.mjs';import {candidates,rosterParsers} from './full-roster.mjs';
const E={...process.env,GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@t',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@t'},CHILD=fileURLToPath(new URL('./retry-child.mjs',import.meta.url));
const g=(cwd,a)=>{const r=spawnSync('git',a,{cwd,encoding:'utf8',env:E,maxBuffer:1<<27});if(r.status!==0)throw Error(a.join(' ')+r.stderr);return r.stdout;};
const DEC={'06':'2026060508','09':'2026090508'},JAN={'06':'2027060101','08':'2027080101'};
export function slot({day='2026-12-27',segment=2,meets=DEC,from='11:50:00',keep=null,store=null,...o}={}){
 let remotes={},bases={};const dir=mkdtempSync(join(tmpdir(),'try-')),rem=join(dir,'rem'),control=keep?.control??join(dir,'control');
 if(keep){remotes=keep.remotes;bases=keep.bases;}else{mkdirSync(rem);mkdirSync(control);
 for(const [s,b,f] of [['private','main','README.md'],['public','vh-trial-head','heads-trial.jsonl']]){const w=join(rem,s),bare=join(rem,s+'.git');g(rem,['init','-q','-b',b,w]);writeFileSync(join(w,f),s==='public'?'':'x');g(w,['add','.']);g(w,['commit','-qm','i']);g(rem,['clone','-q','--bare',w,bare]);remotes[s]={url:bare,branch:b};bases[s]=g(bare,['rev-parse','refs/heads/'+b]).trim();}
 const root=mkdtempSync(join(tmpdir(),'vh-connection-fixture-surface-'));for(const s of ['private','public']){const d=join(root,s+'.git');g(root,['clone','-q','--bare','--single-branch','--branch',remotes[s].branch,remotes[s].url,d]);if(s==='public'){g(d,['update-ref','refs/heads/main','refs/heads/vh-trial-head']);g(d,['symbolic-ref','HEAD','refs/heads/main']);}}
 initControl(control,root);}
 const at=x=>Date.parse(day+'T'+x+'+09:00'),W={day,segment,meets,dir,log:join(dir,'log'),clock:join(dir,'clock'),...o,config:{control,expectedCommit:'a'.repeat(40),raceDays:['2026-12-27','2027-01-04'],remotes,initialBases:bases,all_races_from:'2026-12-27-1',...(store?{store_dir:store}:{})}};writeFileSync(W.log,'');
 const last=o.until?at(o.until):segment===1?at('11:45:00'):at('16:30:00');let busy=0,starts=0;
 for(let t=at(from);t<=last;t+=300000){if(t<busy)continue;starts++;W.now=t;writeFileSync(W.clock,String(t));writeFileSync(join(dir,'w.json'),JSON.stringify(W));   // 動いている間の起動は無視される
  const r=spawnSync(process.execPath,['--no-warnings',CHILD,join(dir,'w.json')],{encoding:'utf8'});if(r.status!==0&&r.signal!=='SIGKILL')throw Error(r.stderr);busy=Number(readFileSync(W.clock,'utf8'));}
 const run=`trial-${day.replaceAll('-','')}${segment}-1`,f=x=>spawnSync('git',['-C',remotes.private.url,'show',`main:fixtures/trial/${day}/seg${segment}/${run}/${x}`],{encoding:'utf8',maxBuffer:1<<27}).stdout,ledger=f('ledger.jsonl');
 const log=readFileSync(W.log,'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l)),pub=g(remotes.public.url,['show','vh-trial-head:heads-trial.jsonl']).split('\n').filter(Boolean).map(l=>JSON.parse(l).run_id);
 return {remotes,bases,count:ledger?countDay({ledger,head:f('head.json'),date:day,segment}):null,log,starts,pub,run,events:log.filter(x=>x.event).map(x=>x.event+'/'+x.reason),ends:log.filter(x=>'end' in x).map(x=>x.end),fetches:log.filter(x=>x.fetch),control,halted:existsSync(join(control,'halted.json'))||existsSync(join(control,'mirror-halted.json'))};
}
const full=(x,n)=>{assert.deepEqual([x.count?.listed,x.count?.complete,x.count?.status,x.halted],[n,n,'ok',false],JSON.stringify([x.count,x.ends]));assert.deepEqual(x.pub,[x.run]);};
test('何も起きない日：1回目で終わり、後の起動は通信せずにすぐ終わる',()=>{const x=slot();full(x,14);assert.ok(x.ends.slice(1).every(e=>e==='already_finished'));assert.equal(new Set(x.fetches.filter(f=>f.fetch==='odds').map(f=>f.t+f.id)).size,56);assert.deepEqual([...new Set(x.events)],['started/none']);});
test('途中で2回強制終了：落ちる前に取った分は残り、起き直した後の分も全部取れる',()=>{const x=slot({kills:['13:20:00','14:20:00']});full(x,14);assert.ok(x.events.includes('resumed/interrupted'));assert.ok(!x.events.some(e=>e.startsWith('stopped')));});
test('オッズを取っている最中に強制終了：落ちた枠だけが欠け、二重には取らない',()=>{const x=slot({kills:['13:19:20']});assert.equal(x.count.listed,14);assert.ok(x.count.complete>=13&&x.count.missing.every(m=>m.got<4&&m.reason==='interrupted'),JSON.stringify(x.count));const k=x.fetches.filter(f=>f.fetch==='odds').map(f=>f.id+f.t);assert.equal(new Set(k).size,k.length);});
test('始まりの時に30分つながらない：つながった後から、残りを取る',()=>{const x=slot({down:[['11:50:00','12:12:00']]});assert.equal(x.count.listed,14);assert.ok(x.count.complete>=13,JSON.stringify(x.count));assert.ok(x.events.includes('stopped/transient'));});
test('2時間つながらなくても諦めない：つながった後の分は全部取る',()=>{const x=slot({down:[['11:50:00','13:52:00']]});assert.equal(x.count.listed,14);assert.ok(x.count.missing.every(m=>m.reason==='started_late'),JSON.stringify(x.count));assert.equal(x.count.complete,7);});
test('取得元がずっと調子が悪い時は、取りに行くのを12回で止める',()=>{const x=slot({down:[],badSite:true});assert.equal(x.ends.filter(e=>e==='too_many_tries').length>0,true,String(x.ends));assert.ok(x.events.includes('stopped/transient'));});
test('始まりの一瞬だけつながらない：5分後にやり直して全部取れる',()=>full(slot({down:[['11:50:00','11:50:10']]}),14));
test('途中で10分つながらない：その間の分だけ欠けて、理由が出る',()=>{const x=slot({down:[['14:00:00','14:10:00']]});assert.equal(x.count.listed,14);assert.ok(x.count.missing.length>=1&&x.count.missing.length<=2&&x.count.missing.every(m=>m.reason==='fetch_failed'),JSON.stringify(x.count));});
test('PCの準備が13:00まで遅れた：そこから残りを全部取り、取れなかった分は理由が出る',()=>{const x=slot({from:'13:00:50'});assert.equal(x.count.listed,14);assert.ok(x.count.missing.length>0&&x.count.missing.every(m=>m.reason==='started_late'),JSON.stringify(x.count));assert.ok(x.count.complete>=10);});
test('一覧の読み取りが最初だけ失敗：読み直して、対象から消さない',()=>full(slot({blip:'11:51:10'}),14));
test('始まりから3分、一部のページが読めなくても、読めるようになったら対象に入れて全部取る（朝も昼も）',()=>{
 full(slot({from:'11:50:00',blip:'11:53:00'}),14);full(slot({day:'2027-01-04',segment:1,meets:JAN,from:'09:20:00',blip:'09:23:00'}),9);
});
test('1ページだけずっと読めない：黙って消さず、欠けとして出す',()=>{const x=slot({badPage:'202606050809'});assert.deepEqual([x.count.listed,x.count.complete],[14,13]);assert.deepEqual(x.count.missing,[{race_id:'202606050809',got:0,reason:'roster_unread'}]);assert.deepEqual([x.count.status,x.count.reason],['incomplete','roster_unread']);});
test('最後の送信の時だけつながらない：後の起動が、送るだけをやり直す',()=>{const x=slot({downGit:[['16:19:00','16:21:30']]});full(x,14);assert.ok(x.ends.includes('mirror_failed')&&x.ends.includes('complete'),String(x.ends));});
for(const side of ['private','public'])test(`最後の送信（${side}）の瞬間に強制終了：後の起動が送り直す`,()=>full(slot({dieAt:side}),14));
test('断られたら、その回はもう一度も通信しない。すぐ知らせる',()=>{const x=slot({deny:'14:00:00'});assert.equal(x.fetches.filter(f=>f.t>='14:00:00').length,1);assert.ok(x.events.includes('stopped/refused'));assert.ok(x.ends.slice(1).every(e=>['already_finished','held_same_day'].includes(e)),String(x.ends));});
test('1/4（月曜・初日）の朝と昼：全レース見つかり、取れる',()=>{const a=slot({day:'2027-01-04',segment:1,meets:JAN,from:'09:20:00'}),b=slot({day:'2027-01-04',meets:JAN});full(a,9);full(b,15);});
test('開催の探し方：予定表が違っていても探し当てる。見つからなければ「0レースで正常」にしない',async()=>{
 for(const [date,p] of [['2027-01-04','2027060101'],['2027-01-11','2027060105'],['2026-12-27','2026060508'],['2027-02-06','2027060103']])assert.ok(candidates(date,'06').includes(p),p);
 const mk=meets=>async(k,q)=>{if(k==='list')return '<a href="/race/sum/06/20270104/">';return q.race_id.startsWith('2027060101')?'<div>1月4日 10:00発走</div><tr class="HorseList"><td class="Waku1">1</td><td id="db_1">':'<div>11月4日 10:00発走</div>';};
 const r=await rosterParsers({sleep:async()=>{},meetings:{'2027-01-04':['2027069901']}}).roster(mk(),'2027-01-04');assert.equal(r.races.length,12);
 await assert.rejects(rosterParsers({sleep:async()=>{},meetings:{}}).roster(async k=>k==='list'?'':'','2027-01-04'),{code:'FETCH_FAILED'});
 let n=0;await assert.rejects(rosterParsers({sleep:async()=>{}}).roster(async()=>{n++;throw Object.assign(Error('x'),{code:'ACCESS_DENIED'});},'2027-01-04'),{code:'ACCESS_DENIED'});assert.equal(n,1);
});
test('一番最後の起動で送信に失敗しても、受付時刻を過ぎた次の起動が送信だけをやり直す。その間の失敗は黙らない',()=>{
 const x=slot({downGit:[['16:19:00','16:29:00']],until:'16:30:00'});full(x,14);assert.equal(x.ends.at(-1),'complete');assert.ok(x.events.includes('stopped/transient'),String(x.events));
 assert.equal(x.fetches.filter(f=>f.t>='16:20:00').length,0);
});
for(const st of [403,429,401])test(`断られた（${st}）直後、記録する前に強制終了しても忘れない。二度と取りに行かず、知らせる`,()=>{
 const x=slot({deny:'14:00:00',denyStatus:st,dieOnDeny:true});assert.equal(x.fetches.filter(f=>f.t>='14:00:00').length,1,JSON.stringify(x.ends));assert.ok(x.events.includes(st===401?'halted/unauthorized':'stopped/refused'),String(x.events));
 const s=JSON.parse(readFileSync(join(x.control,'resume.json'),'utf8'));assert.deepEqual([s.lastDayOutcome,s.consecutiveDenied],['denied',1]);assert.equal(x.halted,st===401);
});
test('普通に断られた時も、続けて断られた日数は1日として数える',()=>{const x=slot({deny:'14:00:00'}),s=JSON.parse(readFileSync(join(x.control,'resume.json'),'utf8'));assert.deepEqual([s.lastDayOutcome,s.consecutiveDenied],['denied',1]);assert.equal(x.halted,false);});
test('通信の数：普段は200回以内。どれだけやり直しても、1つの回で600回を越えない',()=>{
 const a=slot();assert.ok(a.fetches.length<=200,String(a.fetches.length));
 const b=slot({badPage:'202609050811',kills:Array.from({length:40},(_,i)=>{const m=12*60+i*6;return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')+':30';})});assert.ok(b.fetches.length<=600,String(b.fetches.length));
});
const MORNING={segment:1,from:'09:20:00',until:'09:20:00',deny:'10:00:00',dieOnDeny:true};   // 朝に断られた瞬間に落ち、その後の朝の起動はない
for(const st of [403,429,401])test(`朝に断られて（${st}）落ちたまま昼になっても、昼は1回も通信しない。拒否は知らせる`,()=>{
 const a=slot({...MORNING,denyStatus:st});assert.equal(a.events.filter(e=>/refused|unauthorized/.test(e)).length,0);
 const b=slot({keep:a});assert.equal(b.fetches.length,0,JSON.stringify(b.ends));assert.ok(b.events.includes(st===401?'halted/unauthorized':'stopped/refused'),String(b.events));assert.equal(b.halted,st===401);
 const c=slot({keep:a,day:'2027-01-04',segment:1,meets:JAN,from:'09:20:00'});
 if(st===401)assert.equal(c.fetches.length,0);else full2(c,9);
});
test('昼に断られて落ちたまま次の開催日になった時：前の拒否を数えてから再開し、もう一度断られたら完全停止',()=>{
 const a=slot({deny:'14:00:00',dieOnDeny:true,until:'11:50:00'}),b=slot({keep:a,day:'2027-01-04',segment:1,meets:JAN,from:'09:20:00',deny:'10:00:00'});
 assert.ok(b.events.includes('stopped/refused')&&b.events.includes('halted/refused'),String(b.events));assert.equal(b.halted,true);assert.equal(b.fetches.filter(f=>f.t>='10:00:00').length,1);
});
const full2=(x,n)=>{assert.deepEqual([x.count?.listed,x.count?.complete,x.count?.status,x.halted],[n,n,'ok',false],JSON.stringify([x.count,x.ends]));assert.ok(x.pub.includes(x.run));};
test('通信を出す直前の書き込みが遅れて発走5分前になったら、通信は出ない',async()=>{
 for(const [cost,sent] of [[0,1],[1,0],[2,0],[5000,0]]){let n=99999,k=0;const d=liveDeps({fetch:async()=>{k++;return {status:200,ok:true,headers:{get:()=>''},arrayBuffer:async()=>new Uint8Array()};},clock:{now:()=>n,sleepUntil:async t=>{n=Math.max(n,t);}},full:true,onSend:()=>{n+=cost;}});
  d.sendLimit.until=100000;await d.transport.getWinOddsRaw('202606050801').catch(()=>{});assert.equal(k,sent,String(cost));}
});
const cur=x=>JSON.parse(readFileSync(join(x.control,'current.json'),'utf8')).root;
test('記録の置き場所：一時フォルダから決まった場所へ移り、元が掃除で消えても、次の開催日も続きから動く',()=>{
 const store=join(mkdtempSync(join(tmpdir(),'store-')),'vh-store'),old=slot({segment:1,from:'09:20:00'}),before=cur(old);assert.equal(dirname(before),tmpdir());
 const a=slot({keep:old,store});full2(a,14);assert.equal(dirname(cur(a)),store);assert.ok(existsSync(before));
 rmSync(before,{recursive:true,force:true});
 const b=slot({keep:old,store,day:'2027-01-04',segment:1,meets:JAN,from:'09:20:00'});full2(b,9);assert.equal(dirname(cur(b)),store);
});
test('置き場所を移した後に強制終了しても、続きから取れて、作り直した記録も同じ場所に置かれる',()=>{
 const store=join(mkdtempSync(join(tmpdir(),'store-')),'s'),x=slot({store,kills:['13:20:00','14:20:00']});full(x,14);assert.equal(dirname(cur(x)),store);
 for(const p of readFileSync(join(x.control,'roots.log'),'utf8').split('\n').filter(Boolean))assert.equal(dirname(p),store);
});
test('置き場所を作れない時は、今までの場所のまま全部取る',()=>{const f=join(mkdtempSync(join(tmpdir(),'store-')),'file');writeFileSync(f,'x');const x=slot({store:join(f,'no')});full(x,14);assert.equal(dirname(cur(x)),tmpdir());});
// 写し終えた直後（切り替え前）に落ちた形を作る。log＝roots.log まで書いた後
const halfway=({log=false,change=false,lost=false}={})=>{
 const store=join(mkdtempSync(join(tmpdir(),'store-')),'s'),old=slot({segment:1,from:'09:20:00'}),was=cur(old),to=join(store,was.split('/').at(-1));mkdirSync(store);cpSync(was,to,{recursive:true});
 if(log)appendFileSync(join(old.control,'roots.log'),to+'\n');if(change)writeFileSync(join(to,'state','extra.json'),'{}');if(lost)rmSync(was,{recursive:true,force:true});
 return {store,to,x:slot({keep:old,store})};
};
for(const log of [false,true])test(`写した直後（roots.log ${log?'後':'前'}）に落ちていても、同じ中身ならその写しに切り替える`,()=>{const h=halfway({log});full2(h.x,14);assert.equal(cur(h.x),h.to);assert.equal(readdirSync(h.store).filter(n=>n.includes('copy')).length,0);});
test('前の写しと中身が違う時は、触らずに別の名前で写し直す',()=>{const h=halfway({change:true});full2(h.x,14);assert.equal(cur(h.x),h.to+'-copy2');assert.ok(existsSync(join(h.to,'state','extra.json')));});
test('元が消えて写しだけが残っていた時は、推測で使わない。通信0回で止まり、知らせる。写しには触らない',()=>{const h=halfway({lost:true});assert.equal(h.x.fetches.length,0,JSON.stringify(h.x.ends));assert.ok(h.x.events.some(e=>/^(stopped|halted)/.test(e)),String(h.x.events));assert.notEqual(cur(h.x),h.to);assert.ok(existsSync(join(h.to,'private.git')));});
test('置き場所がリンクだったり、管理用のフォルダと重なる時は、写さずに今までの場所で全部取る',()=>{
 const base=mkdtempSync(join(tmpdir(),'store-')),real=join(base,'real');mkdirSync(real);symlinkSync(real,join(base,'link'));
 const a=slot({store:join(base,'link')});full(a,14);assert.equal(readdirSync(real).length,0);
 const old=slot({segment:1,from:'09:20:00'}),b=slot({keep:old,store:join(old.control,'store')});full2(b,14);assert.equal(dirname(cur(b)),tmpdir());
});
test('写しの途中の残りが3つあれば、もう増やさず、今までの場所で全部取る',()=>{const store=join(mkdtempSync(join(tmpdir(),'store-')),'s');for(const n of [1,2,3])mkdirSync(join(store,'copying-'+n),{recursive:true});const x=slot({store});full(x,14);assert.equal(readdirSync(store).length,3);});
