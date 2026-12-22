import { Router } from 'express';
import argon2 from 'argon2';
import { createHash,randomBytes,randomUUID,timingSafeEqual } from 'node:crypto';
import { db } from '../database/connection.js';
import { config } from '../config/env.js';
import { getAuthUser,requireAuth } from '../middleware/auth.js';
import { asyncRoute,issueCsrf,audit } from '../middleware/http.js';
import { sendConfiguredEmail,emailEnabled } from '../services/email.js';
import { reference,schemas,zodParse } from '../services/validators.js';

const router=Router();
const digest=value=>createHash('sha256').update(value).digest('hex');
const asyncSession=(method,req)=>new Promise((resolve,reject)=>req.session[method](e=>e?reject(e):resolve()));
function bad(status,code,message){const e=new Error(message);e.statusCode=status;e.code=code;return e}
function sessionView(user){return {id:user.id,email:user.email,fullName:user.fullName,phone:user.phone,role:user.role,roleLabel:user.roleLabel,branchId:user.branchId,isOwnerAdmin:user.isOwnerAdmin,permissions:user.permissions,permissionScopes:user.permissionScopes}}
const roleId=code=>db.prepare('SELECT id FROM roles WHERE code=?').get(code)?.id;
const mailHtml=(title,message,link)=>`<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#25213d"><h2>${title}</h2><p>${message}</p><p><a href="${link}" style="display:inline-block;padding:12px 18px;background:#7046bd;color:white;border-radius:8px;text-decoration:none">Continue securely</a></p><p>This link expires in 30 minutes. If you did not request this, ignore this message.</p></div>`;
const normalizePhone=value=>{let digits=String(value||'').replace(/[^0-9]/g,'');if(digits.length===10)digits='91'+digits;return `+${digits}`};
function findPhoneAccount(phone){const digits=phone.replace(/\D/g,''),variants=digits.startsWith('91')&&digits.length===12?[digits,digits.slice(2)]:[digits],expr="replace(replace(replace(replace(replace(phone,'+',''),' ',''),'-',''),'(',''),')','')";return db.prepare(`SELECT u.id,u.status,u.email_verified_at AS emailVerifiedAt,r.code AS role FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id WHERE ${expr} IN (${variants.map(()=>'?').join(',')}) ORDER BY CASE WHEN r.code='student' THEN 0 ELSE 1 END LIMIT 1`).get(...variants)}
async function deliverOtp(phone,code){if(!config.smsEnabled)throw bad(503,'SMS_NOT_CONFIGURED','Mobile OTP is unavailable until the institute configures its SMS provider. Use Login with Email instead.');const endpoint=`https://api.twilio.com/2010-04-01/Accounts/${config.TWILIO_ACCOUNT_SID}/Messages.json`,auth=Buffer.from(`${config.TWILIO_ACCOUNT_SID}:${config.TWILIO_AUTH_TOKEN}`).toString('base64');const form=new URLSearchParams({To:phone,From:config.TWILIO_FROM_NUMBER,Body:`Madman AI Technologies verification code: ${code}. It expires in 5 minutes. Do not share it.`});const response=await fetch(endpoint,{method:'POST',headers:{Authorization:`Basic ${auth}`,'Content-Type':'application/x-www-form-urlencoded'},body:form});if(!response.ok){const error=await response.text();console.error('SMS provider returned',response.status,error.slice(0,300));throw bad(502,'SMS_DELIVERY_FAILED','We could not deliver the verification code. Please try again later.')}}

router.get('/csrf',(req,res)=>{res.set('Cache-Control','no-store');res.json({csrfToken:issueCsrf(req)})});
router.get('/me',(req,res)=>{
  const user=getAuthUser(req.session?.userId);
  if(!user){if(req.session)delete req.session.userId;return res.json({user:null,csrfToken:issueCsrf(req)})}
  res.set('Cache-Control','no-store');res.json({user:sessionView(user),csrfToken:issueCsrf(req)});
});

