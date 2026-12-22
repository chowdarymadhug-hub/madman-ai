import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'madman-app-'));
process.env.NODE_ENV='development';
process.env.HOST='127.0.0.1';process.env.PORT='3100';process.env.APP_BASE_URL='http://127.0.0.1:3100';
process.env.SESSION_SECRET='test-session-secret-with-sufficient-randomness-123456';
process.env.ADMIN_BOOTSTRAP_TOKEN='test-only-admin-bootstrap-code-that-is-long-enough-123456789';
process.env.DATABASE_PATH=path.join(tmp,'test.sqlite');process.env.UPLOAD_DIR=path.join(tmp,'uploads');process.env.BACKUP_DIR=path.join(tmp,'backups');
let app,db;
before(async()=>{const loaded=await import('../src/app.js');app=loaded.createApp();({db}=await import('../src/database/connection.js'));const {seedDatabase}=await import('../src/services/seed.js');seedDatabase();db.prepare('INSERT INTO course_categories(name) VALUES(?)').run('Test category');db.prepare("INSERT INTO courses(id,slug,name,category_id,status) VALUES('TEST-COURSE','test-course','Test course',(SELECT id FROM course_categories WHERE name='Test category'),'Published')").run()});
after(()=>{try{db?.close()}catch{}fs.rmSync(tmp,{recursive:true,force:true})});
test('public configuration, course listing and health are available',async()=>{
  const health=await request(app).get('/api/v1/health').expect(200);assert.equal(health.body.database,'connected');
  const config=await request(app).get('/api/v1/public/config').expect(200);assert.equal(config.body.institute.name,'Madman AI Technologies');
  const courses=await request(app).get('/api/v1/public/courses').expect(200);assert.ok(courses.body.items.length>0);
});
test('CSRF protection rejects writes without a session token',async()=>{
  await request(app).post('/api/v1/public/contact').send({name:'Test User',phone:'9876543210',message:'Test message'}).expect(403);
});
test('public contact and support forms persist server records',async()=>{
  const agent=request.agent(app);const token=(await agent.get('/api/v1/auth/csrf').expect(200)).body.csrfToken;
  const contact=await agent.post('/api/v1/public/contact').set('x-csrf-token',token).send({name:'Test User',email:'test@example.com',phone:'9876543210',message:'Please share course information.'}).expect(201);
  assert.match(contact.body.reference,/^MSG-/);
  const ticket=await agent.post('/api/v1/public/support-tickets').set('x-csrf-token',token).send({name:'Test User',email:'test@example.com',technology:'Python',description:'Help me understand the project structure.'}).expect(201);
  assert.match(ticket.body.reference,/^TKT-/);
  const tracked=await agent.post('/api/v1/public/support-tickets/lookup').set('x-csrf-token',token).send({email:'test@example.com',reference:ticket.body.reference}).expect(200);assert.equal(tracked.body.item.status,'Open');
  const career=await agent.post('/api/v1/public/job-applications').set('x-csrf-token',token).send({fullName:'Career Applicant',email:'career@example.com',qualification:'BSc',targetRole:'Data Engineer',consent:true}).expect(201);
  const savedCareer=db.prepare('SELECT qualification,target_role AS targetRole FROM job_applications WHERE reference=?').get(career.body.reference);assert.equal(savedCareer.qualification,'BSc');assert.equal(savedCareer.targetRole,'Data Engineer');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM contact_submissions').get().n,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM support_tickets').get().n,1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM job_applications').get().n,1);
});
test('owner Admin can sign in after secure bootstrap; public Admin signup is rejected',async()=>{
  const {default:argon2}=await import('argon2');
  const {randomUUID}=await import('node:crypto');
  const id=randomUUID(), hash=await argon2.hash('test-passphrase-longer-than-14');
  db.transaction(()=>{
    db.prepare("INSERT INTO users(id,email,password_hash,full_name,status,email_verified_at,is_owner_admin) VALUES(?,?,?,'Test Owner','Active',strftime('%Y-%m-%dT%H:%M:%fZ','now'),1)").run(id,'owner-test@example.com',hash);
    db.prepare("INSERT INTO user_roles(user_id,role_id) SELECT ?,id FROM roles WHERE code='admin'").run(id);
  })();
  const agent=request.agent(app),csrf=(await agent.get('/api/v1/auth/csrf').expect(200)).body.csrfToken;
  await agent.post('/api/v1/auth/register').set('x-csrf-token',csrf).send({role:'admin',fullName:'Other Admin',email:'other-admin@example.com',password:'test-passphrase-longer-than-14',consent:true}).expect(400);
  const denied=await agent.post('/api/v1/auth/login').set('x-csrf-token',csrf).send({email:'owner-test@example.com',password:'test-passphrase-longer-than-14',expectedPortal:'student'}).expect(403);
  assert.equal(denied.body.error.code,'PORTAL_MISMATCH');
  const signed=await agent.post('/api/v1/auth/login').set('x-csrf-token',csrf).send({email:'owner-test@example.com',password:'test-passphrase-longer-than-14'}).expect(200);
  assert.equal(signed.body.user.role,'admin');
  const dashboard=await agent.get('/api/v1/admin/dashboard').expect(200);assert.ok(dashboard.body.stats);
  await agent.post('/api/v1/auth/logout').set('x-csrf-token',signed.body.csrfToken).expect(200);
});

