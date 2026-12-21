// Simulated owner authority. Never derives actual authority from mailbox or chat.
// A pre-provisioned public key and a separately pinned file digest stand in for a trusted owner channel.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {realpathSync,lstatSync,readFileSync,openSync,writeFileSync,closeSync,fsyncSync,existsSync} from 'node:fs';
import {join,basename,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {approvalBytes,consumeAnchoredAndRehearse} from './sqlite-anchored-approval.mjs';
import {reviewFixture} from './connection-candidate.mjs';
import {admission,jst} from './surface-start-gate.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const reject=(reason,extra={})=>({ok:false,reason,scope:'fictional-only',evaluation_eligible:false,...extra});
const check=(v,m)=>{if(!v)throw Error(m);};
const uncertain=new Set();
function directory(root){const r=realpathSync(root);check(dirname(r)===realpathSync(tmpdir())&&basename(r).startsWith('vh-fixture-authority-')&&lstatSync(r).isDirectory(),'not_fixture_authority');return r;}
function readAuthority(root,pin){
 const d=directory(root),p=join(d,'authority.json');
 check(lstatSync(p).isFile(),'authority_not_file');
 const bytes=readFileSync(p);check(typeof pin==='string'&&/^[a-f0-9]{64}$/.test(pin)&&sha(bytes)===pin,'authority_pin_mismatch');
 const a=JSON.parse(bytes);check(Object.keys(a).sort().join(',')==='publicKey,scope,signerSha'&&a.scope==='fictional-owner-authority','wrong_authority_scope');
 const key=createPublicKey(a.publicKey);check(key.asymmetricKeyType==='ed25519'&&sha(key.export({type:'spki',format:'der'}))===a.signerSha,'wrong_authority_key');
 return {d,a,key};
}
function reserve(d,reviewSha,grantId){
 const f=join(d,'review-'+reviewSha+'.json');
 if(uncertain.has(f)||existsSync(f))return 'authority_already_spent';
 let fd,out='reserved';
 try{fd=openSync(f,'wx',0o600);uncertain.add(f);writeFileSync(fd,JSON.stringify({scope:'fictional-only',reviewSha,grantId})+'\n');fsyncSync(fd);}
 catch(e){if(e.code==='EEXIST')out='authority_already_spent';else{uncertain.add(f);out='authority_write_uncertain';}}
 finally{if(fd!==undefined)try{closeSync(fd);}catch{uncertain.add(f);out='authority_write_uncertain';}}
 return out;
}
export async function runOwnerApprovedFixture({authorityRoot,authorityPin,root,controlRoot,witnessRoot,grant,policy,now,segment,commit,packageSha,status=200,fault=null}){
 let reserved=false;
 try{
  const {d,a,key}=readAuthority(authorityRoot,authorityPin);
  const dirs=[root,controlRoot,witnessRoot].map(x=>realpathSync(x));
  check(dirs.every(x=>dirname(x)===dirname(d)&&x!==d),'authority_not_separate');
  const review=reviewFixture(root);check(review.ok,review.reason);
  const p=grant?.payload, t=jst(now),run='trial-'+t.date.replaceAll('-','')+segment+'-1';
  check(p?.scope==='fictional-only'&&p.reviewSha===review.reviewSha&&p.nextRun===run&&run>review.plan.run&&p.commit===commit&&p.packageSha===packageSha&&p.simulatedSourcePermission===true&&/^[a-f0-9]{32}$/.test(p.grantId),'authority_binding_mismatch');
  check(Number.isSafeInteger(now)&&Number.isSafeInteger(p.notBefore)&&Number.isSafeInteger(p.expires)&&p.notBefore<=now&&now<p.expires&&p.expires-p.notBefore<=600000,'authority_time_invalid');
  check(admission({now,segment,policy,commit,packageSha,hold:false,active:false,claim:false})==='offline_only_allowed','authority_admission_denied');
  check(typeof grant.signature==='string'&&/^[A-Za-z0-9+/]{86}==$/.test(grant.signature)&&verify(null,approvalBytes(p),key,Buffer.from(grant.signature,'base64')),'authority_signature_invalid');
  // Consume the independent fixture review BEFORE delegating. Even a downstream failure stays consumed.
  const result=reserve(d,review.reviewSha,p.grantId);
  if(result!=='reserved')return reject(result,{authorityConsumed:true});
  reserved=true;
  // Caller cannot substitute the signer: the trusted fixture authority supplies it.
  const outcome=await consumeAnchoredAndRehearse({root,controlRoot,witnessRoot,grant,publicKey:a.publicKey,expectedKeySha:a.signerSha,policy,now,segment,commit,packageSha,status,fault});
  return {...outcome,authorityConsumed:true,evaluation_eligible:false};
 }catch(e){return reject(e.message,{authorityConsumed:reserved});}
}

