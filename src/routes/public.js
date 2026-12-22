import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { randomUUID } from 'node:crypto';
import { db } from '../database/connection.js';
import { institute } from '../config/institute.js';
import { config } from '../config/env.js';
import { asyncRoute,audit } from '../middleware/http.js';
import { reference,schemas,zodParse } from '../services/validators.js';
import { notifyUser } from '../services/notifications.js';

const router=Router();
const submitLimit=rateLimit({windowMs:15*60*1000,limit:12,standardHeaders:'draft-8',legacyHeaders:false,message:{error:{code:'RATE_LIMIT',message:'Please wait before submitting another request.'}}});
const admins=()=>db.prepare("SELECT id FROM users WHERE is_owner_admin=1 AND status='Active'").all().map(x=>x.id);
async function informAdmins(category,title,body){for(const id of admins())await notifyUser(id,{category,title,body,sendEmail:true})}
function honeypot(req,res){if(req.body.website){res.status(201).json({ok:true,reference:'Received'});return true}return false}
function activeBranch(requested){const rows=db.prepare("SELECT id FROM branches WHERE status='Active' ORDER BY city,name").all();if(requested)return rows.find(row=>row.id===String(requested))?.id||null;return rows.length===1?rows[0].id:null}

router.get('/config',(_req,res)=>res.json({institute,features:{onlinePayments:config.razorpayEnabled,emailConfigured:Boolean(process.env.SMTP_HOST&&process.env.SMTP_FROM),whatsappConfigured:false}}));
router.get('/courses',(_req,res)=>{
  const items=db.prepare(`SELECT c.id,c.slug,c.name,c.level,c.duration,c.short_description AS description,c.skills_json AS skills,c.fee_minor AS feeMinor,c.currency,cc.name AS category,(SELECT COUNT(*) FROM course_modules cm WHERE cm.course_id=c.id) AS moduleCount
    FROM courses c LEFT JOIN course_categories cc ON cc.id=c.category_id WHERE c.status='Published' ORDER BY cc.name,c.name`).all().map(x=>({...x,skills:JSON.parse(x.skills)}));
  res.json({items});
});
router.get('/branches',(_req,res)=>{
  const items=db.prepare(`SELECT id,code AS branchCode,name AS branchName,address,city,state,pincode,phone,email,latitude,longitude,modes_json AS modes FROM branches WHERE status='Active' ORDER BY city,name`).all().map(x=>({...x,modes:JSON.parse(x.modes)}));
  res.json({items});
});
router.get('/batches',(_req,res)=>{
  const items=db.prepare(`SELECT b.id,b.name AS batchName,b.mode,b.capacity,b.start_date AS startDate,b.end_date AS endDate,c.id AS courseId,c.name AS course,br.name AS branch,tr.full_name AS trainer
    FROM batches b JOIN courses c ON c.id=b.course_id JOIN branches br ON br.id=b.branch_id LEFT JOIN trainers t ON t.id=b.trainer_id LEFT JOIN users tr ON tr.id=t.user_id
    WHERE b.status='Published' AND c.status='Published' AND br.status='Active' AND b.start_date>=date('now') ORDER BY b.start_date`).all();
  res.json({items});
});
router.get('/jobs',(_req,res)=>res.json({items:db.prepare(`SELECT id,title,company,description,skills_json AS skills,location,experience,closes_at AS closesAt FROM job_opportunities WHERE published=1 AND (closes_at IS NULL OR closes_at>=date('now')) ORDER BY created_at DESC`).all().map(x=>({...x,skills:JSON.parse(x.skills)}))}));
router.get('/content',(_req,res)=>res.json({items:db.prepare('SELECT content_type AS contentType,slug,title,body_json AS body,position FROM site_content WHERE published=1 ORDER BY content_type,position').all().map(x=>({...x,body:JSON.parse(x.body)}))}));