test('student sign-up submits an admission application and email verification activates the account',async()=>{
  const branch=db.prepare('SELECT id FROM branches WHERE status=\'Active\' LIMIT 1').get().id,course=db.prepare("SELECT id FROM courses WHERE status='Published' LIMIT 1").get().id;
  const agent=request.agent(app),csrf=(await agent.get('/api/v1/auth/csrf').expect(200)).body.csrfToken;
  const result=await agent.post('/api/v1/auth/register').set('x-csrf-token',csrf).send({role:'student',fullName:'New Student',email:'student-self@example.com',phone:'9876543212',password:'student-passphrase-long-14',branchId:branch,courseId:course,mode:'Online',consent:true}).expect(201);
  assert.match(result.body.message,/admission application/i);const token=new URL(result.body.developmentVerificationUrl).searchParams.get('token');
  await agent.post('/api/v1/auth/verify-email').set('x-csrf-token',csrf).send({token}).expect(200);
  assert.ok(db.prepare('SELECT 1 FROM students s JOIN users u ON u.id=s.user_id WHERE u.email=?').get('student-self@example.com'));
  assert.ok(db.prepare('SELECT 1 FROM admission_applications WHERE email=?').get('student-self@example.com'));
  const logged=await agent.post('/api/v1/auth/login').set('x-csrf-token',csrf).send({email:'student-self@example.com',password:'student-passphrase-long-14'}).expect(200);
  const dashboard=await agent.get('/api/v1/student/dashboard').expect(200);assert.equal(dashboard.body.admission.status,'Submitted');assert.equal(logged.body.user.role,'student');
  const studentId=db.prepare('SELECT id FROM students WHERE user_id=?').get(logged.body.user.id).id;
  await agent.get('/api/v1/student/attendance').expect(200);
  await agent.get('/api/v1/student/invoices').expect(200);
  await agent.get('/api/v1/student/payments').expect(200);
  await agent.get('/api/v1/student/certificates').expect(200);
  assert.equal((await agent.get('/api/v1/student/referrals').expect(200)).body.items.length,0);
  await agent.post('/api/v1/student/referrals').set('x-csrf-token',logged.body.csrfToken).send({friendName:'Referral Friend',friendEmail:'friend@example.com'}).expect(201);
  assert.equal((await agent.get('/api/v1/student/referrals').expect(200)).body.items[0].friendEmail,'friend@example.com');
  db.prepare("INSERT INTO enrollments(id,student_id,course_id,status) VALUES('test-enrollment',?,?, 'Active')").run(studentId,course);
  db.prepare("INSERT INTO student_course_grants(id,student_id,course_id,source) VALUES('test-legacy-grant',?,?,'Legacy')").run(studentId,course);
  const question=await agent.post('/api/v1/student/discussions').set('x-csrf-token',logged.body.csrfToken).send({topic:'Need class help',message:'Please explain the next assignment.',courseId:course}).expect(201);
  await agent.post(`/api/v1/student/discussions/${question.body.id}/replies`).set('x-csrf-token',logged.body.csrfToken).send({message:'I can add more details.'}).expect(201);
  const conversations=await agent.get('/api/v1/student/discussions').expect(200);assert.equal(conversations.body.items[0].topic,'Need class help');assert.equal(conversations.body.items[0].replies[0].message,'I can add more details.');
  const {default:PDFDocument}=await import('pdfkit');
  const pdf=new PDFDocument(),chunks=[];
  pdf.on('data',chunk=>chunks.push(chunk));
  const ready=new Promise(resolve=>pdf.on('end',resolve));
  pdf.text('Jane Doe').text('jane@example.com').moveDown().text('Education').text('BSc Computer Science').text('Example College').end();
  await ready;
  const tokenHeader=logged.body.csrfToken;
  const upload=await agent.post('/api/v1/files').set('x-csrf-token',tokenHeader).field('purpose','resume').attach('file',Buffer.concat(chunks),'resume.pdf').expect(201);
  const resume=await agent.post('/api/v1/student/resumes').set('x-csrf-token',tokenHeader).send({fileId:upload.body.file.id}).expect(201);
  const imported=await agent.post(`/api/v1/student/resumes/${resume.body.id}/apply-profile`).set('x-csrf-token',tokenHeader).send({}).expect(200);
  assert.ok(imported.body.updated>0);assert.ok(imported.body.added>0);
  const profile=await agent.get('/api/v1/student/profile').expect(200);
  assert.equal(profile.body.personal.email,'jane@example.com');
  assert.ok(profile.body.items.some(item=>item.section==='education'));
  const repeat=await agent.post(`/api/v1/student/resumes/${resume.body.id}/apply-profile`).set('x-csrf-token',tokenHeader).send({}).expect(200);
  assert.equal(repeat.body.added,0);
});
test('trainer self-registration remains inactive until Admin approval',async()=>{
  const branch=db.prepare('SELECT id FROM branches WHERE status=\'Active\' LIMIT 1').get().id,agent=request.agent(app),csrf=(await agent.get('/api/v1/auth/csrf').expect(200)).body.csrfToken;
  const result=await agent.post('/api/v1/auth/register').set('x-csrf-token',csrf).send({role:'trainer',fullName:'New Trainer',email:'trainer-self@example.com',phone:'9876543213',password:'trainer-passphrase-long-14',branchId:branch,consent:true}).expect(201);
  const token=new URL(result.body.developmentVerificationUrl).searchParams.get('token');await agent.post('/api/v1/auth/verify-email').set('x-csrf-token',csrf).send({token}).expect(200);
    const trainer=db.prepare("SELECT t.id,t.active,u.id userId FROM trainers t JOIN users u ON u.id=t.user_id WHERE u.email=?").get('trainer-self@example.com');assert.equal(trainer.active,0);
    const unapproved=request.agent(app),unapprovedCsrf=(await unapproved.get('/api/v1/auth/csrf')).body.csrfToken;
    await unapproved.post('/api/v1/auth/login').set('x-csrf-token',unapprovedCsrf).send({email:'trainer-self@example.com',password:'trainer-passphrase-long-14'}).expect(403);
  const owner=request.agent(app);let ownerCsrf=(await owner.get('/api/v1/auth/csrf').expect(200)).body.csrfToken;const signed=await owner.post('/api/v1/auth/login').set('x-csrf-token',ownerCsrf).send({email:'owner-test@example.com',password:'test-passphrase-longer-than-14',expectedPortal:'admin'}).expect(200);ownerCsrf=signed.body.csrfToken;
  await owner.patch(`/api/v1/admin/users/${trainer.userId}/status`).set('x-csrf-token',ownerCsrf).send({status:'Active'}).expect(200);assert.equal(db.prepare('SELECT active FROM trainers WHERE id=?').get(trainer.id).active,1);
  const trainerLogin=request.agent(app),trainerCsrf=(await trainerLogin.get('/api/v1/auth/csrf').expect(200)).body.csrfToken;await trainerLogin.post('/api/v1/auth/login').set('x-csrf-token',trainerCsrf).send({email:'trainer-self@example.com',password:'trainer-passphrase-long-14'}).expect(200);const dash=await trainerLogin.get('/api/v1/trainer/dashboard').expect(200);assert.equal(dash.body.stats.assignedBatches,0);
});

