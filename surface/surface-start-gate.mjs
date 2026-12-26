// LOCAL OFFLINE DESIGN CANDIDATE. No network, process execution or credentials.
// Start admission and append-only missing-record planning. It cannot start live observations.
const SLOTS = {
  1: {start:560, cutoff:570, end:710},
  2: {start:710, cutoff:720, end:1020},
};
export const PIN='9a08408c8549734e4d424cc872c611864e732779';
export const PACKAGE_SHA='c42f50b28a50995f3068906fddca410b0c590952aa3c28586e3a2bd6270105db';
// Proposed start cutoffs: 09:30 and 12:00 JST, not yet approved for real operation.
export function jst(now){
  if(!Number.isFinite(now))throw Error('invalid clock');
  const d=new Date(now+9*3600e3);
  if(!Number.isFinite(d.getTime()))throw Error('invalid clock');
  return {date:d.toISOString().slice(0,10),minute:d.getUTCHours()*60+d.getUTCMinutes(),at:new Date(now).toISOString()};
}
function validDate(d){
  if(typeof d!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(d))return false;
  const x=new Date(d+'T00:00:00Z');
  return Number.isFinite(x.getTime())&&x.toISOString().slice(0,10)===d;
}
function validPolicy(p){
 return p&&p.mode==='offline-only'&&typeof p.enabled==='boolean'&&Array.isArray(p.approvedDates)&&
 p.approvedDates.every(validDate)&&new Set(p.approvedDates).size===p.approvedDates.length;
}
export function admission({now,segment,policy,commit,packageSha,hold,active,claim}){
 if(!validPolicy(policy)||!SLOTS[segment]||typeof hold!=='boolean'||typeof active!=='boolean'||typeof claim!=='boolean')return 'invalid_or_unknown';
 if(!policy.enabled)return 'disabled';
 if(commit!==PIN||packageSha!==PACKAGE_SHA)return 'version_mismatch';
 let t; try{t=jst(now);}catch{return 'clock_unknown';}
 if(!policy.approvedDates.includes(t.date))return 'calendar_not_approved';
 if(hold)return 'held';
 if(active)return 'busy';
 if(claim)return 'duplicate';
 const slot=SLOTS[segment];
 if(t.minute<slot.start)return 'early';
 if(t.minute>=(policy.startUntil??slot.cutoff))return 'missed_start';   // 全レースの回は、遅れて始めても残りを取る
 return 'offline_only_allowed'; // NEVER authorizes live access.
}
// Planning only; actual atomic persistence and clock reliability remain untested.
// Inputs refer exclusively to an approved calendar and the separate control record,
// not to the evaluation data ledger.
export function missingRecords({now,policy,statusBySlot={},alreadyRecorded=[]}){
 if(!validPolicy(policy)||!policy.enabled)throw Error('invalid or disabled policy');
 const t=jst(now), seen=new Set(alreadyRecorded), result=[];
 for(const date of policy.approvedDates){
  if(date>t.date)continue;
  for(const [segment,slot] of Object.entries(SLOTS)){
   const id=date+'/seg'+segment;
   if(seen.has(id))continue;
   const passedCutoff=date<t.date||t.minute>=slot.cutoff;
   const passedEnd=date<t.date||t.minute>=slot.end;
   const status=statusBySlot[id];
   let reason=null;
   if(status==='verified_complete')continue;
   if(status==='failed'||status==='refused'||status==='store_unverified') reason=status;
   else if(status==='claimed'&&passedEnd)reason='unfinished';
   else if(status===undefined&&passedCutoff)reason='missed_start';
   else if(status!==undefined&&status!=='claimed')throw Error('unknown slot state');
   if(reason)result.push({id,date,segment:Number(segment),recorded_at:t.at,reason,venue:null,race_count:null,evaluation_eligible:false});
  }
 }
 return result;
}

