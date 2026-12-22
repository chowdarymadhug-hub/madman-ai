import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { db } from '../database/connection.js';
import { config } from '../config/env.js';

export function asyncRoute(handler) { return (req,res,next)=>Promise.resolve(handler(req,res,next)).catch(next); }
export function issueCsrf(req) { if(!req.session.csrfToken)req.session.csrfToken=randomBytes(32).toString('base64url'); return req.session.csrfToken; }
export function csrfProtection(req,res,next) {
  if(['GET','HEAD','OPTIONS'].includes(req.method))return next();
  const origin=req.get('origin');
  const expectedOrigin=config.isProduction?new URL(config.APP_BASE_URL).origin:`${req.protocol}://${req.get('host')}`;
  if(origin && origin!==expectedOrigin)return res.status(403).json({error:{code:'CSRF_ORIGIN',message:'Request origin rejected.'}});
  const sent=req.get('x-csrf-token'), expected=req.session?.csrfToken;
  if(!sent||!expected)return res.status(403).json({error:{code:'CSRF_INVALID',message:'Refresh the page and try again.'}});
  const sentBuffer=Buffer.from(sent),expectedBuffer=Buffer.from(expected);
  if(sentBuffer.length!==expectedBuffer.length||!timingSafeEqual(sentBuffer,expectedBuffer))return res.status(403).json({error:{code:'CSRF_INVALID',message:'Refresh the page and try again.'}});
  next();
}
export function audit(req,action,entityType,entityId=null,metadata={}) {
  const ip=req.ip||'';
  const ipHash=ip?createHash('sha256').update(`${process.env.AUDIT_IP_SALT||'local-audit'}:${ip}`).digest('hex'):null;
  db.prepare('INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,ip_hash,metadata_json) VALUES(?,?,?,?,?,?)')
    .run(req.user?.id||null,action,entityType,entityId,ipHash,JSON.stringify(metadata));
}
export function notFound(req,res) { res.status(404).json({error:{code:'NOT_FOUND',message:'The requested resource was not found.'}}); }
export function errorHandler(err,req,res,next) {
  if(res.headersSent)return next(err);
  if(err?.name==='ZodError')return res.status(400).json({error:{code:'VALIDATION',message:'Some fields need attention.',details:err.issues.map(i=>({field:i.path.join('.'),message:i.message}))}});
  if(err?.code==='SQLITE_CONSTRAINT_UNIQUE')return res.status(409).json({error:{code:'CONFLICT',message:'A record with those details already exists.'}});
  if(err?.code==='SQLITE_CONSTRAINT_FOREIGNKEY')return res.status(400).json({error:{code:'INVALID_REFERENCE',message:'A linked record does not exist.'}});
  if(err?.code==='LIMIT_FILE_SIZE')return res.status(413).json({error:{code:'FILE_TOO_LARGE',message:'The uploaded file exceeds the allowed size.'}});
  if(err?.code==='LIMIT_UNEXPECTED_FILE')return res.status(400).json({error:{code:'FILE_FIELD',message:'Unexpected file field.'}});
  if(err?.name==='MulterError')return res.status(400).json({error:{code:'UPLOAD_INVALID',message:err.message}});
  if(!req.app.get('env')||req.app.get('env')==='development')console.error(err);
  const status=Number.isInteger(err.statusCode)?err.statusCode:500;
  const message=status>=500&&req.app.get('env')==='production'?'An unexpected error occurred.':(err.message||'Request failed.');
  res.status(status).json({error:{code:err.code||'INTERNAL_ERROR',message}});
}
