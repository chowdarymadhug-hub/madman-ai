import { Router } from 'express';
import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { db,inTransaction } from '../database/connection.js';
import { config } from '../config/env.js';
import { can,canAny,requireAuth,requirePermission,userBranchIds } from '../middleware/auth.js';
import { asyncRoute,audit } from '../middleware/http.js';
import { sendConfiguredEmail,emailEnabled } from '../services/email.js';
import { notifyUser } from '../services/notifications.js';
import { reference,schemas,zodParse } from '../services/validators.js';
import { invoicePdf,certificatePdf } from '../services/documents.js';
import { getPrivateObject } from '../storage/provider.js';
import { readUploadedFile } from '../services/files.js';
import { createDatabaseBackup } from '../services/backups.js';

const router=Router();
router.use(requireAuth);
const digest=s=>createHash('sha256').update(s).digest('hex');
const json=(res,data,status=200)=>res.status(status).json(data);
const deny=(res,code='FORBIDDEN')=>res.status(403).json({error:{code,message:'You do not have permission for this action.'}});
const branchFilter=(user,permission,rows,key='branchId')=>{const ids=userBranchIds(user,permission);return ids===null?rows:rows.filter(r=>ids.includes(r[key]))};
function branchScope(user,permission,branchId){return can(user,permission,branchId)}
function requireBranchScope(user,permission,branchId){if(!branchScope(user,permission,branchId))throw Object.assign(new Error('Branch access denied.'),{statusCode:403,code:'FORBIDDEN'})}
function queryBranchScope(user,permission,alias='branch_id'){
  const ids=userBranchIds(user,permission);
  return ids===null?{sql:'',params:[]}:ids.length?{sql:` AND ${alias} IN (${ids.map(()=>'?').join(',')})`,params:ids}:{sql:' AND 1=0',params:[]};
}
const roleId=code=>db.prepare('SELECT id FROM roles WHERE code=?').get(code)?.id;
const ownerOnly=(req,res,next)=>req.user.isOwnerAdmin?next():deny(res);
const auditSafe=(req,action,type,id,meta={})=>{try{audit(req,action,type,id,meta)}catch(error){console.error('Audit write failed:',error.message)}};
const ms=(n,currency='INR')=>new Intl.NumberFormat('en-IN',{style:'currency',currency,maximumFractionDigits:2}).format(n/100);

router.get('/dashboard',asyncRoute(async(req,res)=>{
  if(!canAny(req.user,'admin.dashboard'))return deny(res);
  const scope=queryBranchScope(req.user,'reports.read','branch_id');
  const q=(sql,...values)=>db.prepare(sql).get(...values)?.n||0;
  const stats={
    enquiries:q(`SELECT COUNT(*) n FROM course_enquiries WHERE 1=1 ${scope.sql}`,...scope.params),
    newAdmissions:q(`SELECT COUNT(*) n FROM admission_applications WHERE status IN ('Submitted','Counselling') ${scope.sql}`,...scope.params),
    students:q(`SELECT COUNT(DISTINCT s.id) n FROM students s WHERE 1=1${scope.sql.replaceAll('branch_id','s.branch_id')}`,...scope.params),
    trainers:q(`SELECT COUNT(*) n FROM trainers t JOIN users u ON u.id=t.user_id WHERE t.active=1 AND u.status='Active'${scope.sql.replaceAll('branch_id','u.branch_id')}`,...scope.params),
    activeBatches:q(`SELECT COUNT(*) n FROM batches WHERE status='Active' ${scope.sql}`,...scope.params),
    activeCourses:q("SELECT COUNT(*) n FROM courses WHERE status='Published'"),
    openTickets:q(`SELECT COUNT(*) n FROM support_tickets WHERE status IN ('Open','In Progress','Waiting for User') ${scope.sql}`,...scope.params),
    pendingPayments:q(`SELECT COUNT(*) n FROM payments WHERE status='Pending' ${scope.sql.replaceAll('branch_id','(SELECT branch_id FROM students WHERE students.id=payments.student_id)')}`,...scope.params),
    revenueMinor:q(`SELECT COALESCE(SUM(amount_minor),0) n FROM payments WHERE status='Paid' ${scope.sql.replaceAll('branch_id','(SELECT branch_id FROM students WHERE students.id=payments.student_id)')}`,...scope.params)
  };
  const byMonth=db.prepare(`SELECT substr(p.paid_at,1,7) AS month,SUM(p.amount_minor) AS amountMinor FROM payments p JOIN students s ON s.id=p.student_id WHERE p.status='Paid' AND p.paid_at>=date('now','-11 months') ${scope.sql.replaceAll('branch_id','s.branch_id')} GROUP BY substr(p.paid_at,1,7) ORDER BY month`).all(...scope.params);
  res.json({stats:{...stats,revenue:ms(stats.revenueMinor)},revenueByMonth:byMonth});
}));
router.get('/assessments',(req,res)=>{if(!canAny(req.user,'assessments.manage'))return deny(res);const scope=queryBranchScope(req.user,'courses.read','b.branch_id');const items=db.prepare(`SELECT a.id,a.title,a.category,a.duration_minutes AS durationMinutes,a.published,a.course_id AS courseId,c.name AS course,(SELECT COUNT(*) FROM assessment_questions q WHERE q.assessment_id=a.id) AS questionCount FROM assessments a LEFT JOIN courses c ON c.id=a.course_id LEFT JOIN batches b ON b.course_id=a.course_id WHERE 1=1 ${scope.sql.replaceAll('b.branch_id','b.branch_id')} GROUP BY a.id ORDER BY a.created_at DESC LIMIT 500`).all(...scope.params);res.json({items})});
router.post('/assessments',(req,res)=>{if(!canAny(req.user,'assessments.manage'))return deny(res);const title=String(req.body.title||'').trim(),category=String(req.body.category||''),duration=Number(req.body.durationMinutes),courseId=req.body.courseId||null,questions=req.body.questions;if(title.length<2||title.length>180||!['Upcoming Test','Contest','Practice'].includes(category)||!Number.isInteger(duration)||duration<1||duration>360||!Array.isArray(questions)||questions.length<1||questions.length>100)return json(res,{error:{code:'VALIDATION',message:'Provide a title, test type, duration, and at least one question.'}},400);if(courseId&&!db.prepare("SELECT 1 FROM courses WHERE id=? AND status IN ('Published','Archived')").get(courseId))return json(res,{error:{code:'COURSE_INVALID',message:'Choose a course.'}},400);const id=randomUUID();db.transaction(()=>{db.prepare('INSERT INTO assessments(id,course_id,title,category,duration_minutes,published,created_by) VALUES(?,?,?,?,?,?,?)').run(id,courseId,title,category,duration,req.body.published?1:0,req.user.id);const add=db.prepare('INSERT INTO assessment_questions(id,assessment_id,prompt,question_type,choices_json,correct_answer,explanation,points,position) VALUES(?,?,?,?,?,?,?,?,?)');questions.forEach((q,i)=>{const prompt=String(q.prompt||'').trim(),answer=String(q.correctAnswer||'').trim(),type=q.questionType==='Coding'?'Coding':'MCQ',choices=Array.isArray(q.choices)?q.choices.map(String).slice(0,8):[];if(prompt.length<2||prompt.length>8000||!answer||answer.length>2000||type==='MCQ'&&(choices.length<2||!choices.includes(answer)))throw Object.assign(new Error('Each question needs a prompt and valid correct answer.'),{statusCode:400});add.run(randomUUID(),id,prompt,type,JSON.stringify(choices),answer,String(q.explanation||'').slice(0,3000),Math.min(100,Math.max(1,Number(q.points)||1)),i)})});auditSafe(req,'create','assessment',id,{category,questionCount:questions.length});res.status(201).json({id})});
router.get('/company-questions',(req,res)=>{if(!canAny(req.user,'assessments.manage'))return deny(res);res.json({items:db.prepare('SELECT id,company,technology,category,prompt,answer,explanation,created_at AS createdAt FROM company_questions ORDER BY created_at DESC LIMIT 500').all()})});
router.post('/company-questions',(req,res)=>{if(!canAny(req.user,'assessments.manage'))return deny(res);const d=req.body,company=String(d.company||'').trim(),technology=String(d.technology||'').trim(),category=String(d.category||''),prompt=String(d.prompt||'').trim(),answer=String(d.answer||'').trim(),explanation=String(d.explanation||'').trim();if(company.length<2||company.length>160||technology.length<2||technology.length>100||!['Technical','Coding','HR'].includes(category)||prompt.length<3||prompt.length>8000||answer.length>12000||explanation.length>5000)return json(res,{error:{code:'VALIDATION',message:'Check the company question fields.'}},400);const id=randomUUID();db.prepare('INSERT INTO company_questions(id,company,technology,category,prompt,answer,explanation,created_by) VALUES(?,?,?,?,?,?,?,?)').run(id,company,technology,category,prompt,answer,explanation,req.user.id);res.status(201).json({id})});

router.get('/users',asyncRoute(async(req,res)=>{
  if(!canAny(req.user,'users.manage'))return deny(res);
  const scope=queryBranchScope(req.user,'users.manage','u.branch_id');
  const items=db.prepare(`SELECT u.id,u.email,u.full_name AS fullName,u.phone,u.status,u.branch_id AS branchId,u.created_at AS createdAt,r.code AS role,r.label AS roleLabel,t.active AS trainerActive
    FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id LEFT JOIN trainers t ON t.user_id=u.id WHERE u.is_owner_admin=0 ${scope.sql} ORDER BY u.created_at DESC LIMIT 500`).all(...scope.params).map(x=>({...x,trainerActive:x.trainerActive==null?null:Boolean(x.trainerActive)}));
  res.json({items});
}));

