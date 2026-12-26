// Kuro (2026-12-26) 試作：どのオッズ記録が「発走5分前までに、GitHub に受け付けられていた」と言えるかを照合する。読むだけ、通信なし。
// 分かるのは「その時、その記録があった」ことだけ。500R に数えてよいか（窓・全頭・新馬や障害など）は別の判定で、ここでは決めない。
// 規則：最後の有効な1回の受付が間に合わなければ、そのレースは除外（前の回を選び直さない）。
//  ledger：台帳の行　repo：枝 vh-live-head を持つ手元の git（各コミットが足した1行と親を、git から直接読む。人や AI が渡した一覧は信じない）
//  trust：回が始まる前に別に控えた {repo_id, start}（送り先の番号と、始まりの先端）
//  receipts：{repo_id, complete, items}。items は GitHub の受付記録（GET /repos/<repo>/activity?ref=refs/heads/vh-live-head）で、start より後の全部。最後のページまで取れた時だけ complete:true。GitHub が付けた時刻で、送った側の時計やコミットの時刻は使わない
import {spawnSync} from 'node:child_process';import {LIVE_BRANCH,exact} from './live-head.mjs';import {canon,sha256} from './engine/adapter/src/canon.mjs';
const T=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(s)?Date.parse(s):NaN;
const FILE='heads-live.jsonl',LEAD=300e3,SHA=/^[0-9a-f]{40}$/;
// 受付記録とコミットの実体を結び付ける。受付の before が親と一致し、足したのが heads-live.jsonl の末尾1行だけの時だけ採用。受付記録の鎖が切れていたら（取り漏れ・書き換え）全体を不採用
export function readHeads({repo,receipts,trust}){
 const no=reason=>({ok:false,reason,heads:[]}),g=(...a)=>{const r=spawnSync('git',['-C',repo,...a],{encoding:'utf8',windowsHide:true,maxBuffer:1<<28});return r.status===0?r.stdout:null;};
 if(!SHA.test(trust?.start??'')||!Number.isSafeInteger(trust?.repo_id))return no('trust');if(receipts?.repo_id!==trust.repo_id)return no('other_repo');if(receipts.complete!==true||!Array.isArray(receipts.items))return no('receipts_incomplete');
 const ps=receipts.items;if(ps.some(x=>x?.ref!=='refs/heads/'+LIVE_BRANCH))return no('other_branch');if(ps.some(x=>x.activity_type!=='push'))return no('branch_rewritten');   // 作り直し・消去・強制上書きも不採用
 if(ps.some(x=>!SHA.test(x.before)||!SHA.test(x.after)||x.before===x.after||!Number.isFinite(T(x.timestamp))))return no('receipt_broken');
 const after=new Map(ps.map(x=>[x.after,x]));if(after.size!==ps.length)return no('receipt_broken');
 const tip=g('rev-parse','refs/heads/'+LIVE_BRANCH)?.trim();if(!tip)return no('git_unreadable');if(!ps.length)return no(tip===trust.start?'no_receipts':'receipt_gap');
 // 先端から、控えた始まりまで、受付記録と実際の親を同時に1つずつ辿る（件数で必ず止まる）
 const chain=[];let c=tip;for(let n=0;n<ps.length;n++){const x=after.get(c);if(!x)return no('receipt_gap');if(g('rev-list','--parents','-n','1',x.after)?.trim()!==x.after+' '+x.before)return no('commit_mismatch');chain.unshift(x);c=x.before;}
 if(c!==trust.start)return no('receipt_gap');for(let i=1;i<chain.length;i++)if(T(chain[i].timestamp)<T(chain[i-1].timestamp))return no('time_reversed');
 const heads=[];for(const x of chain){const a=g('show',x.before+':'+FILE)??'',b=g('show',x.after+':'+FILE),names=g('diff','--name-only',x.before,x.after)?.trim();let h=null;if(names===FILE&&b?.startsWith(a)&&/^[^\n]+\n$/.test(b.slice(a.length)))try{h=JSON.parse(b.slice(a.length));}catch{}
  if(!exact(h))return no('commit_content');heads.push({...h,at:T(x.timestamp)});}
 return {ok:true,heads};
}
export function proofCheck({ledger,repo,receipts,run,trust}){
 if(!/^(trial-)?\d{9}-1$/.test(run??''))return {ok:false,reason:'run',races:[]};
 let prev='0'.repeat(64);
 for(const [i,r] of ledger.entries()){if(r.seq!==i||r.prev_hash!==prev||r.hash!==sha256(canon({seq:r.seq,prev_hash:r.prev_hash,type:r.type,recorded_at:r.recorded_at,run_id:r.run_id,body:r.body})))return {ok:false,reason:'ledger_broken',races:[]};prev=r.hash;if(!Number.isFinite(T(r.recorded_at))||(i&&T(r.recorded_at)<T(ledger[i-1].recorded_at)))return {ok:false,reason:'time_reversed',races:[]};}
 const read=readHeads({repo,receipts,trust});if(!read.ok)return {ok:false,reason:read.reason,races:[]};
 const seals=read.heads.filter(h=>h.run_id===run&&ledger[h.seq]?.hash===h.hash&&ledger[h.seq].run_id===run);
 // ある行が「遅くともこの時刻にはあった」と言える受付時刻。手元の時刻と矛盾する物（記録より前の受付）は使わない
 // 受付時刻は秒まで。先端そのものを書いた時刻より前に受け付けられた、または同じ秒で前後が分からない先端は、間の行の証明にも使わない（未来の先端で、前の行を助けない）
 const min=(r,xs)=>Math.min(...xs.filter(s=>s.seq>=r.seq).map(s=>s.at)),sound=seals.filter(s=>s.at>=T(ledger[s.seq].recorded_at));
 const proofAt=r=>{const at=min(r,sound);return at===Infinity?{at:min(r,seals),sane:false}:{at,sane:at>=T(r.recorded_at)};};
 const races=new Map(),last=new Map();for(const r of ledger)if(r.run_id===run&&r.type==='schedule_version'){const p=last.get(r.body.race_id),own=T(r.body.post_time)-LEAD;if(r.body.version!==(p?.version??0)+1||!Number.isFinite(own))return {ok:false,reason:'schedule_conflict',races:[]};
  // 発走が遅くなる変更で締切を延ばすのは、変更そのものが、前の締切より前に受け付けられていた時だけ（手元の時刻は根拠にしない）
  const {at,sane}=proofAt(r);last.set(r.body.race_id,{...r.body,limit:p&&!(sane&&at+999<p.limit)?Math.min(own,p.limit):own});}
 for(const id of last.keys())races.set(id,{race_id:id,shots:0,proven:0,latest_proven:false,reason:'no_shot'});
 for(const r of ledger){if(r.run_id!==run||r.type!=='odds_snapshot'||!(r.body.odds_count>0))continue;const v=last.get(r.body.race_id);if(!v||r.body.schedule_version!==v.version)continue;
  const o=races.get(r.body.race_id),limit=v.limit,{at,sane}=proofAt(r);o.shots++;const good=at+999<=limit&&sane&&T(r.recorded_at)>=T(r.body.fetch_started_at);   // 受付時刻は秒まで。締切側も記録側も、厳しい方で比べる（判定の judge.mjs と同じ約束）
  if(good)o.proven++;o.latest_proven=good;o.reason=good?'none':at===Infinity?'no_receipt':at+999>limit?'late_receipt':'clock_mismatch';}
 return {ok:true,races:[...races.values()]};
}
