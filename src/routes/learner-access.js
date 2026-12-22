import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { db } from '../database/connection.js';
import { requireAuth,requireRole,can,canAny,userBranchIds } from '../middleware/auth.js';
import { audit } from '../middleware/http.js';
import { reference } from '../services/validators.js';
import { portalFeatureKeys,portalFeatures,ensureCourseEnrollment } from '../services/learner-access.js';

const router=Router();
router.use(requireAuth,requireRole('admin'));
const fail=(res,status,message)=>res.status(status).json({error:{code:'LEARNER_ACCESS',message}});
function studentFor(req,res,permission='students.read'){
  const s=db.prepare('SELECT * FROM students WHERE id=?').get(req.params.id);
  if(!s||!can(req.user,permission,s.branch_id)||!can(req.user,'students.read',s.branch_id)){
    fail(res,404,'Student unavailable or outside your access.');return null;
  }
  return s;
}
function invoiceFor(studentId,invoiceId){
  return db.prepare(`SELECT i.*,p.status AS paymentStatus,x.course_id,x.plan_id,x.duration_days
    FROM invoices i JOIN payments p ON p.id=i.payment_id JOIN access_invoice_items x ON x.invoice_id=i.id
    WHERE i.id=? AND i.student_id=? AND p.student_id=? AND i.status='Paid' AND p.status='Paid'
    AND p.amount_minor=i.amount_minor AND p.currency=i.currency`).get(invoiceId,studentId,studentId);
}
router.get('/students',(req,res)=>{
  if(!canAny(req.user,'students.read')||!canAny(req.user,'billing.read'))return fail(res,403,'Student and billing read permissions are required.');
  const a=userBranchIds(req.user,'students.read'),b=userBranchIds(req.user,'billing.read');
  const branches=a===null?b:b===null?a:a.filter(id=>b.includes(id));
  const scope=branches===null?'1=1':branches.length?'s.branch_id IN ('+branches.map(()=>'?').join(',')+')':'0=1';
  const items=db.prepare(`SELECT s.id,u.full_name AS name,u.email,u.phone,u.status,br.name AS branch,u.created_at AS registeredAt,
    (SELECT COUNT(*) FROM effective_student_courses e WHERE e.student_id=s.id) AS accessibleCourses,
    (SELECT COUNT(*) FROM invoices i JOIN payments p ON p.id=i.payment_id WHERE i.student_id=s.id AND i.status='Paid' AND p.status='Paid') AS paidInvoices,
    (SELECT COUNT(*) FROM student_subscriptions sub WHERE sub.student_id=s.id AND sub.status='Active' AND sub.ends_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')) AS activeSubscriptions
    FROM students s JOIN users u ON u.id=s.user_id LEFT JOIN branches br ON br.id=s.branch_id
    WHERE ${scope} ORDER BY u.created_at DESC LIMIT 2000`).all(...(branches||[]));
  res.json({items});
});
router.get('/catalog',(req,res)=>{
  if(!canAny(req.user,'students.read'))return fail(res,403,'Student read permission is required.');
  const courses=db.prepare("SELECT id,name,fee_minor AS feeMinor,currency FROM courses WHERE status='Published' ORDER BY name").all();
  const plans=db.prepare('SELECT id,name,fee_minor AS feeMinor,currency,duration_days AS durationDays,active FROM subscription_plans ORDER BY name').all();
  const links=db.prepare('SELECT course_id AS courseId FROM subscription_plan_courses WHERE plan_id=?');
  for(const p of plans)p.courseIds=links.all(p.id).map(x=>x.courseId);
  res.json({courses,plans,features:portalFeatureKeys});
});
router.get('/students/:id',(req,res)=>{
  const s=studentFor(req,res);if(!s)return;
  if(!can(req.user,'billing.read',s.branch_id))return fail(res,403,'Billing read permission is required.');
  const student=db.prepare('SELECT u.full_name AS name,u.email,u.phone,u.status,s.qualification,s.city,s.profile_json AS profile FROM students s JOIN users u ON u.id=s.user_id WHERE s.id=?').get(s.id);
  student.profile=JSON.parse(student.profile);
  const profileItems=db.prepare('SELECT section,data_json AS data FROM student_profile_items WHERE student_id=? ORDER BY section,created_at').all(s.id)
    .map(x=>({section:x.section,data:JSON.parse(x.data)}));
  const resumes=db.prepare("SELECT f.id,f.original_name AS name FROM student_resumes r JOIN uploaded_files f ON f.id=r.file_id WHERE r.student_id=? AND f.status='Available'").all(s.id);
  const applications=db.prepare('SELECT reference,course_name AS courseName,status,created_at AS createdAt FROM admission_applications WHERE student_user_id=? ORDER BY created_at DESC').all(s.user_id);
  const invoices=db.prepare(`SELECT i.id,i.invoice_number AS number,i.description,i.amount_minor AS amountMinor,i.currency,i.status,
    p.status AS paymentStatus,p.method AS paymentMethod,x.course_id AS courseId,x.plan_id AS planId FROM invoices i LEFT JOIN payments p ON p.id=i.payment_id
    LEFT JOIN access_invoice_items x ON x.invoice_id=i.id WHERE i.student_id=? ORDER BY i.issued_at DESC`).all(s.id);
  const grants=db.prepare(`SELECT g.id,g.course_id AS courseId,c.name AS course,g.source,g.status,g.expires_at AS expiresAt,g.notes,g.invoice_id AS invoiceId
    FROM student_course_grants g JOIN courses c ON c.id=g.course_id WHERE g.student_id=? ORDER BY g.created_at DESC`).all(s.id);
  const subscriptions=db.prepare(`SELECT s.id,s.plan_id AS planId,p.name,s.starts_at AS startsAt,s.ends_at AS endsAt,s.status,s.invoice_id AS invoiceId
    FROM student_subscriptions s JOIN subscription_plans p ON p.id=s.plan_id WHERE s.student_id=? ORDER BY s.starts_at DESC`).all(s.id);
  const effective=db.prepare('SELECT course_id AS id FROM effective_student_courses WHERE student_id=?').all(s.id).map(x=>x.id);
  const blocked=db.prepare('SELECT course_id AS id FROM student_course_blocks WHERE student_id=?').all(s.id).map(x=>x.id);
  const batches=can(req.user,'batches.manage',s.branch_id)?db.prepare(`SELECT b.id,b.name,b.course_id AS courseId FROM batches b
    WHERE b.branch_id=? AND b.status IN ('Published','Active') ORDER BY b.start_date DESC`).all(s.branch_id):[];
  res.json({student,profileItems,resumes,batches,applications,invoices,grants,subscriptions,effective,blocked,features:portalFeatures(s.id),
    canManage:can(req.user,'students.manage',s.branch_id),canBill:can(req.user,'billing.manage',s.branch_id)});
});
router.post('/students/:id/batches',(req,res)=>{
  const s=studentFor(req,res,'students.manage');if(!s)return;
  if(!can(req.user,'batches.manage',s.branch_id))return fail(res,403,'Batch management permission is required.');
  const b=db.prepare("SELECT * FROM batches WHERE id=? AND branch_id=? AND status IN ('Published','Active')").get(String(req.body.batchId||''),s.branch_id);
  if(!b||!db.prepare('SELECT 1 FROM effective_student_courses WHERE student_id=? AND course_id=?').get(s.id,b.course_id))
    return fail(res,400,'Choose a batch for a course this student can access.');
  const count=db.prepare("SELECT COUNT(*) n FROM batch_students WHERE batch_id=? AND status='Active'").get(b.id).n;
  const existing=db.prepare("SELECT 1 FROM batch_students WHERE batch_id=? AND student_id=? AND status='Active'").get(b.id,s.id);
  if(!existing&&count>=b.capacity)return fail(res,409,'Batch is full.');
  db.transaction(()=>{
    db.prepare("INSERT INTO batch_students(batch_id,student_id) VALUES(?,?) ON CONFLICT(batch_id,student_id) DO UPDATE SET status='Active'").run(b.id,s.id);
    const enrollment=db.prepare('SELECT id FROM enrollments WHERE student_id=? AND course_id=? AND batch_id=?').get(s.id,b.course_id,b.id);
    if(enrollment)db.prepare("UPDATE enrollments SET status='Active' WHERE id=?").run(enrollment.id);
    else {
      const self=db.prepare('SELECT id FROM enrollments WHERE student_id=? AND course_id=? AND batch_id IS NULL LIMIT 1').get(s.id,b.course_id);
      if(self)db.prepare("UPDATE enrollments SET batch_id=?,status='Active' WHERE id=?").run(b.id,self.id);
      else db.prepare("INSERT INTO enrollments(id,student_id,course_id,batch_id,status) VALUES(?,?,?,?,'Active')").run(randomUUID(),s.id,b.course_id,b.id);
    }
  })();
  audit(req,'enroll','batch',b.id,{studentId:s.id});res.status(201).json({ok:true});
});
router.post('/plans',(req,res)=>{
  if(!can(req.user,'courses.manage'))return fail(res,403,'Course management permission is required.');
  const name=String(req.body.name||'').trim(),fee=Number(req.body.feeMinor),days=Number(req.body.durationDays);
  const ids=[...new Set(Array.isArray(req.body.courseIds)?req.body.courseIds.map(String):[])];
  if(name.length<2||name.length>120||!Number.isSafeInteger(fee)||fee<1||!Number.isInteger(days)||days<1||days>3650||!ids.length||ids.length>100||
    ids.some(id=>!db.prepare("SELECT 1 FROM courses WHERE id=? AND status='Published'").get(id)))return fail(res,400,'Enter a name, fee, duration and published courses.');
  const id=randomUUID();
  db.transaction(()=>{
    db.prepare('INSERT INTO subscription_plans(id,name,fee_minor,duration_days,created_by) VALUES(?,?,?,?,?)').run(id,name,fee,days,req.user.id);
    const add=db.prepare('INSERT INTO subscription_plan_courses(plan_id,course_id) VALUES(?,?)');for(const course of ids)add.run(id,course);
  })();
  audit(req,'create','subscription_plan',id);res.status(201).json({id});
});
router.post('/students/:id/invoices',(req,res)=>{
  const s=studentFor(req,res,'billing.manage');if(!s)return;
  const courseId=String(req.body.courseId||''),planId=String(req.body.planId||'');
  if(Boolean(courseId)===Boolean(planId))return fail(res,400,'Choose one course or subscription plan.');
  const item=courseId?db.prepare("SELECT name,fee_minor AS fee,currency FROM courses WHERE id=? AND status='Published'").get(courseId):
    db.prepare('SELECT name,fee_minor AS fee,currency,duration_days AS days FROM subscription_plans WHERE id=? AND active=1').get(planId);
  if(!item||item.fee<1)return fail(res,400,'Choose a paid course or active subscription plan.');
  const id=randomUUID(),paymentId=randomUUID(),number=reference('INV');
  db.transaction(()=>{
    db.prepare("INSERT INTO payments(id,reference,student_id,amount_minor,currency,method,status,purpose,created_by) VALUES(?,?,?,?,?,'manual','Pending',?,?)")
      .run(paymentId,reference('PAY'),s.id,item.fee,item.currency,item.name,req.user.id);
    db.prepare("INSERT INTO invoices(id,invoice_number,payment_id,student_id,amount_minor,currency,description,status) VALUES(?,?,?,?,?,?,?,'Issued')")
      .run(id,number,paymentId,s.id,item.fee,item.currency,item.name);
    db.prepare('INSERT INTO access_invoice_items(invoice_id,course_id,plan_id,duration_days) VALUES(?,?,?,?)').run(id,courseId||null,planId||null,item.days||null);
  })();
  audit(req,'issue','access_invoice',id,{studentId:s.id});res.status(201).json({id,number});
});
router.post('/students/:id/invoices/:invoiceId/record-payment',(req,res)=>{
  const s=studentFor(req,res,'billing.manage');if(!s)return;
  const proof=String(req.body.reference||'').trim();
  if(proof.length<3||proof.length>180)return fail(res,400,'Enter the bank or receipt reference for the verified payment.');
  const invoice=db.prepare(`SELECT i.id,i.payment_id FROM invoices i JOIN payments p ON p.id=i.payment_id
    JOIN access_invoice_items x ON x.invoice_id=i.id WHERE i.id=? AND i.student_id=? AND p.student_id=?
    AND i.status='Issued' AND p.status='Pending' AND p.method='manual'`).get(req.params.invoiceId,s.id,s.id);
  if(!invoice)return fail(res,404,'Pending manual invoice unavailable.');
  db.transaction(()=>{
    db.prepare("UPDATE payments SET status='Paid',paid_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),receipt_number=? WHERE id=?").run(proof,invoice.payment_id);
    db.prepare("UPDATE invoices SET status='Paid' WHERE id=?").run(invoice.id);
  })();
  audit(req,'record_verified_payment','invoice',invoice.id,{studentId:s.id});res.json({ok:true});
});
router.put('/students/:id/invoices/:invoiceId/item',(req,res)=>{
  const s=studentFor(req,res,'billing.manage');if(!s)return;
  const invoice=db.prepare('SELECT i.* FROM invoices i JOIN payments p ON p.id=i.payment_id WHERE i.id=? AND i.student_id=? AND p.student_id=?')
    .get(req.params.invoiceId,s.id,s.id);
  if(!invoice||db.prepare('SELECT 1 FROM access_invoice_items WHERE invoice_id=?').get(req.params.invoiceId))
    return fail(res,404,'Unlinked invoice unavailable.');
  const courseId=String(req.body.courseId||''),planId=String(req.body.planId||'');
  if(Boolean(courseId)===Boolean(planId))return fail(res,400,'Choose one course or subscription plan.');
  const item=courseId?db.prepare("SELECT fee_minor AS fee,currency FROM courses WHERE id=? AND status='Published'").get(courseId):
    db.prepare('SELECT fee_minor AS fee,currency,duration_days AS days FROM subscription_plans WHERE id=?').get(planId);
  if(!item||!item.fee||item.fee!==invoice.amount_minor||item.currency!==invoice.currency)
    return fail(res,400,'The invoice amount and currency must match the selected purchase.');
  db.prepare('INSERT INTO access_invoice_items(invoice_id,course_id,plan_id,duration_days) VALUES(?,?,?,?)')
    .run(invoice.id,courseId||null,planId||null,item.days||null);
  audit(req,'link_purchase','invoice',invoice.id,{studentId:s.id,courseId:courseId||null,planId:planId||null});res.json({ok:true});
});
router.post('/students/:id/grants',(req,res)=>{
  const s=studentFor(req,res,'students.manage');if(!s)return;
  const invoiceId=String(req.body.invoiceId||''),notes=String(req.body.notes||'').trim();
  const invoice=invoiceId?invoiceFor(s.id,invoiceId):null;
  if(invoiceId&&(!invoice||!can(req.user,'billing.read',s.branch_id)))return fail(res,400,'A verified paid invoice for this student is required.');
  if(invoiceId&&(db.prepare('SELECT 1 FROM student_course_grants WHERE invoice_id=?').get(invoiceId)||
    db.prepare('SELECT 1 FROM student_subscriptions WHERE invoice_id=?').get(invoiceId)))return fail(res,409,'This invoice has already been activated.');
  const courseId=invoice?.course_id||String(req.body.courseId||'');
  const plan=invoice?.plan_id?db.prepare('SELECT * FROM subscription_plans WHERE id=?').get(invoice.plan_id):null;
  if(!plan&&!db.prepare("SELECT 1 FROM courses WHERE id=? AND status='Published'").get(courseId))return fail(res,400,'Choose a published course.');
  if(!invoice&&(notes.length<3||notes.length>4000||req.body.complimentary!==true))return fail(res,400,'Complimentary access requires explicit approval and a reason.');
  const id=randomUUID(),now=new Date().toISOString();
  db.transaction(()=>{
    if(plan){
      const days=invoice.duration_days||plan.duration_days,ends=new Date(Date.now()+days*86400000).toISOString();
      db.prepare("INSERT INTO student_subscriptions(id,student_id,plan_id,invoice_id,starts_at,ends_at,granted_by) VALUES(?,?,?,?,?,?,?)")
        .run(id,s.id,plan.id,invoiceId,now,ends,req.user.id);
      for(const c of db.prepare('SELECT course_id FROM subscription_plan_courses WHERE plan_id=?').all(plan.id)){
        ensureCourseEnrollment(s.id,c.course_id);
        db.prepare('DELETE FROM student_course_blocks WHERE student_id=? AND course_id=?').run(s.id,c.course_id);
      }
    }else{
      db.prepare('INSERT INTO student_course_grants(id,student_id,course_id,source,invoice_id,notes,granted_by) VALUES(?,?,?,?,?,?,?)')
        .run(id,s.id,courseId,invoice?'Payment':'Complimentary',invoiceId||null,notes,req.user.id);
      ensureCourseEnrollment(s.id,courseId);
      db.prepare('DELETE FROM student_course_blocks WHERE student_id=? AND course_id=?').run(s.id,courseId);
    }
  })();
  audit(req,'grant','student_access',id,{studentId:s.id,invoiceId:invoiceId||null,courseId:plan?null:courseId});res.status(201).json({id});
});
router.put('/students/:id/courses/:courseId',(req,res)=>{
  const s=studentFor(req,res,'students.manage');if(!s)return;
  if(!['revoke','restore'].includes(req.body.action)||!db.prepare('SELECT 1 FROM courses WHERE id=?').get(req.params.courseId))return fail(res,400,'Choose a valid course and action.');
  if(req.body.action==='restore'){
    const grant=db.prepare(`SELECT g.id FROM student_course_grants g WHERE g.student_id=? AND g.course_id=?
      AND (g.expires_at IS NULL OR g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      AND (g.source<>'Payment' OR EXISTS(SELECT 1 FROM invoices i JOIN payments p ON p.id=i.payment_id WHERE i.id=g.invoice_id AND i.status='Paid' AND p.status='Paid'))`).all(s.id,req.params.courseId);
    const sub=db.prepare(`SELECT 1 FROM student_subscriptions s JOIN subscription_plan_courses pc ON pc.plan_id=s.plan_id
      JOIN invoices i ON i.id=s.invoice_id JOIN payments p ON p.id=i.payment_id WHERE s.student_id=? AND pc.course_id=?
      AND s.status='Active' AND s.ends_at>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND i.status='Paid' AND p.status='Paid'`).get(s.id,req.params.courseId);
    if(!grant.length&&!sub)return fail(res,400,'No current grant or paid subscription can be restored.');
    db.transaction(()=>{
      const restore=db.prepare("UPDATE student_course_grants SET status='Active' WHERE id=?");for(const g of grant)restore.run(g.id);
      db.prepare('DELETE FROM student_course_blocks WHERE student_id=? AND course_id=?').run(s.id,req.params.courseId);
    })();
    audit(req,'restore','student_course',req.params.courseId,{studentId:s.id});return res.json({ok:true});
  }
  db.transaction(()=>{
    db.prepare('INSERT OR IGNORE INTO student_course_blocks(student_id,course_id) VALUES(?,?)').run(s.id,req.params.courseId);
    db.prepare("UPDATE student_course_grants SET status='Revoked' WHERE student_id=? AND course_id=?").run(s.id,req.params.courseId);
  })();
  audit(req,'revoke','student_course',req.params.courseId,{studentId:s.id});res.json({ok:true});
});
router.put('/students/:id/subscriptions/:subscriptionId',(req,res)=>{
  const s=studentFor(req,res,'students.manage');if(!s)return;
  const result=db.prepare("UPDATE student_subscriptions SET status='Revoked' WHERE id=? AND student_id=?").run(req.params.subscriptionId,s.id);
  if(!result.changes)return fail(res,404,'Subscription not found.');
  audit(req,'revoke','student_subscription',req.params.subscriptionId,{studentId:s.id});res.json({ok:true});
});
router.put('/students/:id/features',(req,res)=>{
  const s=studentFor(req,res,'students.manage');if(!s)return;
  const features=Object.fromEntries(portalFeatureKeys.map(k=>[k,req.body.features?.[k]!==false]));
  db.prepare('INSERT INTO student_portal_controls(student_id,features_json,updated_by) VALUES(?,?,?) ON CONFLICT(student_id) DO UPDATE SET features_json=excluded.features_json,updated_by=excluded.updated_by')
    .run(s.id,JSON.stringify(features),req.user.id);
  audit(req,'update','student_portal_controls',s.id,{features});res.json({ok:true,features});
});
export default router;
