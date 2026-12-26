const t=s=>s.trim().split(/\s+/);
export const DAYS={
'2027-01-04':{'06':t('9:50 10:20 10:50 11:20 11:50 12:40 13:10 13:40 14:15 14:50 15:40 16:25'),'08':t('10:05 10:35 11:05 11:35 12:05 12:25 12:55 13:25 14:00 14:35 15:15 16:05')},
'2026-12-19':{'06':t('10:05 10:35 11:05 11:35 12:25 12:55 13:25 13:55 14:30 15:05 15:45 16:20'),'09':t('9:55 10:25 10:55 11:25 12:15 12:45 13:15 13:45 14:20 14:55 15:30 16:10'),'07':t('9:45 10:15 10:45 11:15 12:05 12:35 13:05 13:35 14:10 14:45 15:20 16:00')},
'2026-12-26':{'06':t('10:00 10:30 11:00 11:30 12:20 12:50 13:20 13:50 14:20 15:00 15:45 16:25'),'09':t('9:45 10:15 10:45 11:15 12:05 12:35 13:05 13:35 14:05 14:45 15:20 16:05')},
'2026-12-27':{'06':t('9:50 10:20 10:50 11:20 11:50 12:40 13:10 13:40 14:15 14:50 15:40 16:25'),'09':t('9:35 10:05 10:35 11:05 11:35 12:25 12:55 13:25 14:00 14:35 15:15 16:05')}};
export function races(day,extra={}){const m=new Map();for(const [v,a] of Object.entries(DAYS[day]))a.forEach((p,i)=>m.set('2026'+v+'0501'+String(i+1).padStart(2,'0'),p.padStart(5,'0')));for(const [k,p] of Object.entries(extra))m.set(k,p);return m;}
export function site(m,{latency=800,tick=()=>{},change=()=>null}={}){
 const R=(b)=>({status:200,ok:true,headers:{get:()=>'text/html; charset=utf-8'},arrayBuffer:async()=>new TextEncoder().encode(b).buffer});
 return async u=>{tick(latency);if(u.includes('/race/list/'))return R([...m.keys()].map(k=>`<a href="/race/${k}/">R</a>`).join('\n'));
  const id=/race_id=(\d{12})/.exec(u)[1],p=change(id)??m.get(id);
  if(u.includes('shutuba'))return R(`<div>${p}発走</div><table><tr class="HorseList"><td class="Waku1">1</td><td><a id="db_1" href="#">x</a></td></tr></table>`);
  return R('{"data":{"odds":{"1":{"01":["2.9"]}}}}');};
}
// 本物に近い架空サイト：当日の一覧には番号が無く、会場だけが載る。日付が合うページだけが読める
export function realSite(day,meets,{latency=800,tick=()=>{},fault=()=>null}={}){
 const [,m,d]=day.split('-').map(Number),R=(b,status=200)=>({status,ok:status===200,headers:{get:()=>'text/html; charset=utf-8'},arrayBuffer:async()=>new TextEncoder().encode(b).buffer}),post=new Map();
 for(const [v,a] of Object.entries(DAYS[day]))a.forEach((p,i)=>post.set(meets[v]+String(i+1).padStart(2,'0'),p.padStart(5,'0')));
 return {post,fetch:async u=>{tick(latency);const id=/race_id=(\d{12})/.exec(u)?.[1],kind=u.includes('/race/list/')?'list':u.includes('shutuba')?'page':'odds',f=fault({id,kind});
  if(f==='net')throw Error('net');if(f)return R('',f);
  if(kind==='list')return R(Object.keys(meets).map(v=>`<a href="/race/sum/${v}/${day.replaceAll('-','')}/">x</a>`).join(''));
  if(!post.has(id))return kind==='page'?R('<html>ページがありません</html>'):R('{}');
  if(kind==='page')return R(`<div>${m}月${d}日 ${post.get(id)}発走</div><table><tr class="HorseList"><td class="Waku1">1</td><td><a id="db_1" href="#">x</a></td></tr></table>`);
  return R('{"data":{"odds":{"1":{"01":["2.9"]}}}}');}};
}
