// Kuro (2026-12-26) 試作：どのオッズ記録が「発走5分前までに、GitHub に受け付けられていた」と言えるかを照合する。読むだけ、通信なし。
// 分かるのは「その時、その記録があった」ことだけ。500R に数えてよいか（窓・全頭・新馬や障害など）は別の判定で、ここでは決めない。
// 規則：最後の有効な1回の受付が間に合わなければ、そのレースは除外（前の回を選び直さない）。
//  ledger：台帳の行　repo：枝 vh-live-head を持つ手元の git（各コミットが足した1行と親を、git から直接読む。人や AI が渡した一覧は信じない）
//  receipts：GitHub の受付記録（GET /repos/<repo>/activity?ref=refs/heads/vh-live-head）の [{after,timestamp,activity_type,ref}]。GitHub が付けた時刻で、送った側の時計やコミットの時刻は使わない
import {spawnSync} from 'node:child_process';import {LIVE_BRANCH,exact} from './live-head.mjs';import {canon,sha256} from './engine/adapter/src/canon.mjs';
const T=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(s)?Date.parse(s):NaN;
const FILE='heads-live.jsonl',LEAD=300e3,SHA=/^[0-9a-f]{40}$/;
// 受付記録とコミットの実体を結び付ける。受付の before が親と一致し、足したのが heads-live.jsonl の末尾1行だけの時だけ採用。受付記録の鎖が切れていたら（取り漏れ・書き換え）全体を不採用
export function readHeads({repo,receipts,run}){
 const g=(...a)=>{const r=spawnSync('git',['-C',repo,...a],{encoding:'utf8',windowsHide:true,maxBuffer:1<<28});return r.status===0?r.stdout:null;},T0=x=>T(x.timestamp);
 const on=receipts.filter(x=>x?.ref==='refs/heads/'+LIVE_BRANCH);if(on.some(x=>x.activity_type!=='push'&&x.activity_type!=='branch_creation'))return {ok:false,reason:'branch_rewritten',heads:[]};
 const ps=on.filter(x=>x.activity_type==='push').sort((a,b)=>T0(a)-T0(b));if(ps.some(x=>!SHA.test(x.before)||!SHA.test(x.after)||!Number.isFinite(T0(x)))||new Set(ps.map(x=>x.after)).size!==ps.length)return {ok:false,reason:'receipt_broken',heads:[]};
 const by=new Map(ps.map(x=>[x.before,x]));if(by.size!==ps.length)return {ok:false,reason:'receipt_broken',heads:[]};
 let tip=g('rev-parse','refs/heads/'+LIVE_BRANCH)?.trim();const after=new Map(ps.map(x=>[x.after,x]));let n=0,c=tip;for(;after.has(c);c=after.get(c).before)n++;if(n!==ps.length)return {ok:false,reason:'receipt_gap',heads:[]};
 // 始まり：受付記録の最初より前に、もうこの回の先端が載っていたら、前の方の受付記録が抜けている
 if(ps.length&&(g('show',c+':'+FILE)??'?').split('\n').some(l=>l&&(()=>{try{return JSON.parse(l).run_id===run;}catch{return true;}})()))return {ok:false,reason:'receipt_gap',heads:[]};
 const heads=[];for(const x of ps){if(g('rev-list','--parents','-n','1',x.after)?.trim()!==x.after+' '+x.before)return {ok:false,reason:'commit_mismatch',heads:[]};
  const a=g('show',x.before+':'+FILE)??'',b=g('show',x.after+':'+FILE),names=g('diff','--name-only',x.before,x.after)?.trim();let h=null;if(names===FILE&&b?.startsWith(a)&&/^[^\n]+\n$/.test(b.slice(a.length)))try{h=JSON.parse(b.slice(a.length));}catch{}
  if(!exact(h))return {ok:false,reason:'commit_content',heads:[]};heads.push({...h,at:T0(x)});}
 return {ok:true,heads};
}
export function proofCheck({ledger,repo,receipts,run}){
 if(!/^(trial-)?\d{9}-1$/.test(run??''))return {ok:false,reason:'run',races:[]};
 let prev='0'.repeat(64);
 for(const [i,r] of ledger.entries()){if(r.seq!==i||r.prev_hash!==prev||r.hash!==sha256(canon({seq:r.seq,prev_hash:r.prev_hash,type:r.type,recorded_at:r.recorded_at,run_id:r.run_id,body:r.body})))return {ok:false,reason:'ledger_broken',races:[]};prev=r.hash;}
 const read=readHeads({repo,receipts,run});if(!read.ok)return {ok:false,reason:read.reason,races:[]};
 const seals=read.heads.filter(h=>h.run_id===run&&ledger[h.seq]?.hash===h.hash&&ledger[h.seq].run_id===run);
 const races=new Map(),last=new Map();for(const r of ledger)if(r.run_id===run&&r.type==='schedule_version'){const p=last.get(r.body.race_id);if(r.body.version!==(p?.version??0)+1)return {ok:false,reason:'schedule_conflict',races:[]};last.set(r.body.race_id,{...r.body,limit:Math.min(T(r.body.post_time)-LEAD,p&&T(r.recorded_at)>p.limit?p.limit:Infinity)});}   // 締切を過ぎてからの発走変更では、締切は延びない
 
 for(const id of last.keys())races.set(id,{race_id:id,shots:0,proven:0,latest_proven:false,reason:'no_shot'});
 for(const r of ledger){if(r.run_id!==run||r.type!=='odds_snapshot'||!(r.body.odds_count>0))continue;const v=last.get(r.body.race_id);if(!v||r.body.schedule_version!==v.version)continue;
  const o=races.get(r.body.race_id),limit=v.limit,at=Math.min(...seals.filter(s=>s.seq>=r.seq).map(s=>s.at));o.shots++;const good=at+999<=limit&&at+999>=T(r.recorded_at)&&T(r.recorded_at)>=T(r.body.fetch_started_at);   // 受付時刻は秒までなので、締切は厳しい側・矛盾は切り捨て分だけ許す
  if(good)o.proven++;o.latest_proven=good;o.reason=good?'none':at===Infinity?'no_receipt':at+999>limit?'late_receipt':'clock_mismatch';}
 return {ok:true,races:[...races.values()]};
}
