import { randomUUID } from 'node:crypto';
import { db } from '../database/connection.js';
import { config } from '../config/env.js';
import { emailEnabled,sendConfiguredEmail } from './email.js';

export async function notifyUser(userId,{category='general',title,body,sendEmail=true,sendWhatsApp=false}={}){
  const user=db.prepare(`SELECT u.email,u.full_name,u.phone,np.email_enabled,np.whatsapp_enabled,np.marketing_consent_at FROM users u LEFT JOIN notification_preferences np ON np.user_id=u.id WHERE u.id=?`).get(userId);
  if(!user)return;
  const add=db.prepare(`INSERT INTO notifications(id,user_id,channel,title,body,category,delivery_status) VALUES(?,?,?,?,?,?,?)`);
  add.run(randomUUID(),userId,'in_app',title,body,category,'Sent');
  if(sendEmail&&user.email_enabled!==0){
    const status=emailEnabled()?'Queued':'Skipped';
    const id=randomUUID();add.run(id,userId,'email',title,body,category,status);
    if(status==='Queued'){
      try{await sendConfiguredEmail({to:user.email,subject:title,text:body});db.prepare("UPDATE notifications SET delivery_status='Sent' WHERE id=?").run(id)}
      catch(error){db.prepare("UPDATE notifications SET delivery_status='Failed' WHERE id=?").run(id);console.error('Email delivery failed:',error.message)}
    }
  }
  if(sendWhatsApp){
    const id=randomUUID();
    if(!user.phone||user.whatsapp_enabled!==1){add.run(id,userId,'whatsapp',title,body,category,'Skipped');return;}
    // Outbound business initiated messages require an approved template and prior opt-in.
    add.run(id,userId,'whatsapp',title,body,category,'Skipped');
  }
}

export function listNotifications(userId){return db.prepare('SELECT id,channel,title,body,category,read_at AS readAt,delivery_status AS deliveryStatus,created_at AS createdAt FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100').all(userId)}
