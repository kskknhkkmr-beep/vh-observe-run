// Kuro (2026-12-21): connects the v0.4.3 acquisition adapter (liveTransport, netkeiba parsers, config) to 03.
// Building the deps opens no connection. A real fetch happens only when the caller supplies a fetch,
// and real use additionally needs the separate owner approval for live acquisition (not granted).
import {readFileSync} from 'node:fs';
import {liveTransport} from './engine/adapter/src/transport.mjs';
const CONFIG=JSON.parse(readFileSync(new URL('./engine/adapter/config.json',import.meta.url),'utf8'));
// 朝と昼の分け目。封印した設定ファイルは変えず、ここで上書きする（9:35 発走も朝に入る）
export const SEGMENTS=[{id:1,window_start_from:'09:25',window_start_until:'11:50'},{id:2,window_start_from:'11:50',window_start_until:'17:00'}];
export function liveDeps({fetch,clock,sleep}){
 if(typeof fetch!=='function'||!clock)throw Error('live_deps_incomplete');
 const config={...CONFIG,segments:SEGMENTS,live_fetch_enabled:true};
 return {config,clock,transport:liveTransport(config,{fetch,now:clock.now,sleep:sleep??(ms=>clock.sleepUntil(clock.now()+ms))})};
}
export const adapterVersion=CONFIG.adapter_version;

