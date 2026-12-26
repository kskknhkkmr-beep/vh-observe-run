// Kuro (2026-12-25): 1枠の台帳から「予定した取得のうち何件取れたか」だけを数える。通信なし。
// レース名・馬名・オッズの値・元の文は、知らせに入れない。
import {readFileSync,existsSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {canon,sha256} from './engine/adapter/src/canon.mjs';
const CONFIG=JSON.parse(readFileSync(new URL('./engine/adapter/config.json',import.meta.url),'utf8'));
export const OFFSETS=Object.freeze([...CONFIG.poll_offsets_sec]);
const EARLY_MS=1000,SPAN_MS=15000; // タイマーのわずかなずれは許す。次の枠（15秒後）とは重ねない
const COUNT_KEYS=['races','planned','got','empty','failed','missing'];
export const WIRE_KEYS=['v','project','series','kind','date','segment','status','reason',...COUNT_KEYS];
export const REASONS=['none','not_started','no_record','broken','roster_failed','conflict','missing_slots','unfinished'];
const isObj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const need=v=>{if(!v)throw Error('conflict');};
export const realDate=d=>{if(typeof d!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d))return false;const t=new Date(d+'T00:00:00Z');return Number.isFinite(+t)&&t.toISOString().slice(0,10)===d;};
// 時差つきの正しい日時だけを通す（2026-02-31 のような存在しない日時を、別の日に読み替えない）
const ISO=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,3})?(Z|([+-])(\d{2}):(\d{2}))$/;
export function time(s){
 const m=typeof s==='string'?ISO.exec(s):null;need(m);
 const h=Number(m[5]??0),mi=Number(m[6]??0);need(h<=14&&mi<=59);
 const t=Date.parse(s);need(Number.isFinite(t));
 need(new Date(t+(m[4]==='-'?-1:1)*(h*60+mi)*60000).toISOString().slice(0,19)===m[1]);
 return t;
}
const jstDay=t=>new Date(t+9*3600000).toISOString().slice(0,10);
const MAX_HORSE=18;
const validOdds=s=>/^\d{1,5}(\.\d{1,2})?$/.test(s)&&Number(s)>=1;
export const runIdOf=(date,segment)=>'trial-'+date.replaceAll('-','')+segment+'-1';
const nulls=()=>Object.fromEntries(COUNT_KEYS.map(k=>[k,null]));
const incomplete=(reason,c=nulls())=>({status:'incomplete',reason,...c});