router.post('/otp/request',asyncRoute(async(req,res)=>{
  const phone=normalizePhone(req.body.phone);if(!/^\+[1-9][0-9]{9,14}$/.test(phone))return res.status(400).json({error:{code:'PHONE_INVALID',message:'Enter a valid mobile number with country code.'}});
  if(!config.smsEnabled)return res.status(503).json({error:{code:'SMS_NOT_CONFIGURED',message:'Mobile OTP is unavailable until the institute configures its SMS provider. Use Login with Email instead.'}});
  const recent=db.prepare("SELECT created_at AS createdAt FROM auth_phone_otps WHERE phone=? AND created_at>datetime('now','-15 minutes') ORDER BY created_at DESC LIMIT 5").all(phone);if(recent.length>=5)return res.status(429).json({error:{code:'OTP_LIMIT',message:'Too many codes requested. Try again after 15 minutes.'}});if(recent[0]&&Date.now()-Date.parse(recent[0].createdAt)<60000)return res.status(429).json({error:{code:'OTP_COOLDOWN',message:'Wait one minute before requesting another code.'}});
  const existing=findPhoneAccount(phone);if(existing&&existing.role!=='student')return res.status(409).json({error:{code:'PHONE_IN_USE',message:'This number belongs to a non-student portal. Use email sign-in.'}});if(existing&&existing.status!=='Active')return res.status(403).json({error:{code:'ACCOUNT_NOT_READY',message:'Your student account is not active. Contact the institute.'}});
  const code=String(randomBytes(4).readUInt32BE(0)%1000000).padStart(6,'0'),id=randomUUID();db.prepare('INSERT INTO auth_phone_otps(id,phone,code_hash,intent,expires_at) VALUES(?,?,?,?,?)').run(id,phone,digest(`${id}:${code}`),existing?'login':'signup',new Date(Date.now()+5*60*1000).toISOString());
  try{await deliverOtp(phone,code)}catch(error){db.prepare('DELETE FROM auth_phone_otps WHERE id=?').run(id);throw error}res.json({ok:true,message:'Verification code sent. It expires in five minutes.',intent:existing?'login':'signup'});
}));
router.post('/otp/verify',asyncRoute(async(req,res)=>{
  const phone=normalizePhone(req.body.phone),code=String(req.body.code||'').trim();if(!/^\+[1-9][0-9]{9,14}$/.test(phone)||!/^\d{6}$/.test(code))return res.status(400).json({error:{code:'OTP_INVALID',message:'Enter the phone number and six-digit code.'}});
  const row=db.prepare("SELECT id,code_hash,intent,attempts FROM auth_phone_otps WHERE phone=? AND consumed_at IS NULL AND expires_at>? ORDER BY created_at DESC LIMIT 1").get(phone,new Date().toISOString());if(!row)return res.status(400).json({error:{code:'OTP_EXPIRED',message:'Code expired or was not found. Request a new one.'}});if(row.attempts>=5){db.prepare('UPDATE auth_phone_otps SET consumed_at=strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\') WHERE id=?').run(row.id);return res.status(429).json({error:{code:'OTP_ATTEMPTS',message:'Too many incorrect codes. Request another code.'}})}
  if(digest(`${row.id}:${code}`)!==row.code_hash){db.prepare('UPDATE auth_phone_otps SET attempts=attempts+1 WHERE id=?').run(row.id);return res.status(400).json({error:{code:'OTP_INVALID',message:'That code is incorrect.'}})}db.prepare("UPDATE auth_phone_otps SET consumed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(row.id);
  const existing=findPhoneAccount(phone);if(existing){if(existing.role!=='student')return res.status(409).json({error:{code:'PHONE_IN_USE',message:'This number belongs to a non-student portal. Use email sign-in.'}});if(existing.status!=='Active')return res.status(403).json({error:{code:'ACCOUNT_NOT_READY',message:'Your student account is not active yet.'}});db.prepare("UPDATE users SET phone_verified_at=COALESCE(phone_verified_at,strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE id=?").run(existing.id);await asyncSession('regenerate',req);req.session.userId=existing.id;req.session.csrfToken=issueCsrf(req);await asyncSession('save',req);return res.json({ok:true,intent:'login',user:sessionView(getAuthUser(existing.id)),csrfToken:req.session.csrfToken})}
  req.session.verifiedPhone=phone;req.session.verifiedPhoneAt=Date.now();await asyncSession('save',req);res.json({ok:true,intent:'signup',message:'Phone verified. Complete your Student profile to create your account.'});
}));
router.post('/register/phone',asyncRoute(async(req,res)=>{
  const phone=String(req.session?.verifiedPhone||'');if(!phone||Date.now()-Number(req.session.verifiedPhoneAt||0)>10*60*1000)return res.status(403).json({error:{code:'PHONE_VERIFICATION_REQUIRED',message:'Verify your mobile number first.'}});
  const data=zodParse(schemas.selfRegistration,{...req.body,role:'student',phone,consent:req.body.consent===true});if(data.consent!==true)return res.status(400).json({error:{code:'CONSENT_REQUIRED',message:'Accept the privacy notice to continue.'}});if(db.prepare('SELECT 1 FROM users WHERE email=? COLLATE NOCASE').get(data.email))return res.status(409).json({error:{code:'EMAIL_EXISTS',message:'An account already uses this email. Try Login with Email.'}});if(db.prepare('SELECT 1 FROM users WHERE phone=?').get(phone))return res.status(409).json({error:{code:'PHONE_IN_USE',message:'This number already has an account. Use Continue with OTP.'}});
  const branch=db.prepare("SELECT id FROM branches WHERE id=? AND status='Active'").get(data.branchId),course=db.prepare("SELECT id,name FROM courses WHERE id=? AND status='Published'").get(data.courseId);if(!branch||!course)return res.status(400).json({error:{code:'APPLICATION_REQUIRED',message:'Choose an available training centre and course.'}});
  const userId=randomUUID(),studentId=randomUUID(),applicationId=randomUUID(),hash=await argon2.hash(data.password,{type:argon2.argon2id,memoryCost:19456,timeCost:2,parallelism:1});db.transaction(()=>{db.prepare(`INSERT INTO users(id,email,password_hash,full_name,phone,status,phone_verified_at,branch_id) VALUES(?,?,?,?,?,'Active',strftime('%Y-%m-%dT%H:%M:%fZ','now'),?)`).run(userId,data.email,hash,data.fullName,phone,branch.id);db.prepare('INSERT INTO user_roles(user_id,role_id) VALUES(?,?)').run(userId,roleId('student'));db.prepare('INSERT INTO notification_preferences(user_id) VALUES(?)').run(userId);db.prepare('INSERT INTO students(id,user_id,branch_id) VALUES(?,?,?)').run(studentId,userId,branch.id);db.prepare(`INSERT INTO admission_applications(id,reference,full_name,email,phone,course_id,course_name,branch_id,mode,notes,student_user_id) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(applicationId,reference('ADM'),data.fullName,data.email,phone,course.id,course.name,branch.id,data.mode||null,'Mobile verified student signup',userId)});
  const emailToken=randomBytes(32).toString('base64url');
  db.prepare('UPDATE users SET email_verification_hash=?,email_verification_expires_at=? WHERE id=?').run(digest(emailToken),new Date(Date.now()+30*60*1000).toISOString(),userId);
  const link=`${config.APP_BASE_URL}/verify-email?token=${encodeURIComponent(emailToken)}`;
  if(emailEnabled())try{await sendConfiguredEmail({to:data.email,subject:'Verify your Madman AI Technologies email',text:`Verify your email: ${link}`})}catch(error){console.error('Verification email delivery failed:',error.message)}
  delete req.session.verifiedPhone;delete req.session.verifiedPhoneAt;await asyncSession('regenerate',req);req.session.userId=userId;req.session.csrfToken=issueCsrf(req);await asyncSession('save',req);audit(req,'register','user',userId,{role:'student',verifiedPhone:true});res.status(201).json({ok:true,message:'Student account created. Verify your email to enable email sign-in.',user:sessionView(getAuthUser(userId)),csrfToken:req.session.csrfToken});
}));

router.post('/login',asyncRoute(async(req,res)=>{
  const data=zodParse(schemas.login,req.body);
  const row=db.prepare(`SELECT u.id,u.email,u.password_hash,u.full_name,u.phone,u.status,u.email_verified_at,r.code AS role
    FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id WHERE u.email=? COLLATE NOCASE`).get(data.email);
  const ok=row?.password_hash?await argon2.verify(row.password_hash,data.password).catch(()=>false):false;
  if(!ok)return res.status(401).json({error:{code:'INVALID_CREDENTIALS',message:'Email or password was not recognized.'}});
  if(row.status!=='Active'||!row.email_verified_at)return res.status(403).json({error:{code:'ACCOUNT_NOT_READY',message:'Your account is not active yet. Check your email or contact the institute.'}});
  if(row.role==='trainer'&&!db.prepare('SELECT 1 FROM trainers WHERE user_id=? AND active=1').get(row.id))return res.status(403).json({error:{code:'TRAINER_APPROVAL_REQUIRED',message:'Your Trainer account is waiting for institute approval.'}});
  if(data.expectedPortal&&data.expectedPortal!==row.role)return res.status(403).json({error:{code:'PORTAL_MISMATCH',message:'This account does not have access to the selected portal.'}});
  await asyncSession('regenerate',req);
  req.session.userId=row.id;
  const user=getAuthUser(row.id);
  req.session.csrfToken=issueCsrf(req);
  await asyncSession('save',req);
  db.prepare("UPDATE users SET last_login_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(row.id);
  audit(req,'login','user',row.id);
  res.set('Cache-Control','no-store').json({user:sessionView(user),csrfToken:req.session.csrfToken});
}));

router.post('/logout',requireAuth,asyncRoute(async(req,res)=>{
  const id=req.user.id;
  audit(req,'logout','user',id);
  await asyncSession('destroy',req);
  res.clearCookie('madman.sid',{httpOnly:true,sameSite:'lax',secure:config.isProduction,path:'/'});
  res.json({ok:true});
}));

router.post('/register',asyncRoute(async(req,res)=>{
  const data=zodParse(schemas.selfRegistration,req.body);
  if(data.consent!==true)return res.status(400).json({error:{code:'CONSENT_REQUIRED',message:'Confirm that you agree to the privacy notice before creating an account.'}});
  if(!emailEnabled()&&config.isProduction)return res.status(503).json({error:{code:'EMAIL_NOT_CONFIGURED',message:'Account verification email is not configured yet. Please contact the institute.'}});
  if(db.prepare('SELECT 1 FROM users WHERE email=? COLLATE NOCASE').get(data.email))return res.status(409).json({error:{code:'EMAIL_EXISTS',message:'An account already uses this email.'}});
  let branch=null,course=null;
  if(['student','trainer','professional'].includes(data.role)&&data.branchId){branch=db.prepare("SELECT id FROM branches WHERE id=? AND status='Active'").get(data.branchId);if(!branch)return res.status(400).json({error:{code:'BRANCH_INVALID',message:'Choose an active training centre.'}})}
  if(data.role==='trainer'&&!branch)return res.status(400).json({error:{code:'BRANCH_REQUIRED',message:'Choose an active training centre for your Trainer application.'}});
  if(data.role==='professional'&&!branch)return res.status(400).json({error:{code:'BRANCH_REQUIRED',message:'Choose an active training centre for your Working Professional account.'}});
  if(data.role==='student'){
    if(!data.branchId||!data.courseId||!data.phone)return res.status(400).json({error:{code:'STUDENT_APPLICATION_REQUIRED',message:'Students must provide a phone number, training centre, and course to apply.'}});
    course=db.prepare("SELECT id,name FROM courses WHERE id=? AND status='Published'").get(data.courseId);if(!course)return res.status(400).json({error:{code:'COURSE_INVALID',message:'Choose a currently available course.'}});
  }
  let owner=false;
  if(data.role==='admin'){
    const secret=Buffer.from(config.ADMIN_BOOTSTRAP_TOKEN||''),given=Buffer.from(data.bootstrapCode||'');
    if(secret.length<32||given.length!==secret.length||!timingSafeEqual(given,secret))return res.status(403).json({error:{code:'ADMIN_BOOTSTRAP_INVALID',message:'The one-time Admin setup code is missing or invalid.'}});
    if(db.prepare('SELECT 1 FROM users WHERE is_owner_admin=1 LIMIT 1').get())return res.status(409).json({error:{code:'ADMIN_ALREADY_INITIALIZED',message:'Admin registration is closed. Ask the owner Admin for an invitation.'}});
    owner=true;
  }
  const token=randomBytes(32).toString('base64url'),userId=randomUUID(),expires=new Date(Date.now()+30*60*1000).toISOString();
  const passwordHash=await argon2.hash(data.password,{type:argon2.argon2id,memoryCost:19456,timeCost:2,parallelism:1});
  const studentId=data.role==='student'?randomUUID():null,applicationId=data.role==='student'?randomUUID():null;
  db.transaction(()=>{
    if(owner&&db.prepare('SELECT 1 FROM users WHERE is_owner_admin=1 LIMIT 1').get())throw bad(409,'ADMIN_ALREADY_INITIALIZED','Admin registration has already been completed.');
    db.prepare(`INSERT INTO users(id,email,password_hash,full_name,phone,status,email_verification_hash,email_verification_expires_at,branch_id,is_owner_admin)
      VALUES(?,?,?,?,?,'Pending',?,?,?,?)`).run(userId,data.email,passwordHash,data.fullName,data.phone||null,digest(token),expires,branch?.id||null,owner?1:0);
    db.prepare('INSERT INTO user_roles(user_id,role_id) VALUES(?,?)').run(userId,roleId(data.role));
    db.prepare('INSERT INTO notification_preferences(user_id,email_enabled,whatsapp_enabled) VALUES(?,1,0)').run(userId);
    if(data.role==='student'){
      db.prepare('INSERT INTO students(id,user_id,branch_id) VALUES(?,?,?)').run(studentId,userId,branch.id);
      db.prepare(`INSERT INTO admission_applications(id,reference,full_name,email,phone,course_id,course_name,branch_id,mode,notes,student_user_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(applicationId,reference('ADM'),data.fullName,data.email,data.phone,course.id,course.name,branch.id,data.mode||null,'Self-registration application',userId);
    }
    if(data.role==='trainer')db.prepare('INSERT INTO trainers(id,user_id,active) VALUES(?,?,0)').run(randomUUID(),userId);
    if(data.role==='professional')db.prepare('INSERT INTO professional_profiles(user_id,branch_id,job_title,employer,primary_technology,support_goal) VALUES(?,?,?,?,?,?)').run(userId,branch.id,data.jobTitle,data.employer,data.primaryTechnology,data.supportGoal);
  })();
  const link=`${config.APP_BASE_URL}/verify-email?token=${encodeURIComponent(token)}`;
  let delivered=false;
  if(emailEnabled())try{await sendConfiguredEmail({to:data.email,subject:'Verify your Madman AI Technologies account',text:`Verify your account: ${link}`,html:mailHtml('Verify your account','Verify your email to continue. Trainer accounts require institute approval before trainer access is enabled.',link)});delivered=true}catch(error){console.error('Registration email delivery failed:',error.message)}
  audit(req,'register','user',userId,{role:data.role,owner});
  const message=data.role==='student'?'Your Student account and admission application were created. Verify your email, then wait for the institute to approve your course admission.':data.role==='trainer'?'Your Trainer account request was received. Verify your email; the institute must approve Trainer access.':data.role==='professional'?'Your Working Professional account was created. Verify your email to open your work-support portal.':'Admin account created. Verify your email to activate the owner account.';
  const result={ok:true,message,delivered};if(config.NODE_ENV==='development'&&!delivered)result.developmentVerificationUrl=link;
  res.status(201).json(result);
}));

router.post('/register/employee-support',asyncRoute(async(req,res)=>{
  return res.status(403).json({error:{code:'INVITATION_REQUIRED',message:'Employee Support accounts must be invited by an Admin and assigned to a training centre.'}});
  const data=zodParse(schemas.employeeRegistration,req.body);
  if(!req.body.consent)return res.status(400).json({error:{code:'CONSENT_REQUIRED',message:'Confirm that you agree to the privacy notice before registering.'}});
  if(db.prepare('SELECT 1 FROM users WHERE email=? COLLATE NOCASE').get(data.email))return res.status(409).json({error:{code:'EMAIL_EXISTS',message:'An account already uses this email.'}});
  const token=randomBytes(32).toString('base64url'),userId=randomUUID(),hash=await argon2.hash(data.password,{type:argon2.argon2id,memoryCost:19456,timeCost:2,parallelism:1});
  const expires=new Date(Date.now()+30*60*1000).toISOString();
  db.transaction(()=>{
    db.prepare(`INSERT INTO users(id,email,password_hash,full_name,phone,status,email_verification_hash,email_verification_expires_at)
      VALUES(?,?,?,?,?,'Pending',?,?)`).run(userId,data.email,hash,data.fullName,data.phone||null,digest(token),expires);
    db.prepare('INSERT INTO user_roles(user_id,role_id) VALUES(?,?)').run(userId,roleId('employee_support'));
    db.prepare('INSERT INTO notification_preferences(user_id,email_enabled,whatsapp_enabled) VALUES(?,1,0)').run(userId);
  })();
  const link=`${config.APP_BASE_URL}/verify-email?token=${encodeURIComponent(token)}`;
  let delivered=false;
  if(emailEnabled()){try{await sendConfiguredEmail({to:data.email,subject:'Verify your Madman AI Technologies account',text:`Verify your account: ${link}`,html:mailHtml('Verify your account','Complete email verification to activate Employee Support access.',link)});delivered=true}catch(error){console.error('Verification email delivery failed:',error.message)}}
  audit(req,'register','user',userId,{role:'employee_support'});
  const response={ok:true,message:delivered?'Check your email for the verification link.':'Account created. Email delivery is not configured; ask the institute administrator to configure it.'};
  if(config.NODE_ENV==='development'&&!emailEnabled())response.developmentVerificationUrl=link;
  res.status(201).json(response);
}));

router.post('/verification/resend',asyncRoute(async(req,res)=>{
  const email=String(req.body.email||'').trim().toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254)return res.status(400).json({error:{code:'VALIDATION',message:'Enter a valid email address.'}});
  const user=db.prepare("SELECT id,email_verification_expires_at AS expires FROM users WHERE email=? COLLATE NOCASE AND email_verified_at IS NULL AND status IN ('Pending','Active')").get(email);
  if(user&&(!user.expires||Date.parse(user.expires)<Date.now()+29*60*1000)){
    const token=randomBytes(32).toString('base64url'),expires=new Date(Date.now()+30*60*1000).toISOString();
    db.prepare('UPDATE users SET email_verification_hash=?,email_verification_expires_at=? WHERE id=?').run(digest(token),expires,user.id);
    const link=`${config.APP_BASE_URL}/verify-email?token=${encodeURIComponent(token)}`;
    if(emailEnabled())try{await sendConfiguredEmail({to:email,subject:'Verify your Madman AI Technologies account',text:`Verify your account: ${link}`,html:mailHtml('Verify your account','Use this link to verify your email.',link)})}catch(error){console.error('Verification email delivery failed:',error.message)}
    if(config.NODE_ENV==='development'&&!emailEnabled())return res.json({ok:true,developmentVerificationUrl:link,message:'Development verification link generated.'});
  }
  res.json({ok:true,message:'If an unverified account matches, a verification email will be sent.'});
}));

router.post('/verify-email',asyncRoute(async(req,res)=>{
  const token=String(req.body.token||'');
  if(token.length<32||token.length>256)return res.status(400).json({error:{code:'TOKEN_INVALID',message:'Verification link is invalid or expired.'}});
  const row=db.prepare("SELECT id,status FROM users WHERE email_verification_hash=? AND email_verification_expires_at>? AND status IN ('Pending','Active')").get(digest(token),new Date().toISOString());
  if(!row)return res.status(400).json({error:{code:'TOKEN_INVALID',message:'Verification link is invalid or expired.'}});
  db.prepare(`UPDATE users SET email_verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),email_verification_hash=NULL,email_verification_expires_at=NULL,status='Active',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(row.id);
  audit(req,'verify_email','user',row.id);
  res.json({ok:true,message:'Email verified. You can now sign in.'});
}));

router.post('/password/forgot',asyncRoute(async(req,res)=>{
  const email=String(req.body.email||'').trim().toLowerCase();
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return res.status(400).json({error:{code:'VALIDATION',message:'Enter a valid email address.'}});
  const user=db.prepare("SELECT id,email FROM users WHERE email=? COLLATE NOCASE AND status='Active'").get(email);
  let preview;
  if(user){
    const token=randomBytes(32).toString('base64url'),expires=new Date(Date.now()+30*60*1000).toISOString();
    db.prepare('UPDATE users SET password_reset_hash=?,password_reset_expires_at=? WHERE id=?').run(digest(token),expires,user.id);
    const link=`${config.APP_BASE_URL}/reset-password?token=${encodeURIComponent(token)}`;
    if(emailEnabled())try{await sendConfiguredEmail({to:email,subject:'Password reset requested',text:`Reset your password: ${link}`,html:mailHtml('Reset your password','Use the secure link to choose a new password.',link)})}catch(error){console.error('Password reset email failed:',error.message)}
    if(config.NODE_ENV==='development'&&!emailEnabled())preview=link;
  }
  const result={ok:true,message:'If an active account matches that email, password reset instructions will be sent.'};
  if(preview)result.developmentResetUrl=preview;
  res.json(result);
}));

router.post('/password/reset',asyncRoute(async(req,res)=>{
  const token=String(req.body.token||''),password=String(req.body.password||'');
  if(token.length<32||password.length<14||password.length>128)return res.status(400).json({error:{code:'VALIDATION',message:'The reset link or new password is invalid.'}});
  const row=db.prepare("SELECT id FROM users WHERE password_reset_hash=? AND password_reset_expires_at>? AND status='Active'").get(digest(token),new Date().toISOString());
  if(!row)return res.status(400).json({error:{code:'TOKEN_INVALID',message:'Reset link is invalid or expired.'}});
  const hash=await argon2.hash(password,{type:argon2.argon2id,memoryCost:19456,timeCost:2,parallelism:1});
  const updated=db.prepare(`UPDATE users SET password_hash=?,password_reset_hash=NULL,password_reset_expires_at=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND password_reset_hash=? AND password_reset_expires_at>?`).run(hash,row.id,digest(token),new Date().toISOString());
  if(!updated.changes)return res.status(400).json({error:{code:'TOKEN_INVALID',message:'Reset link is invalid or expired.'}});
  db.prepare('DELETE FROM sessions WHERE sid IN (SELECT sid FROM sessions WHERE json_extract(sess,"$.userId")=?)').run(row.id);
  audit(req,'password_reset','user',row.id);
  res.json({ok:true,message:'Password changed. Sign in with your new password.'});
}));

router.post('/password/change',requireAuth,asyncRoute(async(req,res)=>{
  const currentPassword=String(req.body.currentPassword||''),newPassword=String(req.body.newPassword||'');
  if(newPassword.length<14||newPassword.length>128)return res.status(400).json({error:{code:'VALIDATION',message:'Use a new password with at least 14 characters.'}});
  const row=db.prepare('SELECT password_hash FROM users WHERE id=?').get(req.user.id);
  if(!row?.password_hash||!await argon2.verify(row.password_hash,currentPassword).catch(()=>false))return res.status(400).json({error:{code:'CURRENT_PASSWORD',message:'Current password is not correct.'}});
  const hash=await argon2.hash(newPassword,{type:argon2.argon2id,memoryCost:19456,timeCost:2,parallelism:1});
  db.prepare("UPDATE users SET password_hash=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(hash,req.user.id);
  db.prepare("DELETE FROM sessions WHERE sid<>? AND json_extract(sess,'$.userId')=?").run(req.sessionID,req.user.id);
  audit(req,'password_change','user',req.user.id);
  res.json({ok:true});
}));

router.post('/complete-invitation',asyncRoute(async(req,res)=>{
  const token=String(req.body.token||''),password=String(req.body.password||''),fullName=String(req.body.fullName||'').trim();
  if(token.length<32||password.length<14||password.length>128||fullName.length<2)return res.status(400).json({error:{code:'VALIDATION',message:'Invitation link or account details are invalid.'}});
  const row=db.prepare("SELECT id FROM users WHERE password_reset_hash=? AND password_reset_expires_at>? AND status='Invited'").get(digest(token),new Date().toISOString());
  if(!row)return res.status(400).json({error:{code:'TOKEN_INVALID',message:'Invitation link is invalid or expired.'}});
  const hash=await argon2.hash(password,{type:argon2.argon2id,memoryCost:19456,timeCost:2,parallelism:1});
  const updated=db.prepare(`UPDATE users SET full_name=?,password_hash=?,status='Active',email_verified_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),password_reset_hash=NULL,password_reset_expires_at=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND password_reset_hash=? AND status='Invited' AND password_reset_expires_at>?`).run(fullName,hash,row.id,digest(token),new Date().toISOString());
  if(!updated.changes)return res.status(400).json({error:{code:'TOKEN_INVALID',message:'Invitation link is invalid or expired.'}});
  // An invitation represents institute approval of the invited trainer.
  db.prepare('UPDATE trainers SET active=1 WHERE user_id=?').run(row.id);
  res.json({ok:true,message:'Account activated. You can now sign in.'});
}));

router.get('/notifications',requireAuth,(req,res)=>res.json({items:db.prepare('SELECT id,channel,title,body,category,read_at AS readAt,created_at AS createdAt FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100').all(req.user.id)}));
router.post('/notifications/:id/read',requireAuth,(req,res)=>{const result=db.prepare('UPDATE notifications SET read_at=strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\') WHERE id=? AND user_id=?').run(req.params.id,req.user.id);res.json({ok:result.changes>0})});
router.get('/profile',requireAuth,(req,res)=>{
  const user=db.prepare('SELECT id,email,full_name AS fullName,phone,branch_id AS branchId,created_at AS createdAt FROM users WHERE id=?').get(req.user.id);
  const student=db.prepare('SELECT id,qualification,passout_year AS passoutYear,city,profile_json AS profile FROM students WHERE user_id=?').get(req.user.id);
  res.json({user,student:student?{...student,profile:JSON.parse(student.profile)}:null});
});
router.put('/profile',requireAuth,asyncRoute(async(req,res)=>{
  const data=zodParse(schemas.profile,req.body);
  db.prepare(`UPDATE users SET full_name=?,phone=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(data.fullName,data.phone||null,req.user.id);
  const student=db.prepare('SELECT id,profile_json FROM students WHERE user_id=?').get(req.user.id);
  if(student){const profile={...JSON.parse(student.profile_json),city:data.city,qualification:data.qualification};db.prepare('UPDATE students SET city=?,qualification=?,profile_json=? WHERE id=?').run(data.city||null,data.qualification||null,JSON.stringify(profile),student.id)}
  audit(req,'update_profile','user',req.user.id);
  res.json({ok:true,user:getAuthUser(req.user.id)});
}));

export default router;
