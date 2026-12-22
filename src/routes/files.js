import { Router } from 'express';
import { db } from '../database/connection.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncRoute,audit } from '../middleware/http.js';
import { upload,saveUploadedFile,userCanReadFile,readUploadedFile } from '../services/files.js';
import { deletePrivateObject } from '../storage/provider.js';

const router=Router();router.use(requireAuth);
const purposeAllowed={admin:new Set(['resume','profile','course_material','assignment','invoice','certificate','other']),trainer:new Set(['profile','course_material','assignment','other']),student:new Set(['resume','profile','assignment']),employee_support:new Set(['profile','other'])};
router.post('/',upload.single('file'),asyncRoute(async(req,res)=>{
  if(!req.file)return res.status(400).json({error:{code:'FILE_REQUIRED',message:'Choose a file to upload.'}});
  const purpose=String(req.body.purpose||'other');if(!purposeAllowed[req.user.role]?.has(purpose))return res.status(403).json({error:{code:'FILE_PURPOSE_FORBIDDEN',message:'This account cannot upload that file type.'}});
  try{const file=await saveUploadedFile(req.file,req.user,purpose);audit(req,'upload','file',file.id,{purpose,mimeType:file.mimeType,sizeBytes:file.sizeBytes});res.status(201).json({file})}
  catch(error){if(error.message==='File type is not allowed.'||error.message==='This file type is not allowed for the selected purpose.'||error.message==='File content does not match its extension.'||error.message==='Text file contents are invalid.'||error.message==='Resume files must be 1 MB or smaller.')return res.status(400).json({error:{code:'FILE_INVALID',message:error.message}});throw error}
}));
router.get('/:id/stream',asyncRoute(async(req,res)=>{
  const file=userCanReadFile(req.user,req.params.id);
  if(!file||file.purpose!=='course_material'||!['video/mp4','video/webm'].includes(file.mime_type))return res.sendStatus(404);
  const data=await readUploadedFile(file),size=data.length;
  res.set({'Content-Type':file.mime_type,'Accept-Ranges':'bytes','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Disposition':'inline'});
  const range=req.headers.range;
  if(!range)return res.send(data);
  const match=/^bytes=(\d*)-(\d*)$/.exec(range);
  let start=match&&match[1]?Number(match[1]):NaN,end=match&&match[2]?Number(match[2]):size-1;
  if(match&&!match[1]&&match[2]){start=Math.max(0,size-Number(match[2]));end=size-1}
  if(!match||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start){
    return res.status(416).set('Content-Range','bytes */'+size).end();
  }
  end=Math.min(end,size-1);
  return res.status(206).set({'Content-Range':`bytes ${start}-${end}/${size}`,'Content-Length':String(end-start+1)}).send(data.subarray(start,end+1));
}));
router.get('/:id',asyncRoute(async(req,res)=>{
  const file=userCanReadFile(req.user,req.params.id);if(!file)return res.sendStatus(404);
  const data=await readUploadedFile(file);const filename=String(file.original_name).replace(/[\r\n"\\/]/g,'_');
  res.set('Content-Type',file.mime_type).set('Content-Length',String(file.size_bytes)).set('X-Content-Type-Options','nosniff').set('Cache-Control','private, no-store').set('Content-Disposition',`attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`).send(data);
}));
router.delete('/:id',asyncRoute(async(req,res)=>{
  const file=db.prepare('SELECT id,owner_id AS ownerId,storage_key AS storageKey,status FROM uploaded_files WHERE id=?').get(req.params.id);
  if(!file||file.ownerId!==req.user.id&&!req.user.isOwnerAdmin)return res.sendStatus(404);
  await deletePrivateObject(file.storageKey);db.prepare("UPDATE uploaded_files SET status='Deleted' WHERE id=?").run(file.id);audit(req,'delete','file',file.id);res.json({ok:true});
}));
export default router;
