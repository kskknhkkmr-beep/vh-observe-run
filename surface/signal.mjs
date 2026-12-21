// Kuro (2026-12-21): status signals for VALUE HORSE (state only). No network. Standalone: no other imports
// except node:fs/node:path, so the same file can be copied to hub-signal as tools/vh-signal.mjs.
import {mkdirSync,readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const ok=(v,m)=>{if(!v)throw Error(m);};
// ---- status notification (state only; no observation data, no credentials) ----
const EVENTS=new Set(['started','stopped','resumed','halted','missing']);
const CLASSES=new Set(['none','refused','unauthorized','transient','interrupted','inconsistent']);
export function buildSignal({event,date,segment,reason_class,http_status=null,consecutive_denied}){
 ok(EVENTS.has(event)&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&[1,2].includes(segment)&&CLASSES.has(reason_class),'bad_signal');
 ok(http_status===null||[401,403,429].includes(http_status),'bad_signal');
 ok(Number.isSafeInteger(consecutive_denied)&&consecutive_denied>=0&&consecutive_denied<=2,'bad_signal');
 return {v:1,project:'value-horse',series:'trial',event,date,segment,reason_class,http_status,consecutive_denied};
}
// Mock of the hub-signal writer: one small JSON file per event into a local outbox directory.
export function fileNotifier(outbox){
 mkdirSync(outbox,{recursive:true});
 return s=>{const n=readdirSync(outbox).length;writeFileSync(join(outbox,String(n).padStart(4,'0')+'-'+s.event+'.json'),toWire(s)+'\n',{flag:'wx'});};
}

// ---- hub-signal side watcher (mock): Surface itself stopped (power or network) ----
// 'started' means: Surface woke and the slot runner began on a race day (before window and hold checks).
// It does not promise that observation started; stopped/halted tell the rest.
// Run on race days at about 09:45 and 13:15 JST. If no 'started' arrived for the slot, emit 'missing'.
export function missingCheck({signals,date,segment,raceDays}){
 if(!raceDays.includes(date))return null;
 // After a halt, Surface stays silent on purpose: no 'missing' until a later 'resumed' (umi rev2 point 2, rev3 point 3).
 const pos=s=>s.date+'#'+s.segment,last=e=>signals.filter(s=>s.event===e).map(pos).sort().at(-1)??'';
 const h=last('halted'),r=last('resumed');if(h&&!(r&&r>=h))return null;
 const seen=signals.some(s=>s.event==='started'&&s.date===date&&s.segment===segment);
 const already=signals.some(s=>s.event==='missing'&&s.date===date&&s.segment===segment);
 return seen||already?null:buildSignal({event:'missing',date,segment,reason_class:'none',consecutive_denied:0});
}
// Writer-side filter: whatever is handed in, only the 9 fixed fields are written out.
export const KEYS=['v','project','series','event','date','segment','reason_class','http_status','consecutive_denied'];
export function toWire(s){const c=buildSignal(s);return JSON.stringify(Object.fromEntries(KEYS.map(k=>[k,c[k]])));}
