import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { db } from '../database/connection.js';
import { requireAuth, requireRole, can, canAny, userBranchIds } from '../middleware/auth.js';
import { audit } from '../middleware/http.js';
import { schemas, zodParse } from '../services/validators.js';
import { notifyUser } from '../services/notifications.js';

const router=Router();
router.use(requireAuth,requireRole('trainer','admin'));
const fail=(res,status,message)=>res.status(status).json({error:{code:'WORKSPACE_ERROR',message}});
const trainerId=user=>db.prepare('SELECT id FROM trainers WHERE user_id=? AND active=1').get(user.id)?.id;
function allowed(user,batch,permission) {
  if(user.role==='trainer') return Boolean(trainerId(user)&&batch.trainer_id===trainerId(user)&&batch.status==='Active');
  return can(user,permission,batch.branch_id);
}
function batchFor(req,res,id,permission) {
  const batch=db.prepare('SELECT * FROM batches WHERE id=?').get(id);
  if(!batch||!allowed(req.user,batch,permission)){fail(res,404,'Batch unavailable or outside your access.');return null}
  return batch;
}
function batchesFor(user,permission='batches.manage') {
  let clause,params;
  if(user.role==='trainer'){clause="b.trainer_id=? AND b.status='Active'";params=[trainerId(user)||''];}
  else {const ids=userBranchIds(user,permission);clause=ids===null?'1=1':ids.length?'b.branch_id IN ('+ids.map(()=>'?').join(',')+')':'0=1';params=ids||[];}
  return db.prepare(`SELECT b.*,c.name AS course,br.name AS branch,u.full_name AS trainerName,
    (SELECT COUNT(*) FROM batch_students bs WHERE bs.batch_id=b.id AND bs.status='Active') AS studentCount
    FROM batches b JOIN courses c ON c.id=b.course_id JOIN branches br ON br.id=b.branch_id
    LEFT JOIN trainers t ON t.id=b.trainer_id LEFT JOIN users u ON u.id=t.user_id
    WHERE ${clause} ORDER BY b.start_date DESC,b.name`).all(...params);
}
router.get('/profile',(req,res)=>{
  const t=db.prepare('SELECT bio,expertise_json FROM trainers WHERE user_id=?').get(req.user.id);
  const pref=db.prepare('SELECT theme,bio,expertise_json FROM workspace_preferences WHERE user_id=?').get(req.user.id);
  res.json({name:req.user.fullName,email:req.user.email,phone:req.user.phone,role:req.user.role,
    bio:req.user.role==='trainer'?(t?.bio||''):(pref?.bio||''),expertise:JSON.parse((req.user.role==='trainer'?t?.expertise_json:pref?.expertise_json)||'[]'),theme:pref?.theme||'Dark'});
});
router.put('/profile',(req,res)=>{
  if(!['Light','Dark'].includes(req.body.theme))return fail(res,400,'Choose Light or Dark.');
  const bio=String(req.body.bio||'').trim(),expertise=Array.isArray(req.body.expertise)?req.body.expertise.map(String).map(x=>x.trim()).filter(Boolean):[];
  const name=req.body.name===undefined?null:String(req.body.name).trim();
  const phone=req.body.phone===undefined?null:String(req.body.phone).trim();
  if(name!==null&&(name.length<2||name.length>100)||phone!==null&&phone.length>25)return fail(res,400,'Enter a valid name and phone number.');
  if(bio.length>2000||expertise.length>30||expertise.some(x=>x.length>80))return fail(res,400,'Profile details are too long.');
  db.transaction(()=>{
    if(name!==null)db.prepare('UPDATE users SET full_name=? WHERE id=?').run(name,req.user.id);
    if(phone!==null)db.prepare('UPDATE users SET phone=? WHERE id=?').run(phone||null,req.user.id);
    db.prepare('INSERT INTO workspace_preferences(user_id,theme,bio,expertise_json) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET theme=excluded.theme,bio=excluded.bio,expertise_json=excluded.expertise_json').run(req.user.id,req.body.theme,bio,JSON.stringify(expertise));
    if(req.user.role==='trainer')db.prepare('UPDATE trainers SET bio=?,expertise_json=? WHERE user_id=?').run(bio,JSON.stringify(expertise),req.user.id);
  })();
  res.json({ok:true});
});
router.get('/batches',(req,res)=>res.json({items:batchesFor(req.user)}));
router.get('/batch-options',(req,res)=>{
  const branchId=req.user.branchId;
  const canCreate=req.user.role==='trainer'?Boolean(trainerId(req.user)&&branchId):canAny(req.user,'batches.manage');
  if(!canCreate)return fail(res,403,'A permitted training centre is required.');
  const ids=req.user.role==='trainer'?[branchId]:userBranchIds(req.user,'batches.manage');
  const branches=db.prepare("SELECT id,name FROM branches WHERE status='Active' ORDER BY name").all().filter(b=>ids===null||ids.includes(b.id));
  const trainers=db.prepare("SELECT t.id,u.full_name AS name,u.branch_id AS branchId FROM trainers t JOIN users u ON u.id=t.user_id WHERE t.active=1 AND u.status='Active'").all()
    .filter(t=>ids===null||ids.includes(t.branchId));
  res.json({branchId,branches,courses:db.prepare("SELECT id,name FROM courses WHERE status='Published' ORDER BY name").all(),trainers});
});
router.post('/batches',(req,res)=>{
  const branchId=req.user.role==='trainer'?req.user.branchId:req.body.branchId;
  if(!branchId||(req.user.role==='trainer'?!trainerId(req.user):!can(req.user,'batches.manage',branchId))||
    !db.prepare("SELECT 1 FROM branches WHERE id=? AND status='Active'").get(branchId))
    return fail(res,403,'A permitted training centre is required.');
  const {name,courseId,startDate,endDate,mode}=req.body,capacity=Number(req.body.capacity);
  const assigned=req.user.role==='trainer'?trainerId(req.user):req.body.trainerId||null;
  if(typeof name!=='string'||name.trim().length<2||name.length>120||!['Online','Hybrid'].includes(mode)||
    !Number.isInteger(capacity)||capacity<1||capacity>500||!/^\d{4}-\d{2}-\d{2}$/.test(startDate||'')||
    (endDate&&(!/^\d{4}-\d{2}-\d{2}$/.test(endDate)||endDate<startDate))||
    !db.prepare("SELECT 1 FROM courses WHERE id=? AND status='Published'").get(courseId))
    return fail(res,400,'Enter a valid course, batch name, mode, dates and capacity.');
  if(assigned&&!db.prepare('SELECT 1 FROM trainers t JOIN users u ON u.id=t.user_id WHERE t.id=? AND t.active=1 AND u.branch_id=?').get(assigned,branchId))
    return fail(res,400,'Choose a trainer in your branch.');
  const id=randomUUID();
  db.prepare("INSERT INTO batches(id,branch_id,course_id,trainer_id,name,mode,capacity,start_date,end_date,status) VALUES(?,?,?,?,?,?,?,?,?,'Active')")
    .run(id,branchId,courseId,assigned,name.trim(),mode,capacity,startDate,endDate||null);
  audit(req,'create','batch',id,{branchId});res.status(201).json({id});
});
router.get('/batches/:id',(req,res)=>{
  const batch=batchFor(req,res,req.params.id,'batches.manage');if(!batch)return;
  const canRead=(permission)=>allowed(req.user,batch,permission);
  const students=canRead('students.read')?db.prepare(`SELECT s.id,u.full_name AS name,u.email,u.phone,s.qualification,s.city,
    s.profile_json AS profile,bs.status,
    (SELECT COUNT(*) FROM attendance a JOIN class_schedules cs ON cs.id=a.schedule_id WHERE a.student_id=s.id AND cs.batch_id=bs.batch_id) AS attendanceCount,
    (SELECT AVG(a.score) FROM assignment_submissions a JOIN assignments x ON x.id=a.assignment_id WHERE a.student_id=s.id AND x.batch_id=bs.batch_id) AS averageScore
    FROM batch_students bs JOIN students s ON s.id=bs.student_id JOIN users u ON u.id=s.user_id
    WHERE bs.batch_id=? ORDER BY u.full_name`).all(batch.id).map(s=>({...s,profile:JSON.parse(s.profile)})):[];
  const classes=canRead('batches.manage')?db.prepare('SELECT id,topic,starts_at AS startsAt,ends_at AS endsAt,meeting_url AS meetingUrl,room_name AS roomName,status FROM class_schedules WHERE batch_id=? ORDER BY starts_at DESC').all(batch.id):[];
  const assignments=canRead('assignments.manage')?db.prepare('SELECT id,title,instructions,due_at AS dueAt,allow_resubmit AS allowResubmit FROM assignments WHERE batch_id=? ORDER BY created_at DESC').all(batch.id):[];
  const attendance=canRead('attendance.manage')?db.prepare('SELECT a.schedule_id AS scheduleId,a.student_id AS studentId,a.status FROM attendance a JOIN class_schedules cs ON cs.id=a.schedule_id WHERE cs.batch_id=?').all(batch.id):[];
  const materials=canRead('lms.manage')||req.user.role==='trainer'?db.prepare(`SELECT m.id,m.title,m.material_type AS type,m.external_url AS url,m.file_id AS fileId
    FROM learning_materials m WHERE m.course_id=? ORDER BY m.created_at DESC`).all(batch.course_id):[];
  res.json({batch:{id:batch.id,name:batch.name,courseId:batch.course_id},students,classes,assignments,attendance,materials,
    permissions:Object.fromEntries(['students.read','batches.manage','assignments.manage','attendance.manage','lms.manage','assessments.manage'].map(p=>[p,canRead(p)]))});
});
router.get('/batches/:id/students/:studentId',(req,res)=>{
  const b=batchFor(req,res,req.params.id,'students.read');if(!b)return;
  const s=db.prepare(`SELECT s.id,s.qualification,s.passout_year AS passoutYear,s.city,s.profile_json AS profile,
    u.full_name AS name,u.email,u.phone FROM batch_students bs JOIN students s ON s.id=bs.student_id
    JOIN users u ON u.id=s.user_id WHERE bs.batch_id=? AND s.id=?`).get(b.id,req.params.studentId);
  if(!s)return fail(res,404,'Student not found in this batch.');
  s.profile=JSON.parse(s.profile);
  const items=db.prepare('SELECT section,data_json FROM student_profile_items WHERE student_id=?').all(s.id)
    .map(x=>({section:x.section,data:JSON.parse(x.data_json)}));
  const attendance=db.prepare(`SELECT cs.topic,cs.starts_at AS startsAt,a.status FROM attendance a
    JOIN class_schedules cs ON cs.id=a.schedule_id WHERE a.student_id=? AND cs.batch_id=?`).all(s.id,b.id);
  const grades=db.prepare(`SELECT a.title,s.score,s.status,s.feedback FROM assignment_submissions s
    JOIN assignments a ON a.id=s.assignment_id WHERE s.student_id=? AND a.batch_id=?`).all(s.id,b.id);
  const resumes=db.prepare(`SELECT f.id,f.original_name AS name FROM student_resumes r
    JOIN uploaded_files f ON f.id=r.file_id JOIN students s ON s.id=r.student_id
    WHERE r.student_id=? AND f.owner_id=s.user_id AND f.status='Available'`).all(s.id);
  const assessments=db.prepare(`SELECT a.title,at.score,at.max_score AS maxScore,at.status FROM assessment_attempts at
    JOIN assessments a ON a.id=at.assessment_id WHERE at.student_id=? AND a.batch_id=? ORDER BY at.started_at DESC`).all(s.id,b.id);
  const certificates=db.prepare(`SELECT c.certificate_number AS number,co.name AS course,c.status,c.issued_at AS issuedAt
    FROM certificates c JOIN courses co ON co.id=c.course_id WHERE c.student_id=? AND c.course_id=?`).all(s.id,b.course_id);
  const fees=allowed(req.user,b,'billing.read')?db.prepare(`SELECT i.invoice_number AS number,i.status,i.due_at AS dueAt FROM invoices i
    WHERE i.student_id=? ORDER BY i.issued_at DESC`).all(s.id):[];
  const feedback=db.prepare(`SELECT f.notes,f.created_at AS createdAt,u.full_name AS author FROM training_feedback f
    JOIN users u ON u.id=f.author_id WHERE f.batch_id=? AND f.student_id=? ORDER BY f.created_at DESC`).all(b.id,s.id);
  res.json({student:s,items,attendance,grades,resumes,assessments,certificates,fees,feedback,canGiveFeedback:allowed(req.user,b,'placements.manage')});
});
router.post('/batches/:id/students/:studentId/feedback',(req,res)=>{
  const b=batchFor(req,res,req.params.id,'placements.manage');if(!b)return;
  if(!db.prepare("SELECT 1 FROM batch_students WHERE batch_id=? AND student_id=? AND status='Active'").get(b.id,req.params.studentId))
    return fail(res,404,'Student not found in this batch.');
  const notes=String(req.body.notes||'').trim();
  if(!notes||notes.length>4000)return fail(res,400,'Enter feedback of up to 4000 characters.');
  const id=randomUUID();
  db.prepare('INSERT INTO training_feedback(id,batch_id,student_id,author_id,notes) VALUES(?,?,?,?,?)')
    .run(id,b.id,req.params.studentId,req.user.id,notes);
  audit(req,'create','training_feedback',id,{batchId:b.id,studentId:req.params.studentId});
  res.status(201).json({id});
});
router.post('/batches/:id/classes',(req,res)=>{
  const b=batchFor(req,res,req.params.id,'batches.manage');if(!b)return;
  const d=zodParse(schemas.schedule,req.body);
  if(Date.parse(d.endsAt)<=Date.parse(d.startsAt))return fail(res,400,'Class end must follow its start.');
  const clash=db.prepare(`SELECT 1 FROM class_schedules cs JOIN batches b ON b.id=cs.batch_id
    WHERE cs.status='Scheduled' AND cs.starts_at<? AND cs.ends_at>? AND
    (b.id=? OR (? IS NOT NULL AND b.trainer_id=?) OR (? IS NOT NULL AND b.classroom_id=?)) LIMIT 1`)
    .get(d.endsAt,d.startsAt,b.id,b.trainer_id,b.trainer_id,b.classroom_id,b.classroom_id);
  if(clash)return fail(res,409,'The batch, trainer or classroom already has a class then.');
  const id=randomUUID();
  db.prepare('INSERT INTO class_schedules(id,batch_id,topic,starts_at,ends_at,meeting_url,room_name,created_by) VALUES(?,?,?,?,?,?,?,?)')
    .run(id,b.id,d.topic,d.startsAt,d.endsAt,d.meetingUrl||null,d.roomName||null,req.user.id);
  audit(req,'schedule_class','class_schedule',id,{batchId:b.id});res.status(201).json({id});
});
router.post('/batches/:id/assignments',(req,res)=>{
  const b=batchFor(req,res,req.params.id,'assignments.manage');if(!b)return;
  const d=zodParse(schemas.assignment,req.body),id=randomUUID();
  db.prepare('INSERT INTO assignments(id,batch_id,title,instructions,due_at,allow_resubmit,created_by) VALUES(?,?,?,?,?,?,?)')
    .run(id,b.id,d.title,d.instructions,d.dueAt||null,Number(d.allowResubmit),req.user.id);
  audit(req,'create','assignment',id,{batchId:b.id});res.status(201).json({id});
});
router.post('/assignments/:id/questions',(req,res)=>{
  const a=db.prepare('SELECT batch_id FROM assignments WHERE id=?').get(req.params.id);
  if(!a)return fail(res,404,'Assignment not found.');
  if(!batchFor(req,res,a.batch_id,'assignments.manage'))return;
  const prompt=String(req.body.prompt||'').trim(),type=String(req.body.questionType||'MCQ'),
    answer=String(req.body.correctAnswer||'').trim(),points=Number(req.body.points||1),
    choices=Array.isArray(req.body.choices)?req.body.choices.map(x=>String(x).trim()).filter(Boolean):[];
  if(prompt.length<2||prompt.length>8000||!['MCQ','Text'].includes(type)||!answer||answer.length>2000||
    !Number.isInteger(points)||points<1||points>100||type==='MCQ'&&(choices.length<2||choices.length>8||!choices.includes(answer)||choices.some(x=>x.length>2000)))
    return fail(res,400,'Enter a valid question, answer and points.');
  const id=randomUUID(),position=db.prepare('SELECT COALESCE(MAX(position),-1)+1 n FROM assignment_questions WHERE assignment_id=?').get(req.params.id).n;
  db.prepare('INSERT INTO assignment_questions(id,assignment_id,prompt,question_type,choices_json,correct_answer,points,position) VALUES(?,?,?,?,?,?,?,?)')
    .run(id,req.params.id,prompt,type,JSON.stringify(type==='MCQ'?choices:[]),answer,points,position);
  audit(req,'create','assignment_question',id,{assignmentId:req.params.id});res.status(201).json({id});
});
router.get('/assignments/:id/submissions',(req,res)=>{
  const a=db.prepare('SELECT batch_id FROM assignments WHERE id=?').get(req.params.id);
  if(!a||!batchFor(req,res,a.batch_id,'assignments.manage')){if(!a)fail(res,404,'Assignment not found.');return}
  res.json({items:db.prepare(`SELECT s.id,u.full_name AS studentName,s.answer_text AS answer,s.status,s.score,s.feedback,s.file_id AS fileId
    FROM assignment_submissions s JOIN students st ON st.id=s.student_id JOIN users u ON u.id=st.user_id WHERE s.assignment_id=?`).all(req.params.id)});
});
router.patch('/submissions/:id',(req,res)=>{
  const sub=db.prepare('SELECT s.*,a.batch_id,st.user_id FROM assignment_submissions s JOIN assignments a ON a.id=s.assignment_id JOIN students st ON st.id=s.student_id WHERE s.id=?').get(req.params.id);
  if(!sub)return fail(res,404,'Submission not found.');
  if(!batchFor(req,res,sub.batch_id,'assignments.manage'))return;
  const d=zodParse(schemas.grade,req.body);
  db.transaction(()=>{
    db.prepare("UPDATE assignment_submissions SET status=?,score=?,feedback=?,reviewed_by=?,reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?")
      .run(d.status,d.score??null,d.feedback||null,req.user.id,sub.id);
    if(d.score!=null)db.prepare('INSERT INTO grades(id,student_id,assignment_submission_id,score,feedback,graded_by) VALUES(?,?,?,?,?,?)')
      .run(randomUUID(),sub.student_id,sub.id,d.score,d.feedback||null,req.user.id);
  })();
  notifyUser(sub.user_id,{category:'assignment',title:'Assignment feedback available',body:'Your assignment has been reviewed.'});
  res.json({ok:true});
});
router.post('/batches/:id/attendance',(req,res)=>{
  const b=batchFor(req,res,req.params.id,'attendance.manage');if(!b)return;
  const {scheduleId,records}=req.body;
  if(!Array.isArray(records)||records.length>500||!db.prepare('SELECT 1 FROM class_schedules WHERE id=? AND batch_id=?').get(scheduleId,b.id))
    return fail(res,400,'Choose a class in this batch.');
  const members=new Set(db.prepare("SELECT student_id FROM batch_students WHERE batch_id=? AND status='Active'").all(b.id).map(x=>x.student_id));
  if(records.some(r=>!members.has(r.studentId)||!['Present','Absent','Late','Excused'].includes(r.status)))return fail(res,400,'Invalid attendance record.');
  db.transaction(()=>{for(const r of records)db.prepare(`INSERT INTO attendance(id,schedule_id,student_id,status,marked_by) VALUES(?,?,?,?,?)
    ON CONFLICT(schedule_id,student_id) DO UPDATE SET status=excluded.status,marked_by=excluded.marked_by,marked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
    .run(randomUUID(),scheduleId,r.studentId,r.status,req.user.id)})();
  res.json({ok:true});
});
router.post('/batches/:id/students',(req,res)=>{
  const b=batchFor(req,res,req.params.id,'batches.manage');if(!b)return;
  const s=db.prepare('SELECT id,branch_id FROM students WHERE id=?').get(String(req.body.studentId||''));
  if(!s||s.branch_id!==b.branch_id)return fail(res,400,'Choose a student from this branch.');
  const existing=db.prepare("SELECT 1 FROM batch_students WHERE batch_id=? AND student_id=? AND status='Active'").get(b.id,s.id);
  const count=db.prepare("SELECT COUNT(*) n FROM batch_students WHERE batch_id=? AND status='Active'").get(b.id).n;
  if(!existing&&count>=b.capacity)return fail(res,409,'Batch is full.');
  db.transaction(()=>{
    db.prepare("INSERT INTO batch_students(batch_id,student_id) VALUES(?,?) ON CONFLICT(batch_id,student_id) DO UPDATE SET status='Active'").run(b.id,s.id);
    db.prepare("INSERT INTO enrollments(id,student_id,course_id,batch_id,status) VALUES(?,?,?,?,'Active') ON CONFLICT(student_id,course_id,batch_id) DO UPDATE SET status='Active'")
      .run(randomUUID(),s.id,b.course_id,b.id);
  })();
  audit(req,'enroll','batch',b.id,{studentId:s.id});res.status(201).json({ok:true});
});
router.get('/batches/:id/enrollment-options',(req,res)=>{
  const b=batchFor(req,res,req.params.id,'batches.manage');if(!b)return;
  res.json({items:db.prepare("SELECT s.id,u.full_name AS name FROM students s JOIN users u ON u.id=s.user_id WHERE s.branch_id=? AND u.status='Active' ORDER BY u.full_name").all(b.branch_id)});
});
function discussionScope(user,batch) {
  return user.role==='trainer'?{sql:" AND d.assigned_role='trainer' AND d.assigned_to=?",params:[user.id]}:{sql:'',params:[]};
}
router.get('/batches/:id/discussions',(req,res)=>{
  const b=batchFor(req,res,req.params.id,'support.manage');if(!b)return;
  const scope=discussionScope(req.user,b);
  const items=db.prepare(`SELECT d.id,d.topic,d.message,d.created_at AS createdAt,u.full_name AS studentName
    FROM learner_discussions d JOIN students s ON s.id=d.student_id JOIN users u ON u.id=s.user_id
    JOIN batch_students bs ON bs.student_id=s.id WHERE bs.batch_id=? AND bs.status='Active'
    AND d.visibility<>'Removed' AND (d.course_id IS NULL OR d.course_id=?)`+scope.sql+' ORDER BY d.created_at DESC LIMIT 150')
    .all(b.id,b.course_id,...scope.params);
  const replies=db.prepare('SELECT r.message,u.full_name AS authorName FROM learner_discussion_replies r JOIN users u ON u.id=r.author_user_id WHERE r.discussion_id=? ORDER BY r.created_at');
  for(const item of items)item.replies=replies.all(item.id);
  res.json({items});
});
router.post('/batches/:id/discussions/:discussionId/replies',(req,res)=>{
  const b=batchFor(req,res,req.params.id,'support.manage');if(!b)return;
  const scope=discussionScope(req.user,b);
  const thread=db.prepare(`SELECT d.id,s.user_id AS userId FROM learner_discussions d JOIN students s ON s.id=d.student_id
    JOIN batch_students bs ON bs.student_id=s.id WHERE bs.batch_id=? AND bs.status='Active' AND d.id=?
    AND d.visibility<>'Removed' AND (d.course_id IS NULL OR d.course_id=?)`+scope.sql)
    .get(b.id,req.params.discussionId,b.course_id,...scope.params);
  if(!thread)return fail(res,404,'Discussion unavailable.');
  const message=String(req.body.message||'').trim();
  if(!message||message.length>3000)return fail(res,400,'Enter a reply of up to 3000 characters.');
  db.prepare('INSERT INTO learner_discussion_replies(id,discussion_id,author_user_id,message) VALUES(?,?,?,?)')
    .run(randomUUID(),thread.id,req.user.id,message);
  notifyUser(thread.userId,{category:'learner_chat',title:'Your training team replied',body:'A reply is available in your discussion.'});
  res.status(201).json({ok:true});
});
router.get('/batches/:id/curriculum',(req,res)=>{
  const b=batchFor(req,res,req.params.id,'lms.manage');
  if(!b)return;
  const items=db.prepare('SELECT l.id,l.title,m.id AS moduleId,m.title AS moduleTitle FROM lessons l JOIN course_modules m ON m.id=l.module_id WHERE m.course_id=? ORDER BY m.position,l.position').all(b.course_id);
  res.json({items});
});
router.post('/batches/:id/lessons',(req,res)=>{
  const b=batchFor(req,res,req.params.id,'lms.manage');if(!b)return;
  const {moduleTitle,title,content}=req.body,moduleId=req.body.moduleId||null,duration=Number(req.body.durationMinutes)||null;
  if(moduleId&&!db.prepare('SELECT 1 FROM course_modules WHERE id=? AND course_id=?').get(moduleId,b.course_id))
    return fail(res,400,'Choose a module in this course.');
  if(!moduleId&&(typeof moduleTitle!=='string'||moduleTitle.trim().length<2||moduleTitle.length>180)||
    typeof title!=='string'||title.trim().length<2||title.length>180||typeof content!=='string'||content.length>20000)
    return fail(res,400,'Enter a module title, lesson title and valid content.');
  if(duration!==null&&(!Number.isInteger(duration)||duration<1||duration>1440))return fail(res,400,'Enter a valid duration.');
  const id=randomUUID();
  db.transaction(()=>{
    let target=moduleId;
    if(!target){
      target=randomUUID();
      const position=db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS n FROM course_modules WHERE course_id=?').get(b.course_id).n;
      db.prepare('INSERT INTO course_modules(id,course_id,title,position) VALUES(?,?,?,?)').run(target,b.course_id,moduleTitle.trim(),position);
    }
    const position=db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS n FROM lessons WHERE module_id=?').get(target).n;
    db.prepare('INSERT INTO lessons(id,module_id,title,content,position,duration_minutes,published) VALUES(?,?,?,?,?,?,1)').run(id,target,title.trim(),content.trim(),position,duration);
  })();
  audit(req,'create','lesson',id,{batchId:b.id});res.status(201).json({id});
});
router.post('/batches/:id/assessments',(req,res)=>{
  const b=batchFor(req,res,req.params.id,'assessments.manage');if(!b)return;
  const {title,category,questions}=req.body,duration=Number(req.body.durationMinutes);
  const moduleId=req.body.moduleId||null;
  if(moduleId&&!db.prepare('SELECT 1 FROM course_modules WHERE id=? AND course_id=?').get(moduleId,b.course_id))
    return fail(res,400,'Choose a module in this course.');
  if(typeof title!=='string'||title.trim().length<2||title.length>180||!['Upcoming Test','Contest','Practice'].includes(category)||
    !Number.isInteger(duration)||duration<1||duration>360||!Array.isArray(questions)||!questions.length||questions.length>100)
    return fail(res,400,'Enter valid assessment details and questions.');
  const normalized=questions.map(q=>({prompt:String(q.prompt||'').trim(),answer:String(q.correctAnswer||'').trim(),
    type:q.questionType==='Coding'?'Coding':'MCQ',choices:Array.isArray(q.choices)?q.choices.map(String).slice(0,8):[],
    explanation:String(q.explanation||'').slice(0,3000),points:Math.min(100,Math.max(1,Number(q.points)||1))}));
  if(normalized.some(q=>q.prompt.length<2||q.prompt.length>8000||!q.answer||q.answer.length>2000||
    q.type==='MCQ'&&(q.choices.length<2||!q.choices.includes(q.answer))))return fail(res,400,'Check each question and its correct answer.');
  const id=randomUUID();
  db.transaction(()=>{
    db.prepare('INSERT INTO assessments(id,course_id,batch_id,title,category,duration_minutes,published,created_by,module_id) VALUES(?,?,?,?,?,?,1,?,?)')
      .run(id,b.course_id,b.id,title.trim(),category,duration,req.user.id,moduleId);
    const add=db.prepare('INSERT INTO assessment_questions(id,assessment_id,prompt,question_type,choices_json,correct_answer,explanation,points,position) VALUES(?,?,?,?,?,?,?,?,?)');
    normalized.forEach((q,i)=>add.run(randomUUID(),id,q.prompt,q.type,JSON.stringify(q.choices),q.answer,q.explanation,q.points,i));
  })();
  audit(req,'create','assessment',id,{batchId:b.id});res.status(201).json({id});
});
router.get('/batches/:id/assessments',(req,res)=>{
  const b=batchFor(req,res,req.params.id,'assessments.manage');if(!b)return;
  res.json({items:db.prepare('SELECT id,title,category,duration_minutes AS durationMinutes,published FROM assessments WHERE batch_id=? ORDER BY created_at DESC').all(b.id)});
});
router.post('/batches/:id/materials',(req,res)=>{
  const b=batchFor(req,res,req.params.id,'lms.manage');if(!b)return;
  const {lessonId,title,materialType,externalUrl,fileId}=req.body;
  if(!db.prepare('SELECT 1 FROM lessons l JOIN course_modules m ON m.id=l.module_id WHERE l.id=? AND m.course_id=?').get(lessonId,b.course_id))
    return fail(res,400,'Choose a lesson in this course.');
  if(typeof title!=='string'||title.trim().length<2||title.length>180||!['video','pdf','ppt','code','sql','python','link','other'].includes(materialType))
    return fail(res,400,'Enter a title and material type.');
  if(externalUrl&&!/^https:\/\//i.test(externalUrl))return fail(res,400,'Links must use HTTPS.');
  if(!externalUrl&&!fileId)return fail(res,400,'Upload a file or enter an HTTPS link.');
  if(fileId&&!db.prepare("SELECT 1 FROM uploaded_files WHERE id=? AND owner_id=? AND purpose='course_material' AND status='Available'").get(fileId,req.user.id))
    return fail(res,400,'Material file unavailable.');
  const id=randomUUID();
  db.prepare('INSERT INTO learning_materials(id,lesson_id,course_id,file_id,title,material_type,external_url,created_by) VALUES(?,?,?,?,?,?,?,?)')
    .run(id,lessonId,b.course_id,fileId||null,title.trim(),materialType,externalUrl||null,req.user.id);
  res.status(201).json({id});
});
export default router;
