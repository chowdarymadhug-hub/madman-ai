import {db} from '../src/database/connection.js';
import argon2 from 'argon2';
import {randomUUID} from 'node:crypto';
const email='trainer@demo.test', password='DemoTrainer!2026Local';
if(db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) throw new Error('Demo trainer already exists');
const hash=await argon2.hash(password,{type:argon2.argon2id,memoryCost:19456,timeCost:2,parallelism:1});
db.transaction(()=>{
 const id=randomUUID(), branch=db.prepare("SELECT id FROM branches WHERE status='Active' LIMIT 1").get(), role=db.prepare("SELECT id FROM roles WHERE code='trainer'").get();
 db.prepare("INSERT INTO users(id,email,password_hash,full_name,status,email_verified_at,branch_id) VALUES(?,?,?,'Demo Trainer','Active',strftime('%Y-%m-%dT%H:%M:%fZ','now'),?)").run(id,email,hash,branch.id);
 db.prepare('INSERT INTO user_roles(user_id,role_id) VALUES(?,?)').run(id,role.id);
 db.prepare('INSERT INTO trainers(id,user_id,active) VALUES(?,?,1)').run(randomUUID(),id);
 db.prepare('INSERT INTO notification_preferences(user_id) VALUES(?)').run(id);
 db.prepare("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,metadata_json) VALUES(?,'demo_setup','user',?,'{}')").run(id,id);
})();
db.close();
console.log('Demo trainer created');
