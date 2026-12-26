// Kuro (2026-12-21): connects the v0.4.3 acquisition adapter (liveTransport, netkeiba parsers, config) to 03.
// Building the deps opens no connection. A real fetch happens only when the caller supplies a fetch,
// and real use additionally needs the separate owner approval for live acquisition (not granted).
import {readFileSync} from 'node:fs';
import {liveTransport} from './engine/adapter/src/transport.mjs';
import {rosterParsers} from './full-roster.mjs';
const CONFIG=JSON.parse(readFileSync(new URL('./engine/adapter/config.json',import.meta.url),'utf8'));
// 朝と昼の分け目。封印した設定ファイルは変えず、ここで上書きする（9:35 発走も朝に入る）
export const SEGMENTS=[{id:1,window_start_from:'09:25',window_start_until:'11:50'},{id:2,window_start_from:'11:50',window_start_until:'17:00'}];
export function liveDeps({fetch,clock,sleep,full=false,onSend=()=>{},onDenied=()=>{}}){
 if(typeof fetch!=='function'||!clock)throw Error('live_deps_incomplete');
 const config={...CONFIG,segments:SEGMENTS,live_fetch_enabled:true};
 // オッズは、発走5分前になっていたら通信を出さない（待っている間に過ぎた時も）。全レースの回だけ until が入る
 const sendLimit={until:null},mode={skipRoster:false},nap=sleep??(ms=>clock.sleepUntil(clock.now()+ms)),isOdds=u=>u.includes('api_get_jra_odds');
 const closed=url=>isOdds(String(url))&&sendLimit.until!==null&&clock.now()>=sendLimit.until,stop=()=>{throw Error('send_window_closed');};
 // 数を控える書き込みに時間がかかることもあるので、控えた後、通信を出す直前にもう一度見る
 const guarded=async(url,o)=>{if(closed(url))stop();onSend();if(closed(url))stop();const r=await fetch(url,o);if([401,403,429].includes(r?.status))onDenied(r.status);return r;};   // 断られたら、ほかの処理より先に控える
 return {config,clock,sendLimit,mode,transport:liveTransport(config,{fetch:guarded,now:clock.now,sleep:nap,...(full?{parsers:rosterParsers({sleep:nap,mode})}:{})})};
}
export const adapterVersion=CONFIG.adapter_version;

