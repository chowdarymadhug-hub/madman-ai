import nodemailer from 'nodemailer';
import { config } from '../config/env.js';
let transport;
export function emailEnabled(){return config.smtpEnabled}
export async function sendConfiguredEmail({to,subject,text,html}){
  if(!config.smtpEnabled)return {sent:false,reason:'Email provider is not configured.'};
  if(!transport)transport=nodemailer.createTransport({host:config.SMTP_HOST,port:config.SMTP_PORT,secure:String(config.SMTP_SECURE).toLowerCase()==='true',auth:config.SMTP_USER?{user:config.SMTP_USER,pass:config.SMTP_PASSWORD}:undefined});
  const result=await transport.sendMail({from:config.SMTP_FROM,to,subject,text,html});
  return {sent:true,messageId:result.messageId};
}
