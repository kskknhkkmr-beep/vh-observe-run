// Kuro (2026-12-26): 全レース試運転用の手元の集計。その回の対象のうち何レースが4枠とも取れたかと、欠けた理由を出す。
// 読むだけで、何も書かず、通信もしない。自動の知らせではない。数え方は counts.mjs（枠ごと。まったく同じ記録は1回、発走変更は最後の版だけ）。
//   node full-day-count.mjs 2026-12-27 2
import {readFileSync,existsSync,realpathSync} from 'node:fs';import {join} from 'node:path';import {pathToFileURL} from 'node:url';
import {analyze,runDir,realDate,OFFSETS} from './counts.mjs';
export function countDay({ledger,head,date,segment}){
 const detail=[],r=analyze({ledger,head,date,segment,detail}),out={date,segment,status:r.status,reason:r.reason};
 // 壊れている・つじつまが合わない時は、数を出さず「不明」にする
 if(r.races===null)return {...out,listed:null,complete:null,missing:null};
 const run=`trial-${date.replaceAll('-','')}${segment}-1`,roster=ledger.split('\n').filter(Boolean).map(l=>JSON.parse(l)).find(x=>x.run_id===run&&x.type==='roster_snapshot'),began=Date.parse(roster.body.captured_at),again=ledger.includes('"type":"resumed"')&&ledger.split('\n').filter(Boolean).map(l=>JSON.parse(l)).some(x=>x.run_id===run&&x.type==='resumed'),unread=roster.body.unread??[];
 const missing=detail.filter(d=>d.got<OFFSETS.length).map(d=>({race_id:d.race_id,got:d.got,reason:r.status==='denied'?'refused':d.failed?'fetch_failed':d.empty?'empty_odds':d.post-OFFSETS[0]*1000<began?'started_late':detail.some(o=>o!==d&&o.post===d.post)?'same_post_time':again?'interrupted':'unknown'}));
 // 一覧で読めなかったレースも、対象に入れて欠けとして出す（朝か昼かは分からない）
 for(const race_id of unread)missing.push({race_id,got:0,reason:'roster_unread'});
 // 一覧で読めなかったレースがあれば「正常」とは言わない
 if(unread.length&&['ok','partial','no_race','none_got'].includes(out.status))Object.assign(out,{status:'incomplete',reason:'roster_unread'});
 return {...out,listed:detail.length+unread.length,complete:detail.length+unread.length-missing.length,missing};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [,,date,seg]=process.argv,segment=Number(seg);if(!realDate(date)||![1,2].includes(segment))throw Error('usage: <date> <1|2>');
 const {control}=JSON.parse(readFileSync(new URL('./surface-config.json',import.meta.url),'utf8')),log=join(control,'roots.log');
 const roots=[JSON.parse(readFileSync(join(control,'current.json'),'utf8')).root,...(existsSync(log)?readFileSync(log,'utf8').split('\n').filter(Boolean):[])].filter(existsSync).map(r=>realpathSync(r));
 const dirs=[...new Set(roots)].map(r=>runDir(r,date,segment)).filter(existsSync),text=p=>existsSync(p)?readFileSync(p,'utf8'):'';
 const found=[...new Map(dirs.map(d=>{const c={ledger:text(join(d,'ledger.jsonl')),head:text(join(d,'head.json'))};return [JSON.stringify(c),c];})).values()];
 console.log(JSON.stringify(found.length===1?countDay({...found[0],date,segment}):{date,segment,status:'incomplete',reason:found.length?'conflict':'not_started',listed:null,complete:null,missing:null}));
}
