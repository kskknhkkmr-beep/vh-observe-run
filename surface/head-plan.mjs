// Offline-only candidate. No remote IO, credentials, or public branch changes.
// The caller must obtain the actual private store receipt and public ref independently.
import {readFileSync} from 'node:fs';
import {verify} from './ledger.mjs';
import {validateHead} from './headfmt.mjs';
import {createHash} from 'node:crypto';
const sha256=b=>createHash('sha256').update(b).digest('hex');
const commit=s=>typeof s==='string'&&/^[0-9a-f]{40}$/.test(s);
const exactHead=h=>h&&Object.keys(h).sort().join(',')==='hash,run_id,seq'&&
 Number.isInteger(h.seq)&&h.seq>=0&&typeof h.hash==='string'&&typeof h.run_id==='string'&&
 !!validateHead(h.seq,h.hash,h.run_id);
function fail(reason){return {ok:false,reason};}
export function planHead({ledgerPath,headBytes,storeReceipt,priorBytes,expectedPriorSha,baseRef,series,genesisApproved=false}){
 try {
  if(!['trial','observation'].includes(series)||!commit(baseRef)||!Buffer.isBuffer(priorBytes)||!Buffer.isBuffer(headBytes))return fail('invalid_input');
  if(sha256(priorBytes)!==expectedPriorSha)return fail('base_changed');
  if(!storeReceipt||storeReceipt.verified!==true||!commit(storeReceipt.commit)||storeReceipt.series!==series||
     !Buffer.isBuffer(storeReceipt.ledger)||!Buffer.isBuffer(storeReceipt.head))return fail('store_unverified');
  const bytes=readFileSync(ledgerPath);
  if(!bytes.equals(storeReceipt.ledger)||!headBytes.equals(storeReceipt.head))return fail('store_mismatch');
  const h=JSON.parse(headBytes.toString('utf8'));
  if(!exactHead(h)||(series==='trial')!==h.run_id.startsWith('trial-'))return fail('invalid_head');
  const priorText=priorBytes.toString('utf8');
  if(priorText&&!priorText.endsWith('\n'))return fail('invalid_prior');
  const old=priorText===''?[]:priorText.slice(0,-1).split('\n').map(JSON.parse);
  let last=null;
  const records=bytes.toString('utf8').trimEnd().split('\n').map(JSON.parse);
  for(const x of old){
   if(!exactHead(x)||(series==='trial')!==x.run_id.startsWith('trial-')||(last&&x.seq<=last.seq)||
      records[x.seq]?.hash!==x.hash||records[x.seq]?.run_id!==x.run_id)return fail('prior_chain_mismatch');
   last=x;
  }
  if(!last&&!genesisApproved)return fail('genesis_not_approved');
  const v=verify(ledgerPath,last);
  if(!v.ok||v.head.seq!==h.seq||v.head.hash!==h.hash||records.at(-1)?.run_id!==h.run_id||
     records.some(r=>(series==='trial')!==r.run_id.startsWith('trial-')))return fail('ledger_mismatch');
  if(last&&(h.seq<=last.seq||old.some(x=>x.run_id===h.run_id)))return fail('duplicate_or_rollback');
  return {ok:true,expectedBase:baseRef,privateCommit:storeReceipt.commit,
    next:Buffer.concat([priorBytes,Buffer.from(JSON.stringify(h)+'\n')])};
 }catch{return fail('invalid_or_missing_data');}
}

