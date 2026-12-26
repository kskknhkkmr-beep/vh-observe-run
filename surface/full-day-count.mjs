// Kuro (2026-12-26): その回で「対象のうち何レース取れたか」を数えるだけ。読むだけで、何も書かず、通信もしない。
//   node full-day-count.mjs 2026-12-27 2
import {readFileSync} from 'node:fs';import {join} from 'node:path';import {pathToFileURL} from 'node:url';
export function countRows(rows,run){
 const mine=rows.filter(r=>r.run_id===run),roster=mine.find(r=>r.type==='roster_snapshot');if(!roster)return {run,listed:null};
 const post=new Map(roster.body.races.map(r=>[r.race_id,r.post_time])),good=new Map(),empty=new Map(),failed=new Map(),add=(m,k)=>m.set(k,(m.get(k)??0)+1);
 for(const r of mine){
  if(r.type==='schedule_version'&&post.has(r.body.race_id))post.set(r.body.race_id,r.body.post_time);
  if(r.type==='odds_snapshot')add(r.body.odds_count>0?good:empty,r.body.race_id);
  if(r.type==='fetch_failed')add(failed,r.body.race_id);
 }
 const denied=mine.some(r=>r.type==='access_denied'),missing=[];
 for(const [id,t] of post){const n=good.get(id)??0;if(n>=4)continue;
  missing.push({race_id:id,got:n,reason:denied?'refused':failed.has(id)?'fetch_failed':empty.has(id)?'empty_odds':Date.parse(t)-360000<Date.parse(roster.body.captured_at)?'started_late':[...post].some(([k,v])=>k!==id&&v===t)?'same_post_time':'unknown'});}
 return {run,listed:post.size,complete:post.size-missing.length,missing};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [,,date,seg]=process.argv;if(!/^\d{4}-\d{2}-\d{2}$/.test(date??'')||!['1','2'].includes(seg))throw Error('usage: <date> <1|2>');
 const {control}=JSON.parse(readFileSync(new URL('./surface-config.json',import.meta.url),'utf8')),{root}=JSON.parse(readFileSync(join(control,'current.json'),'utf8')),run='trial-'+date.replaceAll('-','')+seg+'-1';
 const rows=readFileSync(join(root,'engine','runs','trial',date,'seg'+seg,run,'ledger.jsonl'),'utf8').split('\n').filter(Boolean).flatMap(l=>{try{return [JSON.parse(l)];}catch{return [];}});
 console.log(JSON.stringify(countRows(rows,run)));
}
