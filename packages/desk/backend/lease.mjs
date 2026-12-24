// 仅合作进程。控制目录受信、固定，使用独立 SQLite 文件，绝不锁住作品库的提交。
import {DatabaseSync} from 'node:sqlite'
import path from 'node:path'
import fs from 'node:fs'
import {randomUUID} from 'node:crypto'
const name=control=>path.join(control,'writer.sqlite')
export function provisionLease(control){
  const file=name(control)
  const temp=file+'.'+randomUUID()+'.tmp'
  fs.closeSync(fs.openSync(temp,'wx',0o600))
  try{
    const db=new DatabaseSync(temp)
    try{db.exec('PRAGMA synchronous=FULL;BEGIN;CREATE TABLE writer(marker INTEGER PRIMARY KEY); INSERT INTO writer VALUES(1);COMMIT')}
    finally{db.close()}
    // 同目录独占发布，已有文件一律保留，不在线修复或替换锁。
    fs.linkSync(temp,file)
  }finally{fs.unlinkSync(temp)}
}
export function acquire(control){
  const file=name(control)
  if(!path.isAbsolute(control)||!fs.lstatSync(file).isFile())throw Error('unavailable')
  const db=new DatabaseSync(file,{allowExtension:false})
  let held=false
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; BEGIN IMMEDIATE')
    if(db.prepare('SELECT marker FROM writer').get()?.marker!==1)throw Error()
    held=true
  }catch(cause){
    db.close()
    const error=Error('unavailable')
    // 只有 SQLITE_BUSY 能说明锁被占用，损坏的锁文件不能这样报。
    if(cause.errcode===5)error.code='DESK_BUSY'
    throw error
  }
  return Object.freeze({
    active:()=>held&&db.isTransaction,
    release(){
      if(!held)return
      held=false
      try{db.exec('ROLLBACK')}finally{db.close()}
    }
  })
}
