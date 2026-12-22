import { config } from '../src/config/env.js';
import nodemailer from 'nodemailer';

const errors=[];
if(!config.isProduction)errors.push('NODE_ENV must be production.');
const url=new URL(config.APP_BASE_URL);
if(url.hostname==='localhost'||url.hostname==='127.0.0.1'||url.hostname.endsWith('.example.com'))
  errors.push('Set APP_BASE_URL to the public HTTPS domain.');
if(process.env.DOMAIN&&process.env.DOMAIN!==url.hostname)errors.push('DOMAIN must match the APP_BASE_URL hostname.');
if(config.ADMIN_BOOTSTRAP_TOKEN)errors.push('Remove ADMIN_BOOTSTRAP_TOKEN in production and create the owner with setup:admin.');
if(config.RAZORPAY_KEY_ID&&!config.razorpayEnabled)errors.push('Razorpay key type must match PAYMENTS_LIVE and have a secret.');
if(config.razorpayEnabled&&!config.RAZORPAY_WEBHOOK_SECRET)errors.push('Configure a Razorpay webhook secret before accepting payments.');
if(errors.length){for(const error of errors)console.error(error);process.exitCode=1}
else{
  if(process.argv.includes('--smtp')){
    const transport=nodemailer.createTransport({host:config.SMTP_HOST,port:config.SMTP_PORT,
      secure:String(config.SMTP_SECURE).toLowerCase()==='true',
      auth:config.SMTP_USER?{user:config.SMTP_USER,pass:config.SMTP_PASSWORD}:undefined});
    try{await transport.verify();console.log('SMTP connection verified.')}
    catch(error){console.error('SMTP verification failed:',error.message);process.exitCode=1}
    finally{transport.close()}
  }
  console.log('Production configuration checked.');
  console.log('Online payments:',config.razorpayEnabled?(config.paymentsLiveRequested?'live':'test'):'disabled');
  console.log('AI tutor:',config.aiEnabled?'configured':'disabled');
  console.log('SMS:',config.smsEnabled?'configured':'disabled');
}