test('training workspace manages assigned learners, classes and assessments',async()=>{
  const trainer=request.agent(app),token=(await trainer.get('/api/v1/auth/csrf')).body.csrfToken;
  const login=await trainer.post('/api/v1/auth/login').set('x-csrf-token',token)
    .send({email:'trainer-self@example.com',password:'trainer-passphrase-long-14'}).expect(200);
  const csrf=login.body.csrfToken,base='/api/v1/training';
  const studentId=db.prepare("SELECT s.id FROM students s JOIN users u ON u.id=s.user_id WHERE u.email='student-self@example.com'").get().id;
  const profile=await trainer.get(base+'/profile').expect(200);
  await trainer.put(base+'/profile').set('x-csrf-token',csrf).send({theme:'Light',name:'New Trainer',phone:'9876543213',bio:'Java trainer',expertise:['Java']}).expect(200);
  assert.equal((await trainer.get(base+'/profile')).body.theme,'Light');
  const batch=await trainer.post(base+'/batches').set('x-csrf-token',csrf)
    .send({name:'Training test batch',courseId:'TEST-COURSE',mode:'Online',capacity:20,startDate:'2026-12-18'}).expect(201);
  const path=base+'/batches/'+batch.body.id;
  await trainer.post(path+'/students').set('x-csrf-token',csrf).send({studentId}).expect(201);
  const cls=await trainer.post(path+'/classes').set('x-csrf-token',csrf)
    .send({topic:'Java basics',startsAt:'2027-01-01T10:00:00.000Z',endsAt:'2027-01-01T11:00:00.000Z'}).expect(201);
  await trainer.post(path+'/classes').set('x-csrf-token',csrf)
    .send({topic:'Clash',startsAt:'2027-01-01T10:30:00.000Z',endsAt:'2027-01-01T11:30:00.000Z'}).expect(409);
  await trainer.post(path+'/attendance').set('x-csrf-token',csrf).send({scheduleId:cls.body.id,records:[{studentId,status:'Present'}]}).expect(200);
  await trainer.post(path+'/assignments').set('x-csrf-token',csrf).send({title:'Practice task',instructions:'Complete the exercise.'}).expect(201);
  await trainer.post(path+'/lessons').set('x-csrf-token',csrf).send({moduleTitle:'Basics',title:'Introduction',content:'Learn Java basics.'}).expect(201);
  await trainer.post(path+'/assessments').set('x-csrf-token',csrf).send({title:'Quiz',category:'Practice',durationMinutes:15,
    questions:[{prompt:'Which is a language?',questionType:'MCQ',choices:['Java','Table'],correctAnswer:'Java',points:1}]}).expect(201);
  const record=await trainer.get(path+'/students/'+studentId).expect(200);assert.equal(record.body.attendance[0].status,'Present');
  await trainer.post(path+'/students/'+studentId+'/feedback').set('x-csrf-token',csrf).send({notes:'Ready for project interviews.'}).expect(201);
  assert.equal((await trainer.get(path+'/students/'+studentId)).body.feedback[0].notes,'Ready for project interviews.');
  assert.ok((await trainer.get(path).expect(200)).body.assignments.length);
  db.prepare("INSERT INTO learner_discussions(id,student_id,course_id,topic,message,assigned_to,assigned_role) VALUES('test-discussion',?,'TEST-COURSE','Question','Please help',?,'trainer')")
    .run(studentId,login.body.user.id);
  assert.equal((await trainer.get(path+'/discussions').expect(200)).body.items[0].id,'test-discussion');
  await trainer.post(path+'/discussions/test-discussion/replies').set('x-csrf-token',csrf).send({message:'Here is the explanation.'}).expect(201);
  const other=db.prepare("SELECT id FROM batches WHERE id<>? LIMIT 1").get(batch.body.id);
  if(other)await trainer.get(base+'/batches/'+other.id).expect(404);
  const student=request.agent(app),sc=(await student.get('/api/v1/auth/csrf')).body.csrfToken;
  const sl=await student.post('/api/v1/auth/login').set('x-csrf-token',sc).send({email:'student-self@example.com',password:'student-passphrase-long-14'}).expect(200);
  await student.get(path).expect(403);
  assert.equal((await student.get('/api/v1/student/tests')).body.items.some(x=>x.title==='Quiz'),false);
  const admin=request.agent(app),ac=(await admin.get('/api/v1/auth/csrf')).body.csrfToken;
  const al=await admin.post('/api/v1/auth/login').set('x-csrf-token',ac).send({email:'owner-test@example.com',password:'test-passphrase-longer-than-14'}).expect(200);
  const ah=al.body.csrfToken,la='/api/v1/learner-access',sp=la+'/students/'+studentId;
  db.prepare("UPDATE courses SET fee_minor=150000 WHERE id='TEST-COURSE'").run();
  assert.ok((await admin.get(la+'/students').expect(200)).body.items.some(s=>s.id===studentId));
  const invoice=await admin.post(sp+'/invoices').set('x-csrf-token',ah).send({courseId:'TEST-COURSE'}).expect(201);
  await admin.post(sp+'/grants').set('x-csrf-token',ah).send({invoiceId:invoice.body.id}).expect(400);
  await admin.post(sp+'/invoices/'+invoice.body.id+'/record-payment').set('x-csrf-token',ah).send({reference:'TEST-RECEIPT-1'}).expect(200);
  await admin.post(sp+'/grants').set('x-csrf-token',ah).send({invoiceId:invoice.body.id}).expect(201);
  const plan=await admin.post(la+'/plans').set('x-csrf-token',ah).send({name:'Test subscription',feeMinor:100000,durationDays:30,courseIds:['TEST-COURSE']}).expect(201);
  const subInvoice=await admin.post(sp+'/invoices').set('x-csrf-token',ah).send({planId:plan.body.id}).expect(201);
  await admin.post(sp+'/invoices/'+subInvoice.body.id+'/record-payment').set('x-csrf-token',ah).send({reference:'TEST-RECEIPT-2'}).expect(200);
  const subscription=await admin.post(sp+'/grants').set('x-csrf-token',ah).send({invoiceId:subInvoice.body.id}).expect(201);
  await admin.post(sp+'/batches').set('x-csrf-token',ah).send({batchId:batch.body.id}).expect(201);
  assert.equal((await student.get('/api/v1/student/schedule').expect(200)).body.items[0].topic,'Java basics');
  assert.ok((await student.get('/api/v1/student/tests').expect(200)).body.items.some(x=>x.title==='Quiz'));
  const quiz=(await student.get('/api/v1/student/tests')).body.items.find(x=>x.title==='Quiz');
  const attempt=await student.post('/api/v1/student/tests/'+quiz.id+'/attempts').set('x-csrf-token',sl.body.csrfToken).send({}).expect(201);
  await admin.put(sp+'/features').set('x-csrf-token',ah).send({features:{tests:false}}).expect(200);
  await student.get('/api/v1/student/tests').expect(403);
  await student.get('/api/v1/student/invoices').expect(200);
  assert.equal((await student.get('/api/v1/student/access')).body.features.tests,false);
  await admin.put(sp+'/features').set('x-csrf-token',ah).send({features:{}}).expect(200);
  await admin.put(sp+'/subscriptions/'+subscription.body.id).set('x-csrf-token',ah).send({}).expect(200);
  await admin.put(sp+'/courses/TEST-COURSE').set('x-csrf-token',ah).send({action:'revoke'}).expect(200);
  assert.equal((await student.get('/api/v1/student/tests')).body.items.some(x=>x.title==='Quiz'),false);
  assert.equal((await student.get('/api/v1/student/schedule')).body.items.length,0);
  await student.get('/api/v1/student/tests/attempts/'+attempt.body.id).expect(404);
  await admin.put(sp+'/courses/TEST-COURSE').set('x-csrf-token',ah).send({action:'restore'}).expect(200);
  await student.get('/api/v1/student/tests/attempts/'+attempt.body.id).expect(200);
  const assignment=(await student.get('/api/v1/student/assignments').expect(200)).body.items.find(a=>a.title==='Practice task');
  assert.ok(assignment);
  const question=await trainer.post(base+'/assignments/'+assignment.id+'/questions').set('x-csrf-token',csrf)
    .send({prompt:'Choose a language',questionType:'MCQ',choices:['Java','Table'],correctAnswer:'Java',points:2}).expect(201);
  const detail=await student.get('/api/v1/student/assignments/'+assignment.id+'/questions').expect(200);
  assert.equal(detail.body.questions[0].correctAnswer,undefined);
  const answer=await student.post('/api/v1/student/assignments/'+assignment.id+'/questions/'+question.body.id+'/answer')
    .set('x-csrf-token',sl.body.csrfToken).send({answer:'Java'}).expect(200);
  assert.equal(answer.body.correct,true);
  assert.equal((await student.get('/api/v1/student/assignments')).body.items.find(a=>a.id===assignment.id).earnedMarks,2);
  const thread=await student.post('/api/v1/student/discussions').set('x-csrf-token',sl.body.csrfToken)
    .send({questionType:'course',courseId:'TEST-COURSE',topic:'Lesson help',message:'Please explain this lesson.'}).expect(201);
  assert.equal(thread.body.routedTo,'admin');
  assert.ok((await admin.get('/api/v1/admin/learner-chat').expect(200)).body.items.some(t=>t.id===thread.body.id));
  await admin.post('/api/v1/admin/learner-chat/'+thread.body.id+'/replies').set('x-csrf-token',ah)
    .send({message:'Here is the explanation.'}).expect(201);
  assert.equal((await student.get('/api/v1/student/discussions')).body.items.find(t=>t.id===thread.body.id).replies[0].message,'Here is the explanation.');
  assert.ok(Array.isArray((await student.get('/api/v1/student/dashboard').expect(200)).body.activity));
  await trainer.get(la+'/students').expect(403);
});

