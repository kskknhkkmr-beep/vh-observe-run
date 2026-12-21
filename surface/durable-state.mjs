// Candidate only. Small durable local evidence; no network. Atomic rename is used for
// publication of a completed record. Power-loss durability on Windows is unverified.
import {openSync,writeFileSync,fsyncSync,closeSync,renameSync,existsSync,readFileSync,unlinkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
export function putNew(p,bytes){const fd=openSync(p,'wx',0o600);try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}}
export function replace(p,value){const tmp=p+'.'+randomUUID()+'.tmp';putNew(tmp,JSON.stringify(value)+'\n');renameSync(tmp,p);}
export const read=p=>JSON.parse(readFileSync(p,'utf8'));
// SQLite provides a process-scoped lock. No stale file is deleted on restart.
// On power loss the OS releases the lock; the persisted operation records still decide recovery.
export function acquireLock(path){
 const db=new DatabaseSync(path);
 try{db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE;');}catch(e){db.close();throw e;}
 return ()=>{try{db.exec('ROLLBACK;');}finally{db.close();}};
}
export function once(p,value){const bytes=JSON.stringify(value)+'\n';if(existsSync(p)){if(readFileSync(p,'utf8')!==bytes)throw Error('record_mismatch');return;}putNew(p,bytes);}
