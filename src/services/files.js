import multer from 'multer';
import { fileTypeFromBuffer } from 'file-type';
import { createHash,randomUUID } from 'node:crypto';
import path from 'node:path';
import { db } from '../database/connection.js';
import { config } from '../config/env.js';
import { putPrivateObject } from '../storage/provider.js';
import { can } from '../middleware/auth.js';

export const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:config.maxUploadBytes,files:1},fileFilter:(_req,file,cb)=>{
  const ext=path.extname(file.originalname).toLowerCase();
  const permitted=['.pdf','.ppt','.pptx','.doc','.docx','.txt','.csv','.py','.sql','.zip','.png','.jpg','.jpeg','.webp','.mp4','.webm'];
  cb(permitted.includes(ext)?null:new Error('File type is not allowed.'),permitted.includes(ext));
}});

const sets={
  resume:new Set(['.pdf']),profile:new Set(['.jpg','.jpeg','.png','.webp']),
  invoice:new Set(['.pdf']),certificate:new Set(['.pdf']),
  course_material:new Set(['.pdf','.ppt','.pptx','.txt','.csv','.py','.sql','.zip','.png','.jpg','.jpeg','.webp','.mp4','.webm']),
  assignment:new Set(['.pdf','.ppt','.pptx','.txt','.csv','.py','.sql','.zip','.png','.jpg','.jpeg','.webp']),
  other:new Set(['.pdf','.txt','.csv','.zip','.png','.jpg','.jpeg','.webp'])
};
const mimeByExtension={'.pdf':'application/pdf','.ppt':'application/vnd.ms-powerpoint','.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation','.doc':'application/msword','.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','.txt':'text/plain','.csv':'text/csv','.py':'text/x-python','.sql':'text/plain','.zip':'application/zip','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'};
Object.assign(mimeByExtension,{'.mp4':'video/mp4','.webm':'video/webm'});
function isPrintableText(buffer){if(buffer.includes(0))return false;try{new TextDecoder('utf-8',{fatal:true}).decode(buffer);return true}catch{return false}}
export async function saveUploadedFile(file,user,purpose){
  if(!sets[purpose])throw new Error('Invalid file purpose.');
  if(purpose==='resume'&&file.size>1024*1024)throw new Error('Resume files must be 1 MB or smaller.');
  const ext=path.extname(file.originalname).toLowerCase();
  if(!sets[purpose].has(ext))throw new Error('This file type is not allowed for the selected purpose.');
  const detected=await fileTypeFromBuffer(file.buffer);
  const textBased=['.txt','.csv','.py','.sql'].includes(ext);
  if(textBased&&!isPrintableText(file.buffer))throw new Error('Text file contents are invalid.');
  if(!textBased){
    const expected=mimeByExtension[ext];
    const matches=detected?.mime===expected || (['.pptx','.docx','.zip'].includes(ext)&&detected?.mime==='application/zip') || (['.ppt','.doc'].includes(ext)&&detected?.mime==='application/x-cfb');
    if(!matches)throw new Error('File content does not match its extension.');
  }
  const id=randomUUID(),storageKey=`${purpose}/${id}${ext}`,hash=createHash('sha256').update(file.buffer).digest('hex'),mime=mimeByExtension[ext];
  await putPrivateObject(storageKey,file.buffer,mime);
  const originalName=path.basename(String(file.originalname||'upload')).replace(/[\r\n"\\/]/g,'_').slice(0,180)||'upload';
  db.prepare(`INSERT INTO uploaded_files(id,owner_id,storage_key,original_name,mime_type,size_bytes,purpose,checksum_sha256) VALUES(?,?,?,?,?,?,?,?)`).run(id,user.id,storageKey,originalName,mime,file.size,purpose,hash);
  return {id,originalName,mimeType:mime,sizeBytes:file.size,purpose};
}

export function userCanReadFile(user,fileId){
  const file=db.prepare("SELECT * FROM uploaded_files WHERE id=? AND status='Available'").get(fileId);
  if(!file)return null;
  if(file.owner_id===user.id||user.isOwnerAdmin)return file;
  if(user.role==='admin'){
    if(file.purpose==='resume'){
      const student=db.prepare('SELECT branch_id FROM students WHERE user_id=?').get(file.owner_id);
      if(student&&can(user,'students.read',student.branch_id))return file;
    }
    if(file.purpose==='assignment'){
      const batch=db.prepare('SELECT b.branch_id FROM assignment_submissions s JOIN assignments a ON a.id=s.assignment_id JOIN batches b ON b.id=a.batch_id WHERE s.file_id=?').get(fileId);
      if(batch&&can(user,'assignments.manage',batch.branch_id))return file;
    }
    if(file.purpose==='course_material'&&can(user,'courses.manage'))return file;
  }
  if(user.role==='student'){
    const yes=db.prepare(`SELECT 1 FROM learning_materials lm JOIN authorized_enrollments e ON e.course_id=lm.course_id JOIN students s ON s.id=e.student_id WHERE lm.file_id=? AND s.user_id=? AND e.status IN ('Active','Completed') AND COALESCE(json_extract((SELECT features_json FROM student_portal_controls WHERE student_id=s.id),'$.courses'),1)<>0
      UNION SELECT 1 FROM assignment_submissions a JOIN students s ON s.id=a.student_id WHERE a.file_id=? AND s.user_id=? LIMIT 1`).get(fileId,user.id,fileId,user.id);
    if(yes)return file;
  }
  if(user.role==='trainer'){
    if(file.purpose==='resume'&&db.prepare(`SELECT 1 FROM students s JOIN batch_students bs ON bs.student_id=s.id
      JOIN batches b ON b.id=bs.batch_id JOIN trainers t ON t.id=b.trainer_id
      WHERE s.user_id=? AND t.user_id=? AND t.active=1 AND b.status='Active' AND bs.status='Active'`).get(file.owner_id,user.id))return file;
    const yes=db.prepare(`SELECT 1 FROM learning_materials lm JOIN batches b ON b.course_id=lm.course_id JOIN trainers t ON t.id=b.trainer_id WHERE lm.file_id=? AND t.user_id=? AND t.active=1 AND b.status='Active'
      UNION SELECT 1 FROM assignment_submissions a JOIN assignments x ON x.id=a.assignment_id JOIN batches b ON b.id=x.batch_id JOIN trainers t ON t.id=b.trainer_id WHERE a.file_id=? AND t.user_id=? AND t.active=1 AND b.status='Active' LIMIT 1`).get(fileId,user.id,fileId,user.id);
    if(yes)return file;
  }
  return null;
}
export async function readUploadedFile(file){return import('../storage/provider.js').then(m=>m.getPrivateObject(file.storage_key))}
