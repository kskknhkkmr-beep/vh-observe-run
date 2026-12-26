// Kuro (2026-12-26) 試作：どのオッズ記録が「発走5分前までに、GitHub に受け付けられていた」と言えるかを照合する。読むだけ、通信なし。
//  ledger：台帳の行　heads：枝 vh-live-head の各コミットが足した1行 {commit,seq,hash,run_id}
//  runs：その枝への push で始まった Actions の実行 [{head_sha,created_at,event,head_branch}]（GitHub が付けた時刻。送った側の時計やコミットの時刻は使わない）
import {LIVE_BRANCH,exact} from './live-head.mjs';import {canon,sha256} from './engine/adapter/src/canon.mjs';
const T=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(s)?Date.parse(s):NaN;
export function proofCheck({ledger,heads,runs,run,leadSec=300}){
 let prev='0'.repeat(64);
 for(const [i,r] of ledger.entries()){if(r.seq!==i||r.prev_hash!==prev||r.hash!==sha256(canon({seq:r.seq,prev_hash:r.prev_hash,type:r.type,recorded_at:r.recorded_at,run_id:r.run_id,body:r.body})))return {ok:false,reason:'ledger_broken',races:[]};prev=r.hash;}
 const got=new Map();for(const x of runs){const t=T(x.created_at);if(x.event!=='push'||x.head_branch!==LIVE_BRANCH||!Number.isFinite(t))continue;got.set(x.head_sha,Math.max(t,got.get(x.head_sha)??-Infinity));}   // 同じ物が2つあれば遅い方（甘く見ない）
 const seals=[];for(const {commit,...h} of heads){if(!exact(h)||h.run_id!==run||!got.has(commit)||ledger[h.seq]?.hash!==h.hash||ledger[h.seq].run_id!==run)continue;seals.push({seq:h.seq,at:got.get(commit)});}
 const races=new Map(),last=new Map();for(const r of ledger)if(r.run_id===run&&r.type==='schedule_version')last.set(r.body.race_id,r.body);
 for(const id of last.keys())races.set(id,{race_id:id,shots:0,proven:0,latest_proven:false,reason:'no_shot'});
 for(const r of ledger){if(r.run_id!==run||r.type!=='odds_snapshot'||!(r.body.odds_count>0))continue;const v=last.get(r.body.race_id);if(!v||r.body.schedule_version!==v.version)continue;
  const o=races.get(r.body.race_id),limit=T(v.post_time)-leadSec*1000,at=Math.min(...seals.filter(s=>s.seq>=r.seq).map(s=>s.at));o.shots++;const good=at<=limit&&at>=T(r.body.fetch_started_at)-5000;if(good)o.proven++;o.latest_proven=good;o.reason=good?'none':at===Infinity?'no_receipt':at>limit?'late_receipt':'clock_mismatch';}
 return {ok:true,races:[...races.values()]};
}