test('staff invitations can be resent and activated securely',async()=>{
  const owner=request.agent(app),csrf=(await owner.get('/api/v1/auth/csrf')).body.csrfToken;
  const login=await owner.post('/api/v1/auth/login').set('x-csrf-token',csrf)
    .send({email:'owner-test@example.com',password:'test-passphrase-longer-than-14'}).expect(200);
  const token=login.body.csrfToken,branch=db.prepare('SELECT id FROM branches LIMIT 1').get().id;
  const invited=await owner.post('/api/v1/admin/users/invite').set('x-csrf-token',token)
    .send({role:'trainer',fullName:'Invited Trainer',email:'invited-trainer@example.com',branchId:branch}).expect(201);
  await owner.patch('/api/v1/admin/users/'+invited.body.userId+'/status').set('x-csrf-token',token).send({status:'Active'}).expect(409);
  const resent=await owner.post('/api/v1/admin/users/'+invited.body.userId+'/resend-invitation')
    .set('x-csrf-token',token).send({}).expect(200);
  const old=new URL(invited.body.developmentInvitationUrl).searchParams.get('invite');
  const fresh=new URL(resent.body.developmentInvitationUrl).searchParams.get('invite');
  const guest=request.agent(app),guestToken=(await guest.get('/api/v1/auth/csrf')).body.csrfToken;
  const body={fullName:'Invited Trainer',password:'invited-trainer-password-14'};
  await guest.post('/api/v1/auth/complete-invitation').set('x-csrf-token',guestToken).send({...body,token:old}).expect(400);
  await guest.post('/api/v1/auth/complete-invitation').set('x-csrf-token',guestToken).send({...body,token:fresh}).expect(200);
  await guest.post('/api/v1/auth/login').set('x-csrf-token',guestToken)
    .send({email:'invited-trainer@example.com',password:body.password}).expect(200);
});

