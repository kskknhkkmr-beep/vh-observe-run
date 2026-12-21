// Kuro (2026-12-21): connects the v0.4.3 acquisition adapter (liveTransport, netkeiba parsers, config) to 03.
// Building the deps opens no connection. A real fetch happens only when the caller supplies a fetch,
// and real use additionally needs the separate owner approval for live acquisition (not granted).
import {readFileSync} from 'node:fs';
import {liveTransport} from './engine/adapter/src/transport.mjs';
const CONFIG=JSON.parse(readFileSync(new URL('./engine/adapter/config.json',import.meta.url),'utf8'));
export function liveDeps({fetch,clock,sleep}){
 if(typeof fetch!=='function'||!clock)throw Error('live_deps_incomplete');
 const config={...CONFIG,live_fetch_enabled:true};
 return {config,clock,transport:liveTransport(config,{fetch,now:clock.now,sleep:sleep??(ms=>clock.sleepUntil(clock.now()+ms))})};
}
export const adapterVersion=CONFIG.adapter_version;

