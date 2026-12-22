import fs from 'node:fs/promises';
import path from 'node:path';
import Database from 'better-sqlite3';
import { db } from '../database/connection.js';
import { config } from '../config/env.js';

export async function createDatabaseBackup(){
  await fs.mkdir(config.backupDir,{recursive:true});
  const stamp=new Date().toISOString().replaceAll(':','-').replaceAll('.','-');
  const filename=`madman-${stamp}.sqlite`,target=path.join(config.backupDir,filename),partial=`${target}.partial`;
  await db.backup(partial);
  const check=new Database(partial);
  const integrity=check.pragma('integrity_check',{simple:true});check.close();
  if(integrity!=='ok'){await fs.rm(partial,{force:true});throw new Error('Backup integrity check failed.');}
  await fs.rename(partial,target);
  const retentionMs=30*24*60*60*1000,cutoff=Date.now()-retentionMs;
  for(const entry of await fs.readdir(config.backupDir,{withFileTypes:true})){
    if(!entry.isFile()||!/^madman-.*\.sqlite$/.test(entry.name))continue;
    const full=path.join(config.backupDir,entry.name),stat=await fs.stat(full);
    if(stat.mtimeMs<cutoff)await fs.rm(full,{force:true});
  }
  return {filename,path:target,createdAt:new Date().toISOString(),integrity};
}
