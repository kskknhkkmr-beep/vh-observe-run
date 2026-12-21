// Fictional witness only; no networking, production keys, or production authority.
// Provision separately; invocation never initializes or migrates a witness.
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomBytes} from 'node:crypto';
import {lstatSync,realpathSync,openSync,closeSync} from 'node:fs';
import {join,basename} from 'node:path';
const hash=s=>createHash('sha256').update(s).digest('hex');
const hex=(s,n)=>typeof s==='string'&&new RegExp('^[a-f0-9]{'+n+'}$').test(s);
const check=(v,msg)=>{if(!v)throw Error(msg);};
function directory(root){const d=realpathSync(root);check(basename(d).startsWith('vh-sqlite-witness-')&&lstatSync(d).isDirectory(),'wrong_fixture_witness');return d;}
const pathFor=d=>join(d,'witness.sqlite');
function tune(db){db.exec('PRAGMA busy_timeout=0; PRAGMA synchronous=EXTRA; PRAGMA trusted_schema=OFF');check(db.prepare('PRAGMA journal_mode').get().journal_mode==='delete','wrong_journal_mode');check(db.prepare('PRAGMA synchronous').get().synchronous===3,'wrong_sync_mode');check(db.prepare('PRAGMA busy_timeout').get().timeout===0,'wrong_busy_timeout');}
function readId(db){check(db.prepare('PRAGMA quick_check').all().every(x=>Object.values(x)[0]==='ok'),'witness_integrity_failed');const rows=db.prepare('SELECT id FROM identity').all();check(rows.length===1&&hex(rows[0].id,64),'invalid_witness_identity');return rows[0].id;}
function openExisting(root){const d=directory(root),p=pathFor(d);check(lstatSync(p).isFile(),'witness_missing');const db=new DatabaseSync(p);try{tune(db);return {db,d};}catch(e){db.close();throw e;}}
export function provisionFixtureWitness(root){const d=directory(root),p=pathFor(d);const fd=openSync(p,'wx',0o600);closeSync(fd);const db=new DatabaseSync(p);try{db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA; PRAGMA busy_timeout=0; BEGIN IMMEDIATE; CREATE TABLE identity(id TEXT NOT NULL PRIMARY KEY); CREATE TABLE spent(review TEXT PRIMARY KEY NOT NULL, grant_id TEXT NOT NULL, signature TEXT NOT NULL, at INTEGER NOT NULL);');db.prepare('INSERT INTO identity VALUES(?)').run(randomBytes(32).toString('hex'));db.exec('COMMIT');}finally{db.close();}}
export function witnessIdentity(root){const {db,d}=openExisting(root);try{return hash(JSON.stringify([d,readId(db)]));}finally{db.close();}}
export function reserveWitness(root,identity,{reviewSha,grantId,signature,consumedAt}){
 if(!hex(identity,64)||!hex(reviewSha,64)||!hex(grantId,32)||typeof signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(signature)||!Number.isSafeInteger(consumedAt))return {ok:false,reason:'invalid_reservation',consumed:false};
 let db,started=false;
 try{
  const x=openExisting(root);db=x.db;
  db.exec('BEGIN IMMEDIATE');started=true;
  check(hash(JSON.stringify([x.d,readId(db)]))===identity,'witness_identity_mismatch');
  if(db.prepare('SELECT 1 FROM spent WHERE review=?').get(reviewSha)){db.exec('ROLLBACK');started=false;db.close();db=null;return {ok:false,reason:'witness_already_spent',consumed:true};}
  db.prepare('INSERT INTO spent VALUES(?,?,?,?)').run(reviewSha,grantId,signature,consumedAt);
  db.exec('COMMIT');started=false;db.close();db=null;
  // Independent connection checks persisted identity and exact reservation.
  const y=openExisting(root);db=y.db;
  check(hash(JSON.stringify([y.d,readId(db)]))===identity,'witness_identity_mismatch');
  const row=db.prepare('SELECT * FROM spent WHERE review=?').get(reviewSha);
  check(row&&row.grant_id===grantId&&row.signature===signature&&Number(row.at)===consumedAt,'witness_readback_failed');
  db.close();db=null;return {ok:true,consumed:true};
 }catch{
  // Even uncertain outcome never authorizes continuation. Do not retry here.
  if(db){if(started)try{db.exec('ROLLBACK');}catch{}try{db.close();}catch{}}
  return {ok:false,reason:'witness_write_uncertain_or_unavailable',consumed:true};
 }
}

