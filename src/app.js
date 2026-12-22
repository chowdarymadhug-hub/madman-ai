import { getAuthUser } from './middleware/auth.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import session from 'express-session';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { config } from './config/env.js';
import { projectRoot } from './config/env.js';
import { db } from './database/connection.js';
import './database/migrate.js';
import { SQLiteSessionStore } from './middleware/session-store.js';
import { csrfProtection, errorHandler, notFound } from './middleware/http.js';
import apiRouter from './routes/api.js';
import { razorpayWebhook } from './routes/payments.js';

export function createApp(){
  const app=express();
  app.disable('x-powered-by');
  if(config.isProduction)app.set('trust proxy',1);
  app.set('env',config.NODE_ENV);

  app.use(helmet({
    contentSecurityPolicy:{directives:{
      defaultSrc:["'self'"],baseUri:["'self'"],objectSrc:["'none'"],frameAncestors:["'none'"],
      scriptSrc:['https://www.gstatic.com','https://apis.google.com','https://www.google.com','https://www.recaptcha.net',"'self'","'unsafe-inline'",'https://unpkg.com','https://cdnjs.cloudflare.com','https://checkout.razorpay.com'],
      styleSrc:["'self'","'unsafe-inline'",'https://unpkg.com'],
      imgSrc:['https://www.gstatic.com','https://www.google.com',"'self'",'data:','blob:','https://*.tile.openstreetmap.org','https://tile.openstreetmap.org','https://server.arcgisonline.com','https://unpkg.com'],
      connectSrc:['https://identitytoolkit.googleapis.com','https://securetoken.googleapis.com','https://www.googleapis.com','https://www.google.com','https://www.recaptcha.net','https://madman-ai-technologies.firebaseapp.com',"'self'",'https://nominatim.openstreetmap.org','https://*.tile.openstreetmap.org','https://api.razorpay.com'],
      fontSrc:["'self'",'data:','https://unpkg.com'],frameSrc:['https://madman-ai-technologies.firebaseapp.com','https://www.google.com','https://www.recaptcha.net','https://recaptcha.google.com',"'self'",'https://api.razorpay.com','https://checkout.razorpay.com','https://www.youtube-nocookie.com','https://player.vimeo.com'],
      mediaSrc:["'self'",'blob:','https:']
    }},crossOriginEmbedderPolicy:false,crossOriginOpenerPolicy:{policy:'same-origin-allow-popups'}
  }));
  app.use('/api/v1/payments/webhook',express.raw({type:'application/json',limit:'256kb'}),razorpayWebhook);
  app.use(express.json({limit:'256kb'}));
  app.use(express.urlencoded({extended:false,limit:'256kb'}));
  app.use(session({
    name:'madman.sid',secret:config.SESSION_SECRET,resave:false,saveUninitialized:false,rolling:true,
    store:new SQLiteSessionStore({ttlMs:config.sessionTtlMs}),
    cookie:{httpOnly:true,sameSite:'lax',secure:config.isProduction,maxAge:config.sessionTtlMs,path:'/'}
  }));

  const authLimiter=rateLimit({windowMs:15*60*1000,limit:10,skip:()=>!config.isProduction,standardHeaders:'draft-8',legacyHeaders:false,message:{error:{code:'RATE_LIMIT',message:'Too many sign-in attempts. Please wait and try again.'}}});
  app.use('/api/v1/auth/login',authLimiter);
  app.use('/api/v1/auth/register',authLimiter);
  app.use(['/api/v1/auth/password/forgot','/api/v1/auth/password/reset','/api/v1/auth/verify-email','/api/v1/auth/complete-invitation'],rateLimit({windowMs:15*60*1000,limit:20,skip:()=>!config.isProduction,standardHeaders:'draft-8',legacyHeaders:false,message:{error:{code:'RATE_LIMIT',message:'Too many requests. Please wait and try again.'}}}));
  app.use('/api/v1/auth/verification/resend',rateLimit({windowMs:15*60*1000,limit:5,standardHeaders:'draft-8',legacyHeaders:false,message:{error:{code:'RATE_LIMIT',message:'Please wait before requesting another verification email.'}}}));
  app.get('/api/v1/health',(_req,res)=>{
    try{db.prepare('SELECT 1 FROM schema_migrations LIMIT 1').get();res.set('Cache-Control','no-store').json({status:'ok',version:'1.0.0',database:'connected'})}
    catch{res.status(503).json({status:'unavailable',database:'unavailable'})}
  });
  app.use('/api/v1',(_req,res,next)=>{res.set('Cache-Control','no-store');next()});
  app.use('/api/v1',csrfProtection,apiRouter);

  app.use('/assets',express.static(path.join(projectRoot,'assets'),{fallthrough:false,maxAge:config.isProduction?'1d':0,immutable:false,dotfiles:'deny'}));
  app.get(/^\/admin\/(overview|users|admissions|students|courses|batches|assessments|support-tickets|learner-chat|professional-support|billing|placements|branches|reports|audit-logs|backups)\/?$/,(req,res)=>{
    res.set('Cache-Control','no-store');
    const user=getAuthUser(req.session?.userId);
    if(!user)return res.redirect('/admin-access');
    if(user.role!=='admin')return res.status(403).send('Admin access required.');
    return res.sendFile(path.join(projectRoot,'index.html'));
  });
  app.get(['/', '/index.html','/student-access','/trainer-access','/staff-access','/admin-access','/verify-email','/reset-password'],(_req,res)=>res.sendFile(path.join(projectRoot,'index.html')));
  app.use('/storage',(_req,res)=>res.status(404).end());
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