router.post('/users/invite',asyncRoute(async(req,res)=>{
  if(!can(req.user,'users.manage'))return deny(res);
  const data=zodParse(schemas.invite,req.body);
  if(data.role==='admin'&&!req.user.isOwnerAdmin)return deny(res,'OWNER_ADMIN_REQUIRED');
  if(['trainer','employee_support'].includes(data.role)&&!data.branchId)return json(res,{error:{code:'BRANCH_REQUIRED',message:'Choose a training centre for this staff account.'}},400);
  if(data.branchId&&!db.prepare("SELECT 1 FROM branches WHERE id=? AND status='Active'").get(data.branchId))return json(res,{error:{code:'BRANCH_INVALID',message:'Choose an active training centre.'}},400);
  if(data.branchId)requireBranchScope(req.user,'users.manage',data.branchId);
  if(db.prepare('SELECT 1 FROM users WHERE email=? COLLATE NOCASE').get(data.email))return json(res,{error:{code:'EMAIL_EXISTS',message:'An account already uses this email.'}},409);
  const id=randomUUID(),token=randomBytes(32).toString('base64url'),expires=new Date(Date.now()+72*60*60*1000).toISOString();
  db.transaction(()=>{
    db.prepare(`INSERT INTO users(id,email,full_name,phone,status,password_reset_hash,password_reset_expires_at,branch_id)
      VALUES(?,?,?,?,'Invited',?,?,?)`).run(id,data.email,data.fullName,data.phone||null,digest(token),expires,data.branchId||null);
    db.prepare('INSERT INTO user_roles(user_id,role_id) VALUES(?,?)').run(id,roleId(data.role));
    db.prepare('INSERT INTO notification_preferences(user_id) VALUES(?)').run(id);
    if(data.role==='trainer')db.prepare('INSERT INTO trainers(id,user_id) VALUES(?,?)').run(randomUUID(),id);
    if(data.role==='admin'){
      const grant=db.prepare('INSERT INTO user_permissions(user_id,permission_id,branch_id,effect) VALUES(?,?,?,\'allow\')');
      for(const code of data.permissions){const p=db.prepare('SELECT id FROM permissions WHERE code=?').get(code);if(!p)throw Object.assign(new Error(`Unknown permission ${code}`),{statusCode:400});if(!req.user.isOwnerAdmin&&['users.manage','backups.manage','billing.manage'].includes(code))throw Object.assign(new Error('This permission can be assigned only by the owner Admin.'),{statusCode:403});grant.run(id,p.id,data.branchId||'*')}
    }
  })();
  const inviteUrl=`${config.APP_BASE_URL}/reset-password?invite=${encodeURIComponent(token)}`;
  let delivered=false;
  if(emailEnabled())try{await sendConfiguredEmail({to:data.email,subject:'Madman AI Technologies account invitation',text:`Set up your account: ${inviteUrl}`});delivered=true}catch(error){console.error('Invitation email delivery failed:',error.message)}
  auditSafe(req,'invite','user',id,{role:data.role,branchId:data.branchId||null});
  const response={ok:true,userId:id,delivered};if(config.NODE_ENV==='development'&&!delivered)response.developmentInvitationUrl=inviteUrl;
  res.status(201).json(response);
}));

router.post('/users/:id/resend-invitation',asyncRoute(async(req,res)=>{
  if(!can(req.user,'users.manage'))return deny(res);
  const target=db.prepare(`SELECT u.id,u.email,u.branch_id AS branchId,u.status,u.is_owner_admin AS owner,r.code AS role
    FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id WHERE u.id=?`).get(req.params.id);
  if(!target||target.owner||target.status!=='Invited')return json(res,{error:{code:'NOT_FOUND',message:'Pending invitation not found.'}},404);
  if(target.role==='admin'&&!req.user.isOwnerAdmin)return deny(res);
  requireBranchScope(req.user,'users.manage',target.branchId);
  const token=randomBytes(32).toString('base64url'),expires=new Date(Date.now()+72*3600*1000).toISOString();
  db.prepare('UPDATE users SET password_reset_hash=?,password_reset_expires_at=? WHERE id=?').run(digest(token),expires,target.id);
  const link=`${config.APP_BASE_URL}/reset-password?invite=${encodeURIComponent(token)}`;
  let delivered=false;
  if(emailEnabled())try{await sendConfiguredEmail({to:target.email,subject:'Madman AI Technologies account invitation',text:`Set up your account: ${link}`});delivered=true}catch(error){console.error('Invitation email delivery failed:',error.message)}
  auditSafe(req,'resend_invitation','user',target.id);
  const response={ok:true,delivered};if(config.NODE_ENV==='development'&&!delivered)response.developmentInvitationUrl=link;
  res.json(response);
}));

