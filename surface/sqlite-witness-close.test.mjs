import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {provisionFixtureWitness,witnessIdentity,reserveWitness} from './sqlite-witness.mjs';

test('already spent reservation closes every SQLite connection it uses',()=>{
 const root=mkdtempSync(join(tmpdir(),'vh-sqlite-witness-'));
 const prepare=DatabaseSync.prototype.prepare,close=DatabaseSync.prototype.close;
 const observed=new Set(),closed=new Set();
 try{
  provisionFixtureWitness(root);
  const id=witnessIdentity(root);
  const args={reviewSha:'a'.repeat(64),grantId:'b'.repeat(32),signature:'A'.repeat(86)+'==',consumedAt:1};
  assert.deepEqual(reserveWitness(root,id,args),{ok:true,consumed:true});
  DatabaseSync.prototype.prepare=function(...a){observed.add(this);return prepare.apply(this,a);};
  DatabaseSync.prototype.close=function(...a){const result=close.apply(this,a);closed.add(this);return result;};
  assert.deepEqual(reserveWitness(root,id,args),{ok:false,reason:'witness_already_spent',consumed:true});
  assert.ok(observed.size>0);
  assert.deepEqual(closed,observed);
 }finally{
  DatabaseSync.prototype.prepare=prepare;
  DatabaseSync.prototype.close=close;
  // Clean fixture only; this does not affect the assertion above.
  for(const db of observed)if(!closed.has(db))close.call(db);
  rmSync(root,{recursive:true,force:true});
 }
});
