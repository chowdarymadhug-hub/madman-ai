import {db} from '../src/database/connection.js';
import argon2 from 'argon2';
import {randomUUID} from 'node:crypto';
if(db.prepare('SELECT 1 FROM users WHERE is_owner_admin=1').get()) throw new Error('Owner already exists');
const email='admin@demo.test';
const hash=await argon2.hash('DemoAdmin!2026Local',{type:argon2.argon2id,memoryCost:19456,timeCost:2,parallelism:1});
db.transaction(()=>{
 const id=randomUUID(), role=db.prepare("SELECT id FROM roles WHERE code='admin'").get();
 db.prepare("INSERT INTO users(id,email,password_hash,full_name,status,email_verified_at,is_owner_admin) VALUES(?,?,?,'Demo Admin','Active',strftime('%Y-%m-%dT%H:%M:%fZ','now'),1)").run(id,email,hash);
 db.prepare('INSERT INTO user_roles(user_id,role_id) VALUES(?,?)').run(id,role.id);
 db.prepare('INSERT INTO notification_preferences(user_id) VALUES(?)').run(id);
 db.prepare("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,metadata_json) VALUES(?,'demo_setup','user',?,'{}')").run(id,id);
})();
db.close();
console.log('Demo admin created in selected database.');