router.patch('/users/:id/status',asyncRoute(async(req,res)=>{
  if(!can(req.user,'users.manage'))return deny(res);
  const status=String(req.body.status||'');if(!['Active','Disabled'].includes(status))return json(res,{error:{code:'VALIDATION',message:'Choose Active or Disabled.'}},400);
  const target=db.prepare('SELECT id,branch_id AS branchId,is_owner_admin AS owner,status FROM users WHERE id=?').get(req.params.id);
  if(!target||target.owner)return json(res,{error:{code:'NOT_FOUND',message:'Account not found.'}},404);
  requireBranchScope(req.user,'users.manage',target.branchId);
  if(target.status==='Invited')return json(res,{error:{code:'INVITATION_PENDING',message:'The user must complete the invitation first.'}},409);
  db.prepare("UPDATE users SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(status,target.id);
  if(db.prepare("SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND r.code='trainer'").get(target.id))db.prepare('UPDATE trainers SET active=? WHERE user_id=?').run(status==='Active'?1:0,target.id);
  if(status==='Disabled')db.prepare("DELETE FROM sessions WHERE json_extract(sess,'$.userId')=?").run(target.id);
  auditSafe(req,'change_status','user',target.id,{status});res.json({ok:true});
}));

router.put('/users/:id/permissions',ownerOnly,asyncRoute(async(req,res)=>{
  const data=zodParse(schemas.permissionGrant,{...req.body,userId:req.params.id});
  const target=db.prepare('SELECT id,is_owner_admin FROM users WHERE id=?').get(data.userId);
  if(!target||target.is_owner_admin)return json(res,{error:{code:'NOT_FOUND',message:'Account not found.'}},404);
  db.transaction(()=>{
    db.prepare('DELETE FROM user_permissions WHERE user_id=?').run(data.userId);
    const insert=db.prepare('INSERT INTO user_permissions(user_id,permission_id,branch_id,effect) VALUES(?,?,?,?)');
    for(const item of data.permissions){const p=db.prepare('SELECT id FROM permissions WHERE code=?').get(item.code);if(!p)throw Object.assign(new Error('Permission code is invalid.'),{statusCode:400});if(item.branchId!=='*'&&!db.prepare('SELECT 1 FROM branches WHERE id=?').get(item.branchId))throw Object.assign(new Error('Branch does not exist.'),{statusCode:400});insert.run(data.userId,p.id,item.branchId,item.effect)}
  })();
  auditSafe(req,'replace_permissions','user',data.userId,{count:data.permissions.length});res.json({ok:true});
}));

router.get('/permissions',(req,res)=>{
  if(!req.user.isOwnerAdmin)return deny(res);
  res.json({permissions:db.prepare('SELECT code,description FROM permissions ORDER BY code').all(),roles:db.prepare('SELECT code,label FROM roles ORDER BY label').all()});
});

router.get('/courses',(req,res)=>{if(!canAny(req.user,'courses.read'))return deny(res);res.json({items:db.prepare(`SELECT c.id,c.slug,c.name,c.category_id AS categoryId,cc.name AS category,c.level,c.duration,c.short_description AS shortDescription,c.skills_json AS skills,c.fee_minor AS feeMinor,c.currency,c.status,c.updated_at AS updatedAt FROM courses c LEFT JOIN course_categories cc ON cc.id=c.category_id ORDER BY c.name`).all().map(x=>({...x,skills:JSON.parse(x.skills)}))})});
router.post('/courses',asyncRoute(async(req,res)=>{
  if(!can(req.user,'courses.manage'))return deny(res);
  const d=zodParse(schemas.course,req.body),id=randomUUID();
  db.prepare(`INSERT INTO courses(id,slug,name,category_id,level,duration,short_description,skills_json,fee_minor,currency,status,created_by)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,d.slug,d.name,d.categoryId||null,d.level,d.duration||null,d.shortDescription,JSON.stringify(d.skills),d.feeMinor??null,d.currency,d.status,req.user.id);
  auditSafe(req,'create','course',id);res.status(201).json({id});
}));
router.put('/courses/:id',asyncRoute(async(req,res)=>{
  if(!can(req.user,'courses.manage'))return deny(res);
  const d=zodParse(schemas.course,req.body);
  const result=db.prepare(`UPDATE courses SET slug=?,name=?,category_id=?,level=?,duration=?,short_description=?,skills_json=?,fee_minor=?,currency=?,status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(d.slug,d.name,d.categoryId||null,d.level,d.duration||null,d.shortDescription,JSON.stringify(d.skills),d.feeMinor??null,d.currency,d.status,req.params.id);
  if(!result.changes)return json(res,{error:{code:'NOT_FOUND',message:'Course not found.'}},404);
  auditSafe(req,'update','course',req.params.id);res.json({ok:true});
}));
router.delete('/courses/:id',asyncRoute(async(req,res)=>{
  if(!can(req.user,'courses.manage'))return deny(res);
  const result=db.prepare("UPDATE courses SET status='Archived',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(req.params.id);
  if(!result.changes)return json(res,{error:{code:'NOT_FOUND',message:'Course not found.'}},404);
  auditSafe(req,'archive','course',req.params.id);res.json({ok:true});
}));

router.post('/courses/:id/modules',asyncRoute(async(req,res)=>{
  if(!can(req.user,'lms.manage'))return deny(res);
  const title=String(req.body.title||'').trim(),position=Number(req.body.position||0),summary=String(req.body.summary||'').trim();
  if(title.length<2||title.length>180||!Number.isInteger(position)||position<0)return json(res,{error:{code:'VALIDATION',message:'Module title or order is invalid.'}},400);
  const id=randomUUID();db.prepare('INSERT INTO course_modules(id,course_id,title,summary,position) VALUES(?,?,?,?,?)').run(id,req.params.id,title,summary,id?position:0);res.status(201).json({id});
}));
router.post('/modules/:id/lessons',asyncRoute(async(req,res)=>{
  if(!can(req.user,'lms.manage'))return deny(res);
  const title=String(req.body.title||'').trim(),content=String(req.body.content||''),position=Number(req.body.position||0);
  if(title.length<2||title.length>180||content.length>20000||!Number.isInteger(position)||position<0)return json(res,{error:{code:'VALIDATION',message:'Lesson details are invalid.'}},400);
  const id=randomUUID();db.prepare('INSERT INTO lessons(id,module_id,title,content,duration_minutes,position,published) VALUES(?,?,?,?,?,?,?)').run(id,req.params.id,title,content,Number(req.body.durationMinutes)||null,position,req.body.published?1:0);res.status(201).json({id});
}));
router.post('/lessons/:id/materials',asyncRoute(async(req,res)=>{
  if(!can(req.user,'lms.manage'))return deny(res);
  const lesson=db.prepare('SELECT cm.course_id AS courseId FROM lessons l JOIN course_modules cm ON cm.id=l.module_id WHERE l.id=?').get(req.params.id);
  if(!lesson)return json(res,{error:{code:'NOT_FOUND',message:'Lesson not found.'}},404);
  const title=String(req.body.title||'').trim(),type=String(req.body.materialType||'other'),fileId=req.body.fileId||null,url=String(req.body.externalUrl||'');
  if(title.length<2||title.length>180||!['video','pdf','ppt','code','sql','python','link','other'].includes(type)||(!fileId&&!url))return json(res,{error:{code:'VALIDATION',message:'Material details are invalid.'}},400);
  if(fileId&&!db.prepare("SELECT 1 FROM uploaded_files WHERE id=? AND purpose='course_material' AND status='Available'").get(fileId))return json(res,{error:{code:'FILE_NOT_FOUND',message:'Course material file was not found.'}},404);
  if(url&&!/^https:\/\//i.test(url))return json(res,{error:{code:'VALIDATION',message:'External learning links must use HTTPS.'}},400);
  const id=randomUUID();db.prepare('INSERT INTO learning_materials(id,lesson_id,course_id,file_id,title,material_type,external_url,created_by) VALUES(?,?,?,?,?,?,?,?)').run(id,req.params.id,lesson.courseId,fileId,title,type,url||null,req.user.id);res.status(201).json({id});
}));

router.get('/branches',(req,res)=>{
  if(!canAny(req.user,'branches.read'))return deny(res);
  const scope=queryBranchScope(req.user,'branches.read','id');
  const items=db.prepare(`SELECT id,code AS branchCode,name AS branchName,address,city,state,pincode,phone,email,manager_name AS manager,latitude,longitude,modes_json AS modes,status,created_at AS createdAt FROM branches WHERE 1=1 ${scope.sql} ORDER BY city,name`).all(...scope.params).map(x=>({...x,modes:JSON.parse(x.modes)}));
  res.json({items});
});
router.post('/branches',asyncRoute(async(req,res)=>{
  if(!can(req.user,'branches.manage'))return deny(res);
  const d=zodParse(schemas.branch,req.body),id=randomUUID();
  db.prepare(`INSERT INTO branches(id,code,name,address,city,state,pincode,phone,email,manager_name,latitude,longitude,modes_json,status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id,d.code,d.name,d.address,d.city,d.state,d.pincode||null,d.phone||null,d.email||null,d.managerName||null,d.latitude??null,d.longitude??null,JSON.stringify(d.modes),d.status);
  auditSafe(req,'create','branch',id);res.status(201).json({id});
}));
router.put('/branches/:id',asyncRoute(async(req,res)=>{
  if(!can(req.user,'branches.manage',req.params.id))return deny(res);
  const d=zodParse(schemas.branch,req.body);
  const result=db.prepare(`UPDATE branches SET code=?,name=?,address=?,city=?,state=?,pincode=?,phone=?,email=?,manager_name=?,latitude=?,longitude=?,modes_json=?,status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`)
    .run(d.code,d.name,d.address,d.city,d.state,d.pincode||null,d.phone||null,d.email||null,d.managerName||null,d.latitude??null,d.longitude??null,JSON.stringify(d.modes),d.status,req.params.id);
  if(!result.changes)return json(res,{error:{code:'NOT_FOUND',message:'Branch not found.'}},404);
  auditSafe(req,'update','branch',req.params.id);res.json({ok:true});
}));
router.patch('/branches/:id/status',(req,res)=>{
  if(!can(req.user,'branches.manage',req.params.id))return deny(res);
  const status=req.body.status;if(!['Active','Inactive'].includes(status))return json(res,{error:{code:'VALIDATION',message:'Choose Active or Inactive.'}},400);
  const result=db.prepare(`UPDATE branches SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(status,req.params.id);
  if(!result.changes)return json(res,{error:{code:'NOT_FOUND',message:'Branch not found.'}},404);
  auditSafe(req,'change_status','branch',req.params.id,{status});res.json({ok:true});
});

router.get('/students',(req,res)=>{
  if(!canAny(req.user,'students.read'))return deny(res);
  const scope=queryBranchScope(req.user,'students.read','s.branch_id');
  const items=db.prepare(`SELECT s.id,s.branch_id AS branchId,s.qualification,s.passout_year AS passoutYear,u.full_name AS fullName,u.email,u.phone,u.status,b.name AS branchName
    FROM students s JOIN users u ON u.id=s.user_id LEFT JOIN branches b ON b.id=s.branch_id WHERE 1=1 ${scope.sql} ORDER BY u.full_name LIMIT 1000`).all(...scope.params);
  res.json({items});
});
router.get('/admissions',(req,res)=>{
  if(!canAny(req.user,'admissions.read'))return deny(res);
  const scope=queryBranchScope(req.user,'admissions.read','branch_id');
  const items=db.prepare(`SELECT a.id,a.reference,a.full_name AS fullName,a.email,a.phone,a.qualification,a.course_id AS courseId,a.course_name AS courseName,a.branch_id AS branchId,b.name AS branchName,a.mode,a.notes,a.status,a.created_at AS createdAt FROM admission_applications a LEFT JOIN branches b ON b.id=a.branch_id WHERE 1=1 ${scope.sql} ORDER BY a.created_at DESC LIMIT 1000`).all(...scope.params);
  res.json({items});
});
router.get('/enquiries',(req,res)=>{
  if(!canAny(req.user,'admissions.read'))return deny(res);
  const courseScope=queryBranchScope(req.user,'admissions.read','e.branch_id'),contactScope=queryBranchScope(req.user,'admissions.read','c.branch_id');
  const courseEnquiries=db.prepare(`SELECT e.id,e.reference,e.full_name AS fullName,e.email,e.phone,e.course_name AS courseName,e.mode,e.branch_id AS branchId,e.message,e.status,e.created_at AS createdAt,'Course enquiry' AS requestType FROM course_enquiries e WHERE 1=1 ${courseScope.sql} ORDER BY e.created_at DESC LIMIT 1000`).all(...courseScope.params);
  const contactRequests=db.prepare(`SELECT c.id,c.reference,c.full_name AS fullName,c.email,c.phone,c.service,c.branch_id AS branchId,c.message,c.status,c.created_at AS createdAt,'Contact request' AS requestType FROM contact_submissions c WHERE 1=1 ${contactScope.sql} ORDER BY c.created_at DESC LIMIT 1000`).all(...contactScope.params);
  res.json({courseEnquiries,contactRequests});
});
router.patch('/enquiries/:type/:id/status',(req,res)=>{
  if(!can(req.user,'admissions.manage'))return deny(res);
  const {type,id}=req.params,status=String(req.body.status||'');
  if(type==='course'){
    if(!['New','Contacted','Counselling','Converted','Closed'].includes(status))return json(res,{error:{code:'VALIDATION',message:'Course enquiry status is invalid.'}},400);
    const row=db.prepare('SELECT branch_id AS branchId FROM course_enquiries WHERE id=?').get(id);if(!row)return json(res,{error:{code:'NOT_FOUND',message:'Enquiry not found.'}},404);requireBranchScope(req.user,'admissions.manage',row.branchId);
    db.prepare("UPDATE course_enquiries SET status=?,assigned_to=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(status,req.user.id,id);
  }else if(type==='contact'){
    if(!['New','Contacted','Resolved','Closed'].includes(status))return json(res,{error:{code:'VALIDATION',message:'Contact request status is invalid.'}},400);
    const row=db.prepare('SELECT branch_id AS branchId FROM contact_submissions WHERE id=?').get(id);if(!row)return json(res,{error:{code:'NOT_FOUND',message:'Contact request not found.'}},404);requireBranchScope(req.user,'admissions.manage',row.branchId);
    db.prepare('UPDATE contact_submissions SET status=? WHERE id=?').run(status,id);
  }else return json(res,{error:{code:'VALIDATION',message:'Unknown enquiry type.'}},400);
  auditSafe(req,'change_status',`${type}_enquiry`,id,{status});res.json({ok:true});
});
router.patch('/admissions/:id/status',(req,res)=>{
  if(!can(req.user,'admissions.manage'))return deny(res);
  const status=req.body.status;if(!['Submitted','Counselling','Waitlisted','Rejected'].includes(status))return json(res,{error:{code:'VALIDATION',message:'Use the approval action to register an applicant.'}},400);
  const row=db.prepare('SELECT branch_id AS branchId FROM admission_applications WHERE id=?').get(req.params.id);if(!row)return json(res,{error:{code:'NOT_FOUND',message:'Application not found.'}},404);requireBranchScope(req.user,'admissions.manage',row.branchId);
  db.prepare(`UPDATE admission_applications SET status=?,assigned_to=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(status,req.user.id,req.params.id);auditSafe(req,'change_status','admission',req.params.id,{status});res.json({ok:true});
});
router.post('/admissions/:id/approve',asyncRoute(async(req,res)=>{
  if(!can(req.user,'admissions.manage'))return deny(res);
  const application=db.prepare('SELECT * FROM admission_applications WHERE id=?').get(req.params.id);if(!application)return json(res,{error:{code:'NOT_FOUND',message:'Application not found.'}},404);requireBranchScope(req.user,'admissions.manage',application.branch_id);
  if(!application.course_id)return json(res,{error:{code:'COURSE_REQUIRED',message:'Select a course before approving this applicant.'}},400);
  const existing=db.prepare('SELECT u.id,u.status,ur.role_id FROM users u LEFT JOIN user_roles ur ON ur.user_id=u.id WHERE u.email=? COLLATE NOCASE').get(application.email);
  if(existing&&db.prepare("SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND r.code='student'").get(existing.id)===undefined)return json(res,{error:{code:'EMAIL_EXISTS',message:'This email already belongs to a different account type.'}},409);
  const token=existing?null:randomBytes(32).toString('base64url'),userId=existing?.id||randomUUID(),studentId=db.prepare('SELECT id FROM students WHERE user_id=?').get(userId)?.id||randomUUID();
  const passwordHash=existing?.status==='Active'?null:null;
  db.transaction(()=>{
    if(!existing){
      db.prepare(`INSERT INTO users(id,email,full_name,phone,status,password_reset_hash,password_reset_expires_at,branch_id) VALUES(?,?,?,?,'Invited',?,?,?)`)
        .run(userId,application.email,application.full_name,application.phone,digest(token),new Date(Date.now()+72*3600e3).toISOString(),application.branch_id);
      db.prepare("INSERT INTO user_roles(user_id,role_id) VALUES(?,?)").run(userId,roleId('student'));
      db.prepare('INSERT INTO notification_preferences(user_id) VALUES(?)').run(userId);
    }
    if(!db.prepare('SELECT 1 FROM students WHERE user_id=?').get(userId))db.prepare('INSERT INTO students(id,user_id,branch_id,qualification) VALUES(?,?,?,?)').run(studentId,userId,application.branch_id,application.qualification);
    db.prepare('INSERT OR IGNORE INTO enrollments(id,student_id,course_id,status) VALUES(?,?,?,?)').run(randomUUID(),studentId,application.course_id,'Pending');
    db.prepare(`UPDATE admission_applications SET status='Registered',student_user_id=?,assigned_to=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(userId,req.user.id,application.id);
    if(req.body.batchId){const batch=db.prepare('SELECT id,branch_id,course_id,capacity,status FROM batches WHERE id=?').get(req.body.batchId);if(!batch||batch.branch_id!==application.branch_id||batch.course_id!==application.course_id||!['Published','Active'].includes(batch.status))throw Object.assign(new Error('Selected batch does not match this application.'),{statusCode:400});if(db.prepare('SELECT COUNT(*) n FROM batch_students WHERE batch_id=? AND status=\'Active\'').get(batch.id).n>=batch.capacity)throw Object.assign(new Error('Batch capacity has been reached.'),{statusCode:409});db.prepare('INSERT OR IGNORE INTO batch_students(batch_id,student_id) VALUES(?,?)').run(batch.id,studentId);db.prepare('UPDATE enrollments SET batch_id=?,status=\'Active\' WHERE student_id=? AND course_id=?').run(batch.id,studentId,application.course_id)}
  })();
  let inviteUrl;
  if(token){inviteUrl=`${config.APP_BASE_URL}/reset-password?invite=${encodeURIComponent(token)}`;if(emailEnabled())try{await sendConfiguredEmail({to:application.email,subject:'Your Madman AI Technologies student account',text:`Your admission is approved. Set a password: ${inviteUrl}`})}catch(error){console.error('Student invitation email failed:',error.message)}}
  if(existing?.status==='Active')await notifyUser(userId,{category:'admissions',title:'Admission approved',body:`Your admission application ${application.reference} was approved.`});
  auditSafe(req,'approve','admission',application.id,{userId,studentId});
  const result={ok:true,userId,studentId};if(token&&config.NODE_ENV==='development'&&!emailEnabled())result.developmentInvitationUrl=inviteUrl;
  res.status(201).json(result);
}));

router.get('/batches',(req,res)=>{
  if(!canAny(req.user,'batches.manage'))return deny(res);
  const scope=queryBranchScope(req.user,'batches.manage','b.branch_id');
  res.json({items:db.prepare(`SELECT b.id,b.name,b.branch_id AS branchId,br.name AS branchName,b.course_id AS courseId,c.name AS course,b.trainer_id AS trainerId,u.full_name AS trainer,b.classroom_id AS classroomId,cr.name AS classroom,b.mode,b.capacity,b.start_date AS startDate,b.end_date AS endDate,b.status FROM batches b JOIN branches br ON br.id=b.branch_id JOIN courses c ON c.id=b.course_id LEFT JOIN trainers t ON t.id=b.trainer_id LEFT JOIN users u ON u.id=t.user_id LEFT JOIN classrooms cr ON cr.id=b.classroom_id WHERE 1=1 ${scope.sql} ORDER BY b.start_date DESC`).all(...scope.params)});
});
router.get('/batches/options',(req,res)=>{
  if(!canAny(req.user,'batches.manage'))return deny(res);
  const branchScope=queryBranchScope(req.user,'batches.manage','id'),studentScope=queryBranchScope(req.user,'batches.manage','s.branch_id');
  const branches=db.prepare(`SELECT id,name,city FROM branches WHERE status='Active' ${branchScope.sql} ORDER BY city,name`).all(...branchScope.params);
  const courses=db.prepare("SELECT id,name FROM courses WHERE status='Published' ORDER BY name").all();
  const trainers=db.prepare(`SELECT t.id,u.full_name AS fullName,u.branch_id AS branchId FROM trainers t JOIN users u ON u.id=t.user_id WHERE t.active=1 AND u.status='Active' ${queryBranchScope(req.user,'batches.manage','u.branch_id').sql} ORDER BY u.full_name`).all(...queryBranchScope(req.user,'batches.manage','u.branch_id').params);
  const students=db.prepare(`SELECT s.id,u.full_name AS fullName,u.email,s.branch_id AS branchId FROM students s JOIN users u ON u.id=s.user_id WHERE u.status='Active' ${studentScope.sql} ORDER BY u.full_name`).all(...studentScope.params);
  res.json({branches,courses,trainers,students});
});
router.get('/class-requests',(req,res)=>{if(!canAny(req.user,'batches.manage'))return deny(res);const scope=queryBranchScope(req.user,'batches.manage','r.branch_id');const items=db.prepare(`SELECT r.id,r.status,r.mode,r.preferred_schedule AS preferredSchedule,r.preferred_date AS preferredDate,r.note,r.created_at AS createdAt,s.id AS studentId,u.full_name AS studentName,u.email,u.phone,c.name AS course,br.name AS branch FROM student_class_requests r JOIN students s ON s.id=r.student_id JOIN users u ON u.id=s.user_id LEFT JOIN courses c ON c.id=r.course_id LEFT JOIN branches br ON br.id=r.branch_id WHERE 1=1 ${scope.sql} ORDER BY r.created_at DESC LIMIT 1000`).all(...scope.params);res.json({items})});
router.patch('/class-requests/:id',(req,res)=>{if(!can(req.user,'batches.manage'))return deny(res);const request=db.prepare('SELECT branch_id AS branchId,status FROM student_class_requests WHERE id=?').get(req.params.id);if(!request)return json(res,{error:{code:'NOT_FOUND',message:'Class request not found.'}},404);requireBranchScope(req.user,'batches.manage',request.branchId);const status=req.body.status;if(!['Pending','Contacted','Scheduled','Declined'].includes(status))return json(res,{error:{code:'VALIDATION',message:'Class request status is invalid.'}},400);db.prepare('UPDATE student_class_requests SET status=? WHERE id=?').run(status,req.params.id);auditSafe(req,'change_status','student_class_request',req.params.id,{status});res.json({ok:true})});
router.get('/student-activity',(req,res)=>{if(!canAny(req.user,'students.read'))return deny(res);const scope=queryBranchScope(req.user,'students.read','s.branch_id');const feedback=db.prepare(`SELECT f.id,f.rating,f.message,f.status,f.created_at AS createdAt,u.full_name AS studentName,u.email,c.name AS course FROM student_feedback f JOIN students s ON s.id=f.student_id JOIN users u ON u.id=s.user_id LEFT JOIN courses c ON c.id=f.course_id WHERE 1=1 ${scope.sql} ORDER BY f.created_at DESC LIMIT 1000`).all(...scope.params);const referrals=db.prepare(`SELECT r.id,r.friend_name AS friendName,r.friend_email AS friendEmail,r.friend_phone AS friendPhone,r.status,r.created_at AS createdAt,u.full_name AS studentName,u.email AS studentEmail FROM student_referrals r JOIN students s ON s.id=r.student_id JOIN users u ON u.id=s.user_id WHERE 1=1 ${scope.sql} ORDER BY r.created_at DESC LIMIT 1000`).all(...scope.params);res.json({feedback,referrals})});
router.post('/batches',asyncRoute(async(req,res)=>{
  if(!can(req.user,'batches.manage',req.body.branchId))return deny(res);
  const d=zodParse(schemas.batch,req.body);requireBranchScope(req.user,'batches.manage',d.branchId);
  if(d.trainerId&&!db.prepare('SELECT 1 FROM trainers WHERE id=? AND active=1').get(d.trainerId))return json(res,{error:{code:'TRAINER_INVALID',message:'Trainer is unavailable.'}},400);
  let classroomId=d.classroomId||null;
  if(d.mode==='Offline'){
    const room=classroomId&&db.prepare("SELECT capacity FROM classrooms WHERE id=? AND branch_id=? AND status='Active'").get(classroomId,d.branchId);
    if(!room)return json(res,{error:{code:'CLASSROOM_REQUIRED',message:'Choose an active classroom at this branch.'}},400);
    if(room.capacity<d.capacity)return json(res,{error:{code:'CAPACITY_EXCEEDED',message:'Batch capacity cannot exceed classroom capacity.'}},400);
  }
  if(d.endDate&&d.endDate<d.startDate)return json(res,{error:{code:'DATE_RANGE',message:'End date must be after the start date.'}},400);
  const id=randomUUID();db.prepare(`INSERT INTO batches(id,branch_id,course_id,trainer_id,classroom_id,name,mode,capacity,start_date,end_date,status) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id,d.branchId,d.courseId,d.trainerId||null,classroomId,d.name,d.mode,d.capacity,d.startDate,d.endDate||null,d.status);
  auditSafe(req,'create','batch',id,{branchId:d.branchId});res.status(201).json({id});
}));
router.patch('/batches/:id/status',(req,res)=>{
  const batch=db.prepare('SELECT branch_id AS branchId FROM batches WHERE id=?').get(req.params.id);if(!batch)return json(res,{error:{code:'NOT_FOUND',message:'Batch not found.'}},404);if(!can(req.user,'batches.manage',batch.branchId))return deny(res);
  const status=req.body.status;if(!['Draft','Published','Active','Completed','Cancelled'].includes(status))return json(res,{error:{code:'VALIDATION',message:'Batch status is invalid.'}},400);
  db.prepare(`UPDATE batches SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(status,req.params.id);auditSafe(req,'change_status','batch',req.params.id,{status});res.json({ok:true});
});
router.post('/batches/:id/students',(req,res)=>{
  if(!can(req.user,'students.manage')&&!can(req.user,'batches.manage'))return deny(res);
  const batch=db.prepare('SELECT id,branch_id,course_id,capacity,status FROM batches WHERE id=?').get(req.params.id);if(!batch)return json(res,{error:{code:'NOT_FOUND',message:'Batch not found.'}},404);requireBranchScope(req.user,'batches.manage',batch.branch_id);
  const student=db.prepare('SELECT id,branch_id FROM students WHERE id=?').get(String(req.body.studentId||''));if(!student)return json(res,{error:{code:'NOT_FOUND',message:'Student not found.'}},404);
  if(student.branch_id&&student.branch_id!==batch.branch_id)return json(res,{error:{code:'BRANCH_MISMATCH',message:'Student and batch must belong to the same branch.'}},400);
  if(db.prepare('SELECT COUNT(*) n FROM batch_students WHERE batch_id=? AND status=\'Active\'').get(batch.id).n>=batch.capacity&&!db.prepare('SELECT 1 FROM batch_students WHERE batch_id=? AND student_id=?').get(batch.id,student.id))return json(res,{error:{code:'BATCH_FULL',message:'Batch has no remaining seats.'}},409);
  inTransaction(()=>{db.prepare('INSERT INTO batch_students(batch_id,student_id) VALUES(?,?) ON CONFLICT(batch_id,student_id) DO UPDATE SET status=\'Active\'').run(batch.id,student.id);db.prepare('INSERT INTO enrollments(id,student_id,course_id,batch_id,status) VALUES(?,?,?,?,\'Active\') ON CONFLICT(student_id,course_id,batch_id) DO UPDATE SET status=\'Active\'').run(randomUUID(),student.id,batch.course_id,batch.id)});
  auditSafe(req,'enroll','batch',batch.id,{studentId:student.id});res.status(201).json({ok:true});
});

router.get('/learner-chat',(req,res)=>{
  if(!canAny(req.user,'support.manage'))return deny(res);
  const scope=queryBranchScope(req.user,'support.manage','s.branch_id');
  const items=db.prepare(`SELECT d.id,d.topic,d.message,d.assigned_role AS routedTo,d.created_at AS createdAt,c.name AS course,u.full_name AS studentName,u.email AS studentEmail FROM learner_discussions d JOIN students s ON s.id=d.student_id JOIN users u ON u.id=s.user_id LEFT JOIN courses c ON c.id=d.course_id WHERE d.visibility<>'Removed' AND 1=1 ${scope.sql} ORDER BY d.created_at DESC LIMIT 200`).all(...scope.params);
  const replies=db.prepare(`SELECT r.id,r.message,r.created_at AS createdAt,u.full_name AS authorName FROM learner_discussion_replies r JOIN users u ON u.id=r.author_user_id WHERE r.discussion_id=? ORDER BY r.created_at`);for(const item of items)item.replies=replies.all(item.id);res.json({items});
});
router.post('/learner-chat/:id/replies',(req,res)=>{
  if(!canAny(req.user,'support.manage'))return deny(res);const scope=queryBranchScope(req.user,'support.manage','s.branch_id');
  const thread=db.prepare(`SELECT d.id,d.topic,s.user_id AS studentUserId FROM learner_discussions d JOIN students s ON s.id=d.student_id WHERE d.id=? AND d.visibility<>'Removed' AND 1=1 ${scope.sql}`).get(req.params.id,...scope.params);if(!thread)return res.sendStatus(404);
  const message=String(req.body.message||'').trim();if(message.length<1||message.length>3000)return json(res,{error:{code:'VALIDATION',message:'Reply must contain 1–3000 characters.'}},400);
  db.prepare('INSERT INTO learner_discussion_replies(id,discussion_id,author_user_id,message) VALUES(?,?,?,?)').run(randomUUID(),thread.id,req.user.id,message);notifyUser(thread.studentUserId,{category:'learner_chat',title:'Admin replied to your question',body:`Admin replied to “${thread.topic.slice(0,120)}”.`});res.status(201).json({ok:true});
});
router.get('/work-support',(req,res)=>{
  if(!canAny(req.user,'support.manage'))return deny(res);const scope=queryBranchScope(req.user,'support.manage','c.branch_id');
  const items=db.prepare(`SELECT c.id,c.topic,c.message,c.status,c.routed_role AS routedTo,c.created_at AS createdAt,u.full_name AS professionalName,u.email AS professionalEmail,co.name AS course FROM professional_conversations c JOIN users u ON u.id=c.user_id LEFT JOIN courses co ON co.id=c.course_id WHERE c.routed_role='admin' ${scope.sql} ORDER BY c.created_at DESC LIMIT 200`).all(...scope.params);
  const replies=db.prepare('SELECT r.id,r.message,r.created_at AS createdAt,u.full_name AS authorName FROM professional_conversation_replies r JOIN users u ON u.id=r.author_user_id WHERE r.conversation_id=? ORDER BY r.created_at');for(const item of items)item.replies=replies.all(item.id);res.json({items});
});
router.post('/work-support/:id/replies',(req,res)=>{
  if(!canAny(req.user,'support.manage'))return deny(res);const scope=queryBranchScope(req.user,'support.manage','c.branch_id');
  const thread=db.prepare(`SELECT c.id,c.topic,c.user_id AS userId FROM professional_conversations c WHERE c.id=? AND c.routed_role='admin' ${scope.sql}`).get(req.params.id,...scope.params);if(!thread)return res.sendStatus(404);
  const message=String(req.body.message||'').trim();if(message.length<1||message.length>3000)return json(res,{error:{code:'VALIDATION',message:'Reply must contain 1–3000 characters.'}},400);
  db.prepare('INSERT INTO professional_conversation_replies(id,conversation_id,author_user_id,message) VALUES(?,?,?,?)').run(randomUUID(),thread.id,req.user.id,message);db.prepare("UPDATE professional_conversations SET status='Waiting for User',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(thread.id);notifyUser(thread.userId,{category:'work_support',title:'Admin replied to your work support request',body:`Admin replied to “${thread.topic.slice(0,120)}”.`});res.status(201).json({ok:true});
});
router.get('/support-tickets',(req,res)=>{
  if(!canAny(req.user,'support.manage'))return deny(res);
  const status=String(req.query.status||''),scope=queryBranchScope(req.user,'support.manage','t.branch_id');
  const params=[...scope.params],filter=status?` AND t.status=?`:'';if(status)params.push(status);
  const items=db.prepare(`SELECT t.id,t.reference,t.full_name AS fullName,t.email,t.phone,t.technology,t.category,t.subject,t.description,t.priority,t.status,t.branch_id AS branchId,t.assigned_to AS assignedTo,u.full_name AS assignee,t.created_at AS createdAt,t.updated_at AS updatedAt,CASE WHEN t.user_id IS NULL THEN 'Website form' ELSE 'Portal' END AS source FROM support_tickets t LEFT JOIN users u ON u.id=t.assigned_to WHERE 1=1 ${scope.sql} ${filter} ORDER BY t.created_at DESC LIMIT 500`).all(...params);
  res.json({items});
});
router.patch('/support-tickets/:id',(req,res)=>{
  if(!can(req.user,'support.manage'))return deny(res);
  const ticket=db.prepare('SELECT id,status,branch_id AS branchId FROM support_tickets WHERE id=?').get(req.params.id);if(!ticket)return json(res,{error:{code:'NOT_FOUND',message:'Ticket not found.'}},404);requireBranchScope(req.user,'support.manage',ticket.branchId);
  const status=String(req.body.status||ticket.status),assignee=req.body.assignedTo||null,note=String(req.body.note||'').trim();
  if(!['Open','In Progress','Waiting for User','Resolved','Closed'].includes(status))return json(res,{error:{code:'VALIDATION',message:'Ticket status is invalid.'}},400);
  if(assignee&&!db.prepare("SELECT 1 FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id WHERE u.id=? AND u.status='Active' AND r.code IN ('admin','trainer','employee_support')").get(assignee))return json(res,{error:{code:'ASSIGNEE_INVALID',message:'Choose an active support user.'}},400);
  db.transaction(()=>{
    db.prepare(`UPDATE support_tickets SET status=?,assigned_to=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(status,assignee,req.params.id);
    if(status!==ticket.status)db.prepare('INSERT INTO ticket_history(ticket_id,changed_by,from_status,to_status,note) VALUES(?,?,?,?,?)').run(ticket.id,req.user.id,ticket.status,status,note||null);
    if(note)db.prepare('INSERT INTO ticket_messages(id,ticket_id,author_id,message,internal) VALUES(?,?,?,?,1)').run(randomUUID(),ticket.id,req.user.id,note);
  })();
  if(ticket.status!==status){const owner=db.prepare('SELECT user_id FROM support_tickets WHERE id=?').get(ticket.id).user_id;if(owner)notifyUser(owner,{category:'support',title:'Support ticket updated',body:`Ticket ${req.params.id}: status is now ${status}.`})}
  auditSafe(req,'update','support_ticket',ticket.id,{status,assignedTo:assignee});res.json({ok:true});
});
router.get('/support-tickets/:id/messages',(req,res)=>{
  if(!can(req.user,'support.manage'))return deny(res);
  const ticket=db.prepare('SELECT branch_id AS branchId FROM support_tickets WHERE id=?').get(req.params.id);if(!ticket)return json(res,{error:{code:'NOT_FOUND',message:'Ticket not found.'}},404);requireBranchScope(req.user,'support.manage',ticket.branchId);
  res.json({items:db.prepare(`SELECT m.id,m.message,m.internal,m.created_at AS createdAt,u.full_name AS author FROM ticket_messages m LEFT JOIN users u ON u.id=m.author_id WHERE m.ticket_id=? ORDER BY m.created_at`).all(req.params.id)});
});
router.post('/support-tickets/:id/messages',(req,res)=>{
  if(!can(req.user,'support.manage'))return deny(res);
  const message=String(req.body.message||'').trim();if(message.length<1||message.length>5000)return json(res,{error:{code:'VALIDATION',message:'Message must contain 1–5000 characters.'}},400);
  const ticket=db.prepare('SELECT branch_id AS branchId,user_id AS userId FROM support_tickets WHERE id=?').get(req.params.id);if(!ticket)return json(res,{error:{code:'NOT_FOUND',message:'Ticket not found.'}},404);requireBranchScope(req.user,'support.manage',ticket.branchId);
  const id=randomUUID();db.prepare('INSERT INTO ticket_messages(id,ticket_id,author_id,message,internal) VALUES(?,?,?,?,?)').run(id,req.params.id,req.user.id,message,req.body.internal?1:0);
  if(ticket.userId&&!req.body.internal)notifyUser(ticket.userId,{category:'support',title:'New reply to your support request',body:`A mentor replied to support request ${req.params.id}.`});
  auditSafe(req,'reply','support_ticket',req.params.id,{internal:Boolean(req.body.internal)});res.status(201).json({id});
});

router.get('/payments',(req,res)=>{
  if(!canAny(req.user,'billing.read'))return deny(res);
  const scope=queryBranchScope(req.user,'billing.read','s.branch_id');
  const items=db.prepare(`SELECT p.id,p.reference,p.student_id AS studentId,u.full_name AS studentName,u.email,p.amount_minor AS amountMinor,p.currency,p.method,p.status,p.purpose,p.paid_at AS paidAt,p.created_at AS createdAt FROM payments p LEFT JOIN students s ON s.id=p.student_id LEFT JOIN users u ON u.id=s.user_id WHERE 1=1 ${scope.sql} ORDER BY p.created_at DESC LIMIT 1000`).all(...scope.params);
  res.json({items});
});
router.post('/payments/manual',asyncRoute(async(req,res)=>{
  if(!can(req.user,'billing.manage'))return deny(res);
  const d=zodParse(schemas.manualPayment,req.body);
  let branchId=null,studentId=d.studentId||null;
  if(studentId){const st=db.prepare('SELECT branch_id AS branchId FROM students WHERE id=?').get(studentId);if(!st)return json(res,{error:{code:'STUDENT_NOT_FOUND',message:'Student not found.'}},404);branchId=st.branchId;requireBranchScope(req.user,'billing.manage',branchId)}
  if(d.admissionId&&!db.prepare('SELECT 1 FROM admission_applications WHERE id=?').get(d.admissionId))return json(res,{error:{code:'ADMISSION_NOT_FOUND',message:'Admission not found.'}},404);
  const paymentId=randomUUID(),ref=reference('PAY'),invoiceId=randomUUID(),invoiceNumber=reference('INV');
  db.transaction(()=>{
    db.prepare(`INSERT INTO payments(id,reference,student_id,admission_id,amount_minor,method,status,purpose,paid_at,created_by) VALUES(?,?,?,?,?,'manual',?,?,?,?)`)
      .run(paymentId,ref,studentId,d.admissionId||null,d.amountMinor,d.status,d.purpose,d.paidAt||null,req.user.id);
    db.prepare(`INSERT INTO invoices(id,invoice_number,payment_id,student_id,amount_minor,description,status) VALUES(?,?,?,?,?,?,?)`).run(invoiceId,invoiceNumber,paymentId,studentId,d.amountMinor,d.purpose,d.status==='Paid'?'Paid':'Issued');
  })();
  auditSafe(req,'record_manual_payment','payment',paymentId,{amountMinor:d.amountMinor,status:d.status});res.status(201).json({paymentId,invoiceId,invoiceNumber,reference:ref});
}));
router.post('/invoices',asyncRoute(async(req,res)=>{
  if(!can(req.user,'billing.manage'))return deny(res);
  const studentId=String(req.body.studentId||''),amountMinor=Number(req.body.amountMinor),description=String(req.body.description||'').trim(),dueAt=req.body.dueAt||null;
  if(!db.prepare('SELECT 1 FROM students WHERE id=?').get(studentId)||!Number.isInteger(amountMinor)||amountMinor<1||description.length<2||description.length>180)return json(res,{error:{code:'VALIDATION',message:'Invoice details are invalid.'}},400);
  const student=db.prepare('SELECT branch_id AS branchId FROM students WHERE id=?').get(studentId);requireBranchScope(req.user,'billing.manage',student.branchId);
  const paymentId=randomUUID(),invoiceId=randomUUID(),paymentReference=reference('PAY'),invoiceNumber=reference('INV');
  db.transaction(()=>{
    db.prepare("INSERT INTO payments(id,reference,student_id,amount_minor,method,status,purpose,created_by) VALUES(?,?,?,?,'manual','Pending',?,?)").run(paymentId,paymentReference,studentId,amountMinor,description,req.user.id);
    db.prepare('INSERT INTO invoices(id,invoice_number,payment_id,student_id,amount_minor,description,due_at,status) VALUES(?,?,?,?,?,?,?,\'Issued\')').run(invoiceId,invoiceNumber,paymentId,studentId,amountMinor,description,dueAt);
  })();
  auditSafe(req,'issue_invoice','invoice',invoiceId,{studentId,amountMinor});res.status(201).json({invoiceId,invoiceNumber,paymentId});
}));
router.get('/invoices',(req,res)=>{
  if(!canAny(req.user,'billing.read'))return deny(res);
  const scope=queryBranchScope(req.user,'billing.read','s.branch_id');
  res.json({items:db.prepare(`SELECT i.id,i.invoice_number AS invoiceNumber,i.payment_id AS paymentId,i.student_id AS studentId,u.full_name AS studentName,i.amount_minor AS amountMinor,i.tax_minor AS taxMinor,i.currency,i.description,i.issued_at AS issuedAt,i.due_at AS dueAt,i.status FROM invoices i LEFT JOIN students s ON s.id=i.student_id LEFT JOIN users u ON u.id=s.user_id WHERE 1=1 ${scope.sql} ORDER BY i.issued_at DESC`).all(...scope.params)});
});
router.get('/invoices/:id/pdf',asyncRoute(async(req,res)=>{
  if(!can(req.user,'billing.read'))return deny(res);
  const row=db.prepare(`SELECT i.id,i.invoice_number AS invoiceNumber,i.payment_id AS paymentId,i.student_id AS studentId,u.full_name AS studentName,u.email,i.amount_minor AS amountMinor,i.tax_minor AS taxMinor,i.currency,i.description,i.issued_at AS issuedAt,i.status,s.branch_id AS branchId FROM invoices i LEFT JOIN students s ON s.id=i.student_id LEFT JOIN users u ON u.id=s.user_id WHERE i.id=?`).get(req.params.id);
  if(!row)return json(res,{error:{code:'NOT_FOUND',message:'Invoice not found.'}},404);requireBranchScope(req.user,'billing.read',row.branchId);
  const buffer=await invoicePdf(row);res.type('application/pdf').set('Content-Disposition',`attachment; filename="${row.invoiceNumber.replace(/[^A-Za-z0-9-]/g,'')}.pdf"`).send(buffer);
}));
router.get('/refunds',(req,res)=>{if(!canAny(req.user,'billing.read'))return deny(res);const scope=queryBranchScope(req.user,'billing.read','s.branch_id');res.json({items:db.prepare(`SELECT r.id,r.payment_id AS paymentId,r.amount_minor AS amountMinor,r.reason,r.status,r.requested_by AS requestedBy,r.created_at AS createdAt,r.updated_at AS updatedAt FROM refunds r JOIN payments p ON p.id=r.payment_id LEFT JOIN students s ON s.id=p.student_id WHERE 1=1 ${scope.sql} ORDER BY r.created_at DESC LIMIT 500`).all(...scope.params)})});
router.patch('/refunds/:id/status',(req,res)=>{
  if(!can(req.user,'billing.manage'))return deny(res);
  const status=req.body.status;if(!['Pending','Processed','Rejected'].includes(status))return json(res,{error:{code:'VALIDATION',message:'Refund status is invalid.'}},400);
  const row=db.prepare('SELECT id,payment_id AS paymentId,amount_minor AS amountMinor FROM refunds WHERE id=?').get(req.params.id);if(!row)return json(res,{error:{code:'NOT_FOUND',message:'Refund request not found.'}},404);
  const payment=db.prepare('SELECT s.branch_id AS branchId FROM payments p LEFT JOIN students s ON s.id=p.student_id WHERE p.id=?').get(row.paymentId);requireBranchScope(req.user,'billing.manage',payment?.branchId);
  db.transaction(()=>{db.prepare(`UPDATE refunds SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(status,row.id);if(status==='Processed'){db.prepare("UPDATE payments SET status='Partially Refunded' WHERE id=?").run(row.paymentId)}})();
  auditSafe(req,'update_refund','refund',row.id,{status});res.json({ok:true});
});

router.get('/placements/jobs',(req,res)=>{if(!canAny(req.user,'placements.manage'))return deny(res);res.json({items:db.prepare('SELECT id,title,company,description,skills_json AS skills,location,experience,published,closes_at AS closesAt,created_at AS createdAt FROM job_opportunities ORDER BY created_at DESC').all().map(x=>({...x,skills:JSON.parse(x.skills),published:Boolean(x.published)}))})});
router.post('/placements/jobs',asyncRoute(async(req,res)=>{
  if(!can(req.user,'placements.manage'))return deny(res);
  const d=zodParse(schemas.job,req.body),id=randomUUID();
  db.prepare('INSERT INTO job_opportunities(id,title,company,description,skills_json,location,experience,published,closes_at,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,d.title,d.company,d.description,JSON.stringify(d.skills),d.location||null,d.experience||null,d.published?1:0,d.closesAt||null,req.user.id);
  auditSafe(req,'create','job_opportunity',id);res.status(201).json({id});
}));
router.put('/placements/jobs/:id',asyncRoute(async(req,res)=>{
  if(!can(req.user,'placements.manage'))return deny(res);
  const d=zodParse(schemas.job,req.body),result=db.prepare(`UPDATE job_opportunities SET title=?,company=?,description=?,skills_json=?,location=?,experience=?,published=?,closes_at=? WHERE id=?`).run(d.title,d.company,d.description,JSON.stringify(d.skills),d.location||null,d.experience||null,d.published?1:0,d.closesAt||null,req.params.id);
  if(!result.changes)return json(res,{error:{code:'NOT_FOUND',message:'Job not found.'}},404);auditSafe(req,'update','job_opportunity',req.params.id);res.json({ok:true});
}));
router.get('/placements/applications',(req,res)=>{
  if(!canAny(req.user,'placements.manage'))return deny(res);
  const scope=queryBranchScope(req.user,'placements.manage','COALESCE(s.branch_id,a.branch_id)');
  const items=db.prepare(`SELECT a.id,a.reference,a.job_id AS jobId,j.title AS jobTitle,a.student_id AS studentId,a.full_name AS fullName,a.email,a.qualification,a.target_role AS targetRole,a.resume_file_id AS resumeFileId,a.branch_id AS branchId,a.status,a.created_at AS createdAt FROM job_applications a LEFT JOIN job_opportunities j ON j.id=a.job_id LEFT JOIN students s ON s.id=a.student_id WHERE 1=1 ${scope.sql} ORDER BY a.created_at DESC LIMIT 1000`).all(...scope.params);res.json({items});
});
router.patch('/placements/applications/:id',(req,res)=>{
  if(!can(req.user,'placements.manage'))return deny(res);
  const status=req.body.status,allowed=['Registered','Eligible','Applied','Shortlisted','Interview Scheduled','Selected','Rejected','Offer Received','Joined'];if(!allowed.includes(status))return json(res,{error:{code:'VALIDATION',message:'Placement status is invalid.'}},400);
  const application=db.prepare('SELECT student_id AS studentId,branch_id AS branchId FROM job_applications WHERE id=?').get(req.params.id);if(!application)return json(res,{error:{code:'NOT_FOUND',message:'Application not found.'}},404);requireBranchScope(req.user,'placements.manage',application.branchId);
  db.prepare(`UPDATE job_applications SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(status,req.params.id);
  if(status==='Joined')db.prepare('INSERT INTO placement_outcomes(id,application_id,outcome,joined_at,recorded_by) VALUES(?,?,?,?,?) ON CONFLICT(application_id) DO UPDATE SET outcome=excluded.outcome,joined_at=excluded.joined_at,recorded_by=excluded.recorded_by').run(randomUUID(),req.params.id,status,new Date().toISOString(),req.user.id);
  auditSafe(req,'change_status','job_application',req.params.id,{status});res.json({ok:true});
});
router.post('/placements/applications/:id/interviews',(req,res)=>{
  if(!can(req.user,'placements.manage'))return deny(res);
  const startsAt=String(req.body.startsAt||'');if(Number.isNaN(Date.parse(startsAt)))return json(res,{error:{code:'VALIDATION',message:'Enter an interview date and time.'}},400);
  const result=db.prepare('SELECT id,branch_id AS branchId FROM job_applications WHERE id=?').get(req.params.id);if(!result)return json(res,{error:{code:'NOT_FOUND',message:'Application not found.'}},404);requireBranchScope(req.user,'placements.manage',result.branchId);
  const id=randomUUID();db.prepare('INSERT INTO interviews(id,application_id,starts_at,meeting_url,created_by) VALUES(?,?,?,?,?)').run(id,req.params.id,new Date(startsAt).toISOString(),String(req.body.meetingUrl||'')||null,req.user.id);
  db.prepare("UPDATE job_applications SET status='Interview Scheduled',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(req.params.id);auditSafe(req,'schedule_interview','interview',id);res.status(201).json({id});
});

router.get('/corporate-enquiries',(req,res)=>{if(!canAny(req.user,'corporate.manage'))return deny(res);const scope=queryBranchScope(req.user,'corporate.manage','branch_id');res.json({items:db.prepare(`SELECT id,reference,organization,contact_name AS contactName,email,phone,team_size AS teamSize,technology,mode,branch_id AS branchId,requirements,status,created_at AS createdAt FROM corporate_enquiries WHERE 1=1 ${scope.sql} ORDER BY created_at DESC LIMIT 1000`).all(...scope.params)})});
router.patch('/corporate-enquiries/:id/status',(req,res)=>{
  if(!can(req.user,'corporate.manage'))return deny(res);
  const status=req.body.status;if(!['New','Contacted','Proposal','Won','Lost'].includes(status))return json(res,{error:{code:'VALIDATION',message:'Status is invalid.'}},400);
  const result=db.prepare('UPDATE corporate_enquiries SET status=? WHERE id=?').run(status,req.params.id);if(!result.changes)return json(res,{error:{code:'NOT_FOUND',message:'Corporate enquiry not found.'}},404);auditSafe(req,'change_status','corporate_enquiry',req.params.id,{status});res.json({ok:true});
});

router.get('/announcements',(req,res)=>{if(!canAny(req.user,'branches.read'))return deny(res);const scope=queryBranchScope(req.user,'branches.read','branch_id');res.json({items:db.prepare(`SELECT id,branch_id AS branchId,title,message,published,created_at AS createdAt FROM branch_announcements WHERE 1=1 ${scope.sql} ORDER BY created_at DESC`).all(...scope.params)})});
router.post('/announcements',(req,res)=>{
  if(!can(req.user,'branches.manage',req.body.branchId||null))return deny(res);
  const title=String(req.body.title||'').trim(),message=String(req.body.message||'').trim(),branchId=req.body.branchId||null;if(title.length<2||title.length>180||message.length<2||message.length>5000)return json(res,{error:{code:'VALIDATION',message:'Announcement details are invalid.'}},400);
  if(branchId)requireBranchScope(req.user,'branches.manage',branchId);
  const id=randomUUID();db.prepare('INSERT INTO branch_announcements(id,branch_id,title,message,created_by) VALUES(?,?,?,?,?)').run(id,branchId,title,message,req.user.id);auditSafe(req,'create','announcement',id,{branchId});res.status(201).json({id});
});
router.get('/transfers',(req,res)=>{
  if(!canAny(req.user,'students.manage'))return deny(res);
  const scope=queryBranchScope(req.user,'students.manage','s.branch_id');
  res.json({items:db.prepare(`SELECT t.id,t.student_id AS studentId,u.full_name AS studentName,t.from_branch_id AS fromBranchId,b1.code AS fromBranchCode,t.to_branch_id AS toBranchId,b2.code AS toBranchCode,t.reason,t.status,t.created_at AS createdAt,t.decided_at AS decidedAt FROM branch_transfers t JOIN students s ON s.id=t.student_id JOIN users u ON u.id=s.user_id JOIN branches b1 ON b1.id=t.from_branch_id JOIN branches b2 ON b2.id=t.to_branch_id WHERE 1=1 ${scope.sql} ORDER BY t.created_at DESC`).all(...scope.params)});
});
router.patch('/transfers/:id',(req,res)=>{
  if(!can(req.user,'students.manage'))return deny(res);
  const transfer=db.prepare('SELECT id,student_id AS studentId,from_branch_id AS fromBranchId,to_branch_id AS toBranchId,status FROM branch_transfers WHERE id=?').get(req.params.id);if(!transfer)return json(res,{error:{code:'NOT_FOUND',message:'Transfer request not found.'}},404);requireBranchScope(req.user,'students.manage',transfer.fromBranchId);requireBranchScope(req.user,'students.manage',transfer.toBranchId);
  const status=req.body.status;if(!['Approved','Rejected'].includes(status)||transfer.status!=='Pending')return json(res,{error:{code:'INVALID_STATE',message:'This transfer can no longer be decided.'}},409);
  db.transaction(()=>{
    db.prepare(`UPDATE branch_transfers SET status=?,decided_by=?,decided_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(status,req.user.id,transfer.id);
    if(status==='Approved'){db.prepare('UPDATE students SET branch_id=? WHERE id=?').run(transfer.toBranchId,transfer.studentId);db.prepare('UPDATE users SET branch_id=? WHERE id=(SELECT user_id FROM students WHERE id=?)').run(transfer.toBranchId,transfer.studentId)}
  })();auditSafe(req,'decide','branch_transfer',transfer.id,{status});res.json({ok:true});
});

router.get('/reports/summary',(req,res)=>{
  if(!canAny(req.user,'reports.read'))return deny(res);
  const from=String(req.query.from||'2000-01-01'),to=String(req.query.to||'2100-12-31');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to))return json(res,{error:{code:'VALIDATION',message:'Use YYYY-MM-DD for the date range.'}},400);
  const scope=queryBranchScope(req.user,'reports.read','s.branch_id'),enquiryScope=queryBranchScope(req.user,'reports.read','branch_id'),admissionScope=queryBranchScope(req.user,'reports.read','branch_id'),ticketScope=queryBranchScope(req.user,'reports.read','t.branch_id');
  const counts={enquiries:db.prepare(`SELECT COUNT(*) n FROM course_enquiries WHERE date(created_at) BETWEEN ? AND ? ${enquiryScope.sql}`).get(from,to,...enquiryScope.params).n,admissions:db.prepare(`SELECT COUNT(*) n FROM admission_applications WHERE date(created_at) BETWEEN ? AND ? ${admissionScope.sql}`).get(from,to,...admissionScope.params).n,students:db.prepare(`SELECT COUNT(*) n FROM students s WHERE date(s.created_at) BETWEEN ? AND ? ${scope.sql}`).get(from,to,...scope.params).n,openTickets:db.prepare(`SELECT COUNT(*) n FROM support_tickets t WHERE t.status IN ('Open','In Progress','Waiting for User') AND date(t.created_at) BETWEEN ? AND ? ${ticketScope.sql}`).get(from,to,...ticketScope.params).n};
  const revenue=db.prepare(`SELECT COALESCE(SUM(p.amount_minor),0) amountMinor FROM payments p LEFT JOIN students s ON s.id=p.student_id WHERE p.status='Paid' AND date(p.paid_at) BETWEEN ? AND ? ${scope.sql.replaceAll('s.branch_id','s.branch_id')}`).get(from,to,...scope.params).amountMinor;
  const months=db.prepare(`SELECT substr(p.paid_at,1,7) month,SUM(p.amount_minor) amountMinor FROM payments p JOIN students s ON s.id=p.student_id WHERE p.status='Paid' AND date(p.paid_at) BETWEEN ? AND ? ${scope.sql} GROUP BY substr(p.paid_at,1,7) ORDER BY month`).all(from,to,...scope.params);
  res.json({from,to,counts,revenueMinor:revenue,revenue:ms(revenue),revenueByMonth:months});
});
function safeCsvCell(value){let s=String(value??'');if(/^[\s\u0000]*[=+@\-]/.test(s))s="'"+s;return `"${s.replaceAll('"','""')}"`}
router.get('/reports/export.csv',(req,res)=>{
  if(!canAny(req.user,'reports.read'))return deny(res);
  const type=String(req.query.type||'enquiries');let rows=[],headers=[];
  if(type==='enquiries'){headers=['Reference','Name','Email','Phone','Course','Status','Created'];const scope=queryBranchScope(req.user,'reports.read','branch_id');rows=db.prepare(`SELECT reference,full_name,email,phone,COALESCE(course_name,'') course,status,created_at FROM course_enquiries WHERE 1=1 ${scope.sql} ORDER BY created_at DESC LIMIT 5000`).all(...scope.params).map(x=>Object.values(x))}
  else if(type==='payments'){if(!canAny(req.user,'billing.read'))return deny(res);headers=['Reference','Student','Amount minor','Currency','Status','Paid at'];const scope=queryBranchScope(req.user,'billing.read','s.branch_id');rows=db.prepare(`SELECT p.reference,u.full_name,p.amount_minor,p.currency,p.status,p.paid_at FROM payments p LEFT JOIN students s ON s.id=p.student_id LEFT JOIN users u ON u.id=s.user_id WHERE 1=1 ${scope.sql} ORDER BY p.created_at DESC LIMIT 5000`).all(...scope.params).map(x=>Object.values(x))}
  else return json(res,{error:{code:'VALIDATION',message:'Supported exports are enquiries and payments.'}},400);
  const csv=[headers,...rows].map(r=>r.map(safeCsvCell).join(',')).join('\r\n');res.type('text/csv').set('Content-Disposition',`attachment; filename="madman-${type}-${new Date().toISOString().slice(0,10)}.csv"`).send(csv);
});

router.get('/content',(req,res)=>{if(!canAny(req.user,'content.manage'))return deny(res);res.json({items:db.prepare('SELECT id,content_type AS contentType,slug,title,body_json AS body,published,position,updated_at AS updatedAt FROM site_content ORDER BY content_type,position').all().map(x=>({...x,body:JSON.parse(x.body)}))})});
router.post('/content',asyncRoute(async(req,res)=>{if(!can(req.user,'content.manage'))return deny(res);const d=zodParse(schemas.content,req.body),id=randomUUID();db.prepare('INSERT INTO site_content(id,content_type,slug,title,body_json,published,position,updated_by) VALUES(?,?,?,?,?,?,?,?)').run(id,d.contentType,d.slug,d.title,JSON.stringify(d.body),d.published?1:0,d.position,req.user.id);auditSafe(req,'create','site_content',id);res.status(201).json({id})}));
router.put('/content/:id',asyncRoute(async(req,res)=>{if(!can(req.user,'content.manage'))return deny(res);const d=zodParse(schemas.content,req.body),result=db.prepare(`UPDATE site_content SET content_type=?,slug=?,title=?,body_json=?,published=?,position=?,updated_by=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(d.contentType,d.slug,d.title,JSON.stringify(d.body),d.published?1:0,d.position,req.user.id,req.params.id);if(!result.changes)return json(res,{error:{code:'NOT_FOUND',message:'Content block not found.'}},404);auditSafe(req,'update','site_content',req.params.id);res.json({ok:true})}));

router.get('/certificates',(req,res)=>{
  if(!canAny(req.user,'students.read'))return deny(res);
  const scope=queryBranchScope(req.user,'students.read','s.branch_id');
  res.json({items:db.prepare(`SELECT c.id,c.certificate_number AS certificateNumber,c.student_id AS studentId,u.full_name AS studentName,c.course_id AS courseId,co.name AS courseName,c.issued_at AS issuedAt,c.status FROM certificates c JOIN students s ON s.id=c.student_id JOIN users u ON u.id=s.user_id JOIN courses co ON co.id=c.course_id WHERE 1=1 ${scope.sql} ORDER BY c.issued_at DESC`).all(...scope.params)});
});
router.post('/certificates',asyncRoute(async(req,res)=>{
  if(!can(req.user,'students.manage'))return deny(res);
  const studentId=String(req.body.studentId||''),courseId=String(req.body.courseId||'');
  const enrollment=db.prepare(`SELECT e.id,e.progress_percent AS progressPercent,e.status FROM enrollments e JOIN students s ON s.id=e.student_id WHERE e.student_id=? AND e.course_id=?`).get(studentId,courseId);
  if(!enrollment||enrollment.status!=='Completed'||enrollment.progressPercent<100)return json(res,{error:{code:'NOT_ELIGIBLE',message:'The student must complete the course and all required work before a certificate can be issued.'}},409);
  const student=db.prepare('SELECT s.branch_id AS branchId,s.user_id AS userId,u.full_name AS studentName FROM students s JOIN users u ON u.id=s.user_id WHERE s.id=?').get(studentId);requireBranchScope(req.user,'students.manage',student.branchId);
  const course=db.prepare('SELECT name FROM courses WHERE id=?').get(courseId);const id=randomUUID(),number=reference('CERT');
  db.prepare('INSERT INTO certificates(id,certificate_number,student_id,course_id,issued_by) VALUES(?,?,?,?,?)').run(id,number,studentId,courseId,req.user.id);
  auditSafe(req,'issue','certificate',id,{studentId,courseId});await notifyUser(student.userId,{category:'course',title:'Certificate issued',body:`Your course completion certificate ${number} is ready.`});res.status(201).json({id,certificateNumber:number});
}));
router.get('/certificates/:id/pdf',asyncRoute(async(req,res)=>{
  if(!can(req.user,'students.read'))return deny(res);
  const c=db.prepare(`SELECT c.id,c.certificate_number AS certificateNumber,c.issued_at AS issuedAt,c.status,s.id AS studentId,s.branch_id AS branchId,u.full_name AS studentName,co.name AS courseName FROM certificates c JOIN students s ON s.id=c.student_id JOIN users u ON u.id=s.user_id JOIN courses co ON co.id=c.course_id WHERE c.id=?`).get(req.params.id);
  if(!c||c.status!=='Active')return json(res,{error:{code:'NOT_FOUND',message:'Certificate not found.'}},404);requireBranchScope(req.user,'students.read',c.branchId);
  const buffer=await certificatePdf(c);res.type('application/pdf').set('Content-Disposition',`attachment; filename="${c.certificateNumber}.pdf"`).send(buffer);
}));
router.get('/audit-logs',(req,res)=>{if(!req.user.isOwnerAdmin)return deny(res);res.json({items:db.prepare('SELECT id,actor_id AS actorId,action,entity_type AS entityType,entity_id AS entityId,metadata_json AS metadata,created_at AS createdAt FROM audit_logs ORDER BY id DESC LIMIT 500').all().map(x=>({...x,metadata:JSON.parse(x.metadata)}))})});
router.get('/backups',(req,res)=>{if(!req.user.isOwnerAdmin)return deny(res);res.json({items:db.prepare("SELECT name,size_bytes AS sizeBytes,created_at AS createdAt,integrity FROM backup_status ORDER BY created_at DESC LIMIT 100").all()})});
router.post('/backups',asyncRoute(async(req,res)=>{if(!req.user.isOwnerAdmin)return deny(res);const result=await createDatabaseBackup(),{stat}=await import('node:fs/promises'),info=await stat(result.path);db.prepare('INSERT INTO backup_status(name,size_bytes,created_at,integrity) VALUES(?,?,?,?)').run(result.filename,info.size,result.createdAt,result.integrity);auditSafe(req,'create_backup','database',null,{name:result.filename});res.status(201).json({name:result.filename,sizeBytes:info.size,integrity:result.integrity})}));

export default router;