function chainOk(rows){
 let prev='0'.repeat(64);
 return rows.every((r,i)=>{const good=r.seq===i&&r.prev_hash===prev&&r.hash===sha256(canon({seq:r.seq,prev_hash:r.prev_hash,type:r.type,recorded_at:r.recorded_at,run_id:r.run_id,body:r.body}));prev=r.hash;return good;});
}
function rosterOf(b,date,segment){
 need(isObj(b)&&b.date===date&&b.segment===segment&&Array.isArray(b.races)&&b.races.length<=99);
 need(b.races.every(r=>isObj(r)&&typeof r.race_id==='string'&&r.race_id&&jstDay(time(r.post_time))===date));
 need(new Set(b.races.map(r=>r.race_id)).size===b.races.length);
 return b.races;
}
// 発走時刻が変わったら、最後の版の4枠だけを有効とする。前の版の枠は取消として数えない。
function tally(rows,races,offsets,date,detail){
 const onDay=s=>{const t=time(s);need(jstDay(t)===date);return t;}; // 発走・観測・取得は、すべて対象日（日本時間）のこと
 const st=new Map(races.map(r=>[r.race_id,{race:r,versions:[],slots:new Map()}]));
 const seen=[];
 for(const r of rows){
  const b=r.body;
  if(r.type==='access_denied'||r.type==='resumed')continue;
  need(isObj(b)&&st.has(b.race_id));const s=st.get(b.race_id);
  if(r.type==='schedule_version'){
   need(b.version===s.versions.length+1&&(b.version>1||onDay(b.post_time)===time(s.race.post_time)));
   const observed=onDay(b.observed_at);need(!s.versions.length||observed>=s.versions.at(-1).observed);
   s.versions.push({post:onDay(b.post_time),observed});
  }else if(r.type==='odds_snapshot'||r.type==='fetch_failed'){
   const start=onDay(b.fetch_started_at),ver=s.versions[b.schedule_version-1];
   need(Number.isInteger(b.schedule_version)&&ver&&start>=ver.observed-EARLY_MS);
   const off=offsets.filter(o=>start>=ver.post-o*1000-EARLY_MS&&start<ver.post-o*1000-EARLY_MS+SPAN_MS);need(off.length===1);
   let kind='failed';
   if(r.type==='odds_snapshot'){
    need(time(b.post_time)===ver.post&&typeof b.parse_ok==='boolean'&&Array.isArray(b.horses)&&b.horses.every(h=>isObj(h)&&Number.isInteger(h.horse_number)&&h.horse_number>=1&&h.horse_number<=MAX_HORSE&&typeof h.odds_text==='string')&&new Set(b.horses.map(h=>h.horse_number)).size===b.horses.length);
    kind=b.parse_ok&&b.horses.some(h=>validOdds(h.odds_text))?'got':'empty';
   }
   seen.push({s,version:b.schedule_version,start,off:off[0],kind,id:canon({type:r.type,body:b})});
  }else need(false);
 }
 const c={races:races.length,planned:races.length*offsets.length,got:0,empty:0,failed:0,missing:0};
 for(const x of seen){
  const last=x.s.versions.length;
  if(x.version<last){need(x.start<=x.s.versions[x.version].observed+EARLY_MS);continue;} // 変更前の版。変更後に旧版で取っていたら矛盾
  const old=x.s.slots.get(x.off);
  if(old){need(old.id===x.id);continue;}              // まったく同じ記録は1回。違えば矛盾
  x.s.slots.set(x.off,x);c[x.kind]++;
 }
 for(const s of st.values())need(s.versions.length>0);
 c.missing=c.planned-c.got-c.empty-c.failed;
 if(detail)for(const s of st.values()){const k=[...s.slots.values()].map(x=>x.kind);detail.push({race_id:s.race.race_id,post:s.versions.at(-1).post,got:k.filter(x=>x==='got').length,empty:k.filter(x=>x==='empty').length,failed:k.filter(x=>x==='failed').length});}
 return c;
}
export function analyze({ledger,head,date,segment,offsets=OFFSETS,detail=null}){
 if(!realDate(date)||![1,2].includes(segment))throw Error('bad_slot');
 const run=runIdOf(date,segment);
 let broken=false;const all=[];
 for(const l of String(ledger).split('\n').filter(Boolean)){try{const r=JSON.parse(l);if(!isObj(r))throw 0;all.push(r);}catch{broken=true;}}
 const rows=all.filter(r=>r.run_id===run),denied=rows.some(r=>r.type==='access_denied');
 broken||=!String(ledger).endsWith('\n')||!chainOk(all);
 const deny=(c=nulls())=>({status:'denied',reason:'none',...c});
 if(broken)return denied?deny():incomplete('broken');
 if(!rows.length)return incomplete('no_record');
 if(rows[0].type==='roster_failed'&&rows.length===1)return incomplete('roster_failed');
 let c;
 try{
  need(all.slice(-rows.length).every(r=>r.run_id===run)&&(!denied||rows.filter(r=>r.type==='access_denied').length===1&&rows.at(-1).type==='access_denied'));
  if(denied&&rows.length===1)return deny();
  need(rows[0].type==='roster_snapshot');
  const races=rosterOf(rows[0].body,date,segment);
  c=tally(rows.slice(1),races,offsets,date,detail);
 }catch{return denied?deny():incomplete('conflict');}
 if(denied)return deny(c);
 // head.json は取得の最後に書かれる。台帳の末尾と合わなければ、最後まで動いた証拠がない
 let done=false;try{const h=JSON.parse(head),t=all.at(-1);done=h.run_id===run&&h.seq===t.seq&&h.hash===t.hash;}catch{}
 if(!done)return incomplete('unfinished',c);
 return {...decide(c),...c};
}
function decide(c){
 if(c.missing>0)return {status:'incomplete',reason:'missing_slots'};
 const status=c.races===0?'no_race':c.got===0?'none_got':c.got<c.planned?'partial':'ok';
 return {status,reason:'none'};
}
export const runDir=(root,date,segment)=>join(root,'engine','runs','trial',date,'seg'+segment,runIdOf(date,segment));
// 同じ枠の記録が複数の場所にあれば、全部を照合する。1つだけ選んで「正常」と言わない。
export function analyzeRoots({roots,date,segment}){
 const dirs=[...new Set(roots.map(r=>{try{return realpathSync(r);}catch{return null;}}).filter(Boolean))].map(r=>runDir(r,date,segment)).filter(existsSync);
 if(!dirs.length)return incomplete('not_started');
 const copies=new Map(),text=p=>{try{return existsSync(p)?readFileSync(p,'utf8'):null;}catch{return '';}};
 for(const d of dirs){
  const ledger=text(join(d,'ledger.jsonl')),head=text(join(d,'head.json'));
  if(ledger===null&&head===null)continue;                                  // 空の場所は記録ではない
  copies.set(JSON.stringify([ledger,head]),{ledger:ledger??'',head:head??''});   // まったく同じ写しは1つにまとめる
 }
 if(!copies.size)return incomplete('no_record');
 const all=[...copies.values()].map(c=>analyze({...c,date,segment}));
 if(all.length===1)return all[0];
 return all.some(r=>r.status==='denied')?{status:'denied',reason:'none',...nulls()}:incomplete('conflict');
}
// 送る側・受け取る側の両方で使う検査。数と状態のつじつまが合わないものは通さない。
export function checkWire(w){
 const bad=()=>{throw Error('bad_counts');},ok=v=>{if(!v)bad();};
 ok(isObj(w)&&Object.keys(w).join()===WIRE_KEYS.join()&&w.v===1&&w.project==='value-horse'&&w.series==='trial'&&w.kind==='counts');
 ok(realDate(w.date)&&[1,2].includes(w.segment)&&REASONS.includes(w.reason));
 const n=COUNT_KEYS.map(k=>w[k]),none=n.every(x=>x===null);
 ok(none||n.every(x=>Number.isSafeInteger(x)&&x>=0&&x<=999));
 if(!none)ok(w.planned===w.races*OFFSETS.length&&w.got+w.empty+w.failed+w.missing===w.planned);
 if(w.status==='denied')ok(w.reason==='none');
 else if(w.status==='incomplete'){
  ok(w.reason!=='none'&&none===!['missing_slots','unfinished'].includes(w.reason)&&(w.reason!=='missing_slots'||w.missing>0));
 }else{ok(!none);const d=decide(w);ok(d.status===w.status&&d.reason===w.reason);}
 return w;
}
export function countsWire({date,segment,result}){
 const w={v:1,project:'value-horse',series:'trial',kind:'counts',date,segment,...result};
 return JSON.stringify(checkWire(Object.fromEntries(WIRE_KEYS.map(k=>[k,w[k]]))))+'\n';
}
export function parseWire(wire){const w=JSON.parse(wire);if(JSON.stringify(w)+'\n'!==wire)throw Error('bad_counts');return checkWire(w);}