test('working professionals can verify and access their support portal',async()=>{
  const guest=request.agent(app),csrf=(await guest.get('/api/v1/auth/csrf')).body.csrfToken;
  const branch=db.prepare('SELECT id FROM branches LIMIT 1').get().id;
  const registered=await guest.post('/api/v1/auth/register').set('x-csrf-token',csrf).send({
    role:'professional',fullName:'Test Professional',email:'professional-test@example.com',
    phone:'9876543210',password:'professional-passphrase-14',branchId:branch,
    jobTitle:'Engineer',primaryTechnology:'Python',supportGoal:'Review deployment practices',consent:true
  }).expect(201);
  const token=new URL(registered.body.developmentVerificationUrl).searchParams.get('token');
  await guest.post('/api/v1/auth/verify-email').set('x-csrf-token',csrf).send({token}).expect(200);
  await guest.post('/api/v1/auth/login').set('x-csrf-token',csrf)
    .send({email:'professional-test@example.com',password:'professional-passphrase-14'}).expect(200);
  const dashboard=await guest.get('/api/v1/professional/dashboard').expect(200);
  assert.equal(dashboard.body.profile.primaryTechnology,'Python');
});

test('student account-only sign-up requires verification and matches the Student portal',async()=>{
  const agent=request.agent(app);
  const csrf=(await agent.get('/api/v1/auth/csrf').expect(200)).body.csrfToken;
  const email='account-only@example.com',password='account-only-test-password';
  const login=expectedPortal=>agent.post('/api/v1/auth/login').set('x-csrf-token',csrf).send({email,password,expectedPortal});
  const registered=await agent.post('/api/v1/auth/register').set('x-csrf-token',csrf)
    .send({role:'student',fullName:'Account Only Student',email,password,phone:'9876543219',consent:true}).expect(201);
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM admission_applications WHERE email=?').get(email).total,0);
  await login('student').expect(403);
  const token=new URL(registered.body.developmentVerificationUrl).searchParams.get('token');
  await agent.post('/api/v1/auth/verify-email').set('x-csrf-token',csrf).send({token}).expect(200);
  await login('trainer').expect(403);
  assert.equal((await login('student').expect(200)).body.user.role,'student');
  await agent.get('/api/v1/trainer/dashboard').expect(403);
});

test('Firebase sign-in rejects invalid credentials before creating a portal session',async()=>{
  const agent=request.agent(app);
  const csrf=(await agent.get('/api/v1/auth/csrf').expect(200)).body.csrfToken;
  await agent.post('/api/v1/auth/login/firebase').set('x-csrf-token',csrf)
    .send({idToken:'invalid',expectedPortal:'student'}).expect(401);
  assert.equal((await agent.get('/api/v1/auth/me').expect(200)).body.user,null);
});

test('admin pages require an authenticated admin session',async()=>{
  await request(app).get('/admin/users').expect(302).expect('Location','/admin-access');
  for(const [email,password,status] of [
    ['account-only@example.com','account-only-test-password',403],
    ['owner-test@example.com','test-passphrase-longer-than-14',200]
  ]){
    const agent=request.agent(app);
    const csrf=(await agent.get('/api/v1/auth/csrf').expect(200)).body.csrfToken;
    await agent.post('/api/v1/auth/login').set('x-csrf-token',csrf).send({email,password}).expect(200);
    await agent.get('/admin/users').expect(status);
  }
});