router.post('/enquiries',submitLimit,asyncRoute(async(req,res)=>{
  if(honeypot(req,res))return;
  const data=zodParse(schemas.courseEnquiry,req.body),name=data.fullName||data.name,courseName=data.courseName||data.course||null,branchId=activeBranch(data.branchId);
  if(!data.phone)return res.status(400).json({error:{code:'VALIDATION',message:'Phone is required.'}});
  if(data.branchId&&!branchId)return res.status(400).json({error:{code:'BRANCH_INVALID',message:'Choose an available training centre.'}});
  if(!branchId&&db.prepare("SELECT COUNT(*) n FROM branches WHERE status='Active'").get().n>1)return res.status(400).json({error:{code:'BRANCH_REQUIRED',message:'Choose a training centre.'}});
  const id=randomUUID(),ref=reference('ENQ');
  db.prepare(`INSERT INTO course_enquiries(id,reference,full_name,email,phone,course_id,course_name,mode,branch_id,message) VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .run(id,ref,name,data.email,data.phone||'',data.courseId||null,courseName,data.mode||null,branchId,data.message||null);
  audit(req,'create','course_enquiry',id,{reference:ref});
  await informAdmins('admissions','New course enquiry',`${name} enquired about ${courseName||'a course'}. Reference ${ref}.`);
  res.status(201).json({ok:true,reference:ref,message:'Enquiry received. The institute will contact you.'});
}));

router.post('/contact',submitLimit,asyncRoute(async(req,res)=>{
  if(honeypot(req,res))return;
  const data=zodParse(schemas.contact,req.body),id=randomUUID(),ref=reference('MSG'),branchId=activeBranch(data.branchId);
  if(!data.phone)return res.status(400).json({error:{code:'VALIDATION',message:'Phone is required.'}});
  if(data.branchId&&!branchId)return res.status(400).json({error:{code:'BRANCH_INVALID',message:'Choose an available training centre.'}});
  if(!branchId&&db.prepare("SELECT COUNT(*) n FROM branches WHERE status='Active'").get().n>1)return res.status(400).json({error:{code:'BRANCH_REQUIRED',message:'Choose a training centre.'}});
  db.prepare('INSERT INTO contact_submissions(id,reference,full_name,email,phone,service,message,branch_id) VALUES(?,?,?,?,?,?,?,?)').run(id,ref,data.fullName||data.name,data.email,data.phone,data.service||null,data.message,branchId);
  audit(req,'create','contact_submission',id,{reference:ref});
  await informAdmins('enquiries','New contact request',`${data.fullName||data.name} sent a contact request. Reference ${ref}.`);
  res.status(201).json({ok:true,reference:ref,message:'Your message was received.'});
}));

router.post('/support-tickets',submitLimit,asyncRoute(async(req,res)=>{
  if(honeypot(req,res))return;
  const name=String(req.body.fullName||req.body.name||'').trim(),email=String(req.body.email||'').trim().toLowerCase(),phone=String(req.body.phone||'').trim();
  const technology=String(req.body.technology||'').trim(),subject=String(req.body.subject||`${technology} support request`).trim(),description=String(req.body.description||'').trim();
  if(name.length<2||name.length>120||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||technology.length<2||technology.length>80||subject.length<2||subject.length>180||description.length<5||description.length>5000)return res.status(400).json({error:{code:'VALIDATION',message:'Complete your name, email, technology and support details.'}});
  const branchId=activeBranch(req.body.branchId);
  if(!branchId)return res.status(400).json({error:{code:'BRANCH_REQUIRED',message:db.prepare("SELECT COUNT(*) n FROM branches WHERE status='Active'").get().n?'Choose a training centre for this support request.':'Support requests are temporarily unavailable because no active training centre is configured.'}});
  const id=randomUUID(),ref=reference('TKT');
  const priority=['Low','Normal','High','Urgent'].includes(req.body.priority)?req.body.priority:'Normal';
  db.prepare(`INSERT INTO support_tickets(id,reference,full_name,email,phone,branch_id,technology,category,subject,description,priority,consent_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).run(id,ref,name,email,phone||null,branchId,technology,String(req.body.category||'').slice(0,80),subject,description,priority);
  db.prepare('INSERT INTO ticket_history(ticket_id,from_status,to_status,note) VALUES(?,NULL,?,?)').run(id,'Open','Created from public support form');
  await informAdmins('support','New employee support request',`${name} submitted ticket ${ref}.`);
  res.status(201).json({ok:true,id,reference:ref,message:'Support request received. The team will follow up by email.'});
}));

router.post('/support-tickets/lookup',submitLimit,(req,res)=>{
  const email=String(req.body.email||'').trim().toLowerCase(),ticketRef=String(req.body.reference||'').trim().toUpperCase();
  if(!/^\S+@\S+\.\S+$/.test(email)||!/^TKT-[A-Z0-9-]{6,60}$/.test(ticketRef))return res.status(400).json({error:{code:'VALIDATION',message:'Enter the email address and ticket reference used when submitting the request.'}});
  const item=db.prepare('SELECT reference,technology,category,subject,status,created_at AS createdAt FROM support_tickets WHERE email=? COLLATE NOCASE AND reference=?').get(email,ticketRef);
  if(!item)return res.status(404).json({error:{code:'TICKET_NOT_FOUND',message:'No ticket matched that email and reference.'}});
  res.json({item});
});

router.post('/admissions',submitLimit,asyncRoute(async(req,res)=>{
  if(honeypot(req,res))return;
  const data=zodParse(schemas.admission,req.body),id=randomUUID(),ref=reference('ADM');
  if(data.courseId&&!db.prepare("SELECT 1 FROM courses WHERE id=? AND status='Published'").get(data.courseId))return res.status(400).json({error:{code:'COURSE_INVALID',message:'Choose an available course.'}});
  db.prepare(`INSERT INTO admission_applications(id,reference,full_name,email,phone,qualification,course_id,course_name,branch_id,mode,notes)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id,ref,data.fullName,data.email,data.phone||'',data.qualification||null,data.courseId||null,data.courseName||null,data.branchId||null,data.mode||null,data.notes||null);
  audit(req,'create','admission_application',id,{reference:ref});
  await informAdmins('admissions','New admission application',`${data.fullName} submitted an admission application. Reference ${ref}.`);
  res.status(201).json({ok:true,reference:ref,message:'Application received. The institute will contact you about counselling.'});
}));

router.post('/corporate-enquiries',submitLimit,asyncRoute(async(req,res)=>{
  if(honeypot(req,res))return;
  const data=req.body;
  const organization=String(data.organization||'').trim(),contact=String(data.contactName||data.name||'').trim(),email=String(data.email||'').trim().toLowerCase(),phone=String(data.phone||'').trim();
  if(organization.length<2||organization.length>160||contact.length<2||contact.length>120||!/^\S+@\S+\.\S+$/.test(email)||phone.length<8||phone.length>20)return res.status(400).json({error:{code:'VALIDATION',message:'Complete the required organisation and contact fields.'}});
  const branchId=activeBranch(data.branchId);
  if(data.branchId&&!branchId)return res.status(400).json({error:{code:'BRANCH_INVALID',message:'Choose an available training centre.'}});
  if(!branchId&&db.prepare("SELECT COUNT(*) n FROM branches WHERE status='Active'").get().n>1)return res.status(400).json({error:{code:'BRANCH_REQUIRED',message:'Choose a training centre.'}});
  const ref=reference('CORP');
  db.prepare(`INSERT INTO corporate_enquiries(id,reference,organization,contact_name,email,phone,team_size,technology,mode,branch_id,requirements)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(),ref,organization,contact,email,phone,data.teamSize?Number(data.teamSize):null,String(data.technology||'').slice(0,120),String(data.mode||'').slice(0,40),branchId,String(data.requirements||'').slice(0,3000));
  await informAdmins('corporate','New corporate training request',`${organization} submitted a corporate training request. Reference ${ref}.`);
  res.status(201).json({ok:true,reference:ref,message:'Corporate training request received.'});
}));

router.post('/job-applications',submitLimit,asyncRoute(async(req,res)=>{
  if(honeypot(req,res))return;
  const data=zodParse(schemas.jobApplication,req.body),job=data.jobId&&db.prepare('SELECT id,title FROM job_opportunities WHERE id=? AND published=1').get(data.jobId),branchId=activeBranch(data.branchId);
  if(data.jobId&&!job)return res.status(404).json({error:{code:'JOB_NOT_FOUND',message:'This opportunity is no longer available.'}});
  if(data.branchId&&!branchId)return res.status(400).json({error:{code:'BRANCH_INVALID',message:'Choose an available training centre.'}});
  if(!branchId&&db.prepare("SELECT COUNT(*) n FROM branches WHERE status='Active'").get().n>1)return res.status(400).json({error:{code:'BRANCH_REQUIRED',message:'Choose a training centre.'}});
  const ref=reference('JOB');
  db.prepare(`INSERT INTO job_applications(id,reference,job_id,student_id,full_name,email,qualification,target_role,resume_file_id,consent_at,branch_id)
    VALUES(?,?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),?)`).run(randomUUID(),ref,job?.id||null,null,data.fullName,data.email,data.qualification||null,data.targetRole||null,data.resumeFileId||null,branchId);
  res.status(201).json({ok:true,reference:ref,message:'Career interest registered. The institute will contact you.'});
}));

export default router;
