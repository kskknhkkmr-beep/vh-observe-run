// Kuro (2026-12-26): 全レースの回だけで使う、その日の対象レースの一覧作り。封印した sources.mjs の読み方（parse*）はそのまま使う。
// 元の作り方との違い：
//  1. 開催を「土曜は奇数日目、ほかは偶数日目」と決めつけない（1/4 月曜の初日などで0レースになっていた）。
//     meetings.json に開催があればそれを使い、日付が合わなければ探す。
//  2. 1ページ読めなかったレースを黙って消さない。少し置いて読み直し、それでもだめなら unread に残す。
//  3. 開催日なのに1レースも見つからない時は「0レースで正常」にせず、失敗にする（後でやり直せる）。
// 断られた時（ACCESS_DENIED）は、すぐ上へ投げて止まる。読み直さない。
import {readFileSync} from 'node:fs';
import {parseRaceList,parseShutuba,readPostTime} from './engine/adapter/src/sources.mjs';
const MEETINGS=JSON.parse(readFileSync(new URL('./meetings.json',import.meta.url),'utf8'));
const denied=e=>e?.code==='ACCESS_DENIED',fail=()=>Object.assign(Error('ROSTER_INCOMPLETE'),{code:'FETCH_FAILED'});
const WAITS=[0,5000,20000];
// 一部のレースだけ読めない時は、合わせて約3分半ねばる（朝も昼も、最初のレースの準備までに終わる長さ）
const PAGE_WAITS=[0,5000,20000,60000,120000];
export function candidates(date,venue){
 const [y,m,d]=date.split('-').map(Number),odd=new Date(Date.UTC(y,m-1,d)).getUTCDay()===6?1:0;
 const days=Array.from({length:12},(_,i)=>i+1).sort((a,b)=>(a%2===odd?0:1)-(b%2===odd?0:1)||a-b),out=[];
 for(const set of [days.slice(0,6),days.slice(6)])for(let meet=1;meet<=6;meet++)for(const x of set)out.push(`${y}${venue}${String(meet).padStart(2,'0')}${String(x).padStart(2,'0')}`);
 return out;
}
export function rosterParsers({sleep,mode={skipRoster:false},meetings=MEETINGS}){
 const roster=async(get,date)=>{
  if(mode.skipRoster)return {races:[],unread:[]};      // 続きから取る時。一覧は残っている記録を使う
  const [,m,d]=date.split('-').map(Number),onDay=html=>new RegExp('(^|[^0-9])'+m+'月'+d+'日').test(String(html));
  const page=async(race_id,tries=1)=>{let html=null;for(let i=0;i<tries&&html===null;i++){if(i)await sleep(WAITS[i]);try{html=await get('shutuba',{race_id});}catch(e){if(denied(e))throw e;}}return html;};
  const isMeeting=async(p,tries)=>onDay(await page(p+'11',tries)??'');
  let prefixes=[];
  const hint=(meetings[date]??[]).filter(p=>/^\d{10}$/.test(p)&&p.startsWith(date.slice(0,4)));
  for(const p of hint)if(await isMeeting(p,3))prefixes.push(p);
  let ids=[];
  if(!hint.length||prefixes.length!==hint.length){
   prefixes=[];
   let list=null;for(let i=0;i<3&&list===null;i++){if(i)await sleep(WAITS[i]);try{list=await get('list',{date});}catch(e){if(denied(e))throw e;}}
   if(list===null)throw fail();
   const found=parseRaceList(list);ids=found.ids;
   if(!ids.length)for(const v of found.venues){let hit=null;for(const p of candidates(date,v))if(await isMeeting(p)){hit=p;break;}if(!hit)throw fail();prefixes.push(hit);}
  }
  for(const p of prefixes)for(let r=1;r<=12;r++)ids.push(p+String(r).padStart(2,'0'));
  const races=[];let left=ids;
  for(const wait of PAGE_WAITS){                              // 読めなかった分だけ、少し置いて読み直す
   if(!left.length)break;if(wait)await sleep(wait);const again=[];
   for(const id of left){const html=await page(id),r=html===null?null:parseShutuba(html,id,date);
    if(r&&r.post_time&&!r.entries_pending)races.push({race_id:r.race_id,post_time:r.post_time,horses:r.horses});else again.push(id);}
   left=again;
  }
  if(!races.length)throw fail();
  return {races,unread:left};
 };
 return {roster,postTime:readPostTime};
}
