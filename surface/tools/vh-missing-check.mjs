// DRAFT for the public hub-signal repository (Kuro, 2026-12-21). Not deployed.
// Called by .github/workflows/vh-surface-watch.yml. Reads signal/vh/*.json and vh/race-days.json,
// and writes at most one 'missing' signal for the current slot. No network; git push is done by the workflow.
import {readdirSync,readFileSync,writeFileSync,existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {missingCheck,toWire} from './vh-signal.mjs';
const dir='signal/vh',days=JSON.parse(readFileSync('vh/race-days.json','utf8'));
// race-days.json must be an array of 'YYYY-MM-DD' strings (umi 13:15)
// real calendar dates only, and not empty (umi 13:23)
const realDay=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;
if(!Array.isArray(days)||days.length===0||!days.every(realDay))throw Error('vh/race-days.json must be a non-empty array of real YYYY-MM-DD dates');
// The slot comes from which schedule fired (VH_SEGMENT set by the workflow), not from the clock (umi rev3 point 2).
const segment=Number(process.env.VH_SEGMENT);if(![1,2].includes(segment))throw Error('VH_SEGMENT must be 1 or 2');
const j=new Date((process.env.VH_NOW?Number(process.env.VH_NOW):Date.now())+9*3600e3),date=j.toISOString().slice(0,10);
const signals=[];let invalid=0;
for(const n of existsSync(dir)?readdirSync(dir).filter(n=>n.endsWith('.json')):[]){
 try{const v=JSON.parse(readFileSync(join(dir,n),'utf8'));const canonical=JSON.parse(toWire(v));
  if(Object.keys(v).length!==9||Object.keys(canonical).some(k=>canonical[k]!==v[k]))throw Error('invalid');
  signals.push(v);
 }catch{invalid++;}
}
if(invalid)console.error('VH_SIGNAL_INVALID_RECORDS '+invalid);
const m=missingCheck({signals,date,segment,raceDays:days});
if(m){mkdirSync(dir,{recursive:true});writeFileSync(join(dir,`${date}-seg${segment}-missing.json`),toWire(m)+'\n',{flag:'wx'});}

