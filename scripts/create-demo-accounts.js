import { db } from '../src/database/connection.js';
import argon2 from 'argon2';
import { randomUUID } from 'node:crypto';

const accounts = [
  { email: 'admin@demo.test', password: 'DemoAdmin!2026Local', role: 'admin', name: 'Demo Admin' },
  { email: 'student@demo.test', password: 'DemoStudent!2026Local', role: 'student', name: 'Demo Student' }
];
if (db.prepare('SELECT 1 FROM users WHERE is_owner_admin=1').get()) throw new Error('An owner already exists.');
const hashes = await Promise.all(accounts.map(a => argon2.hash(a.password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 })));
db.transaction(() => {
  const branch = db.prepare("SELECT id FROM branches WHERE status='Active' LIMIT 1").get();
  if (!branch) throw new Error('No active branch.');
  accounts.forEach((a, i) => {
    if (db.prepare('SELECT 1 FROM users WHERE email=?').get(a.email)) throw new Error('Demo email already exists.');
    const id = randomUUID();
    const role = db.prepare('SELECT id FROM roles WHERE code=?').get(a.role);
    db.prepare("INSERT INTO users(id,email,password_hash,full_name,status,email_verified_at,is_owner_admin,branch_id) VALUES(?,?,?,?,'Active',strftime('%Y-%m-%dT%H:%M:%fZ','now'),?,?)")
      .run(id,a.email,hashes[i],a.name,Number(a.role==='admin'),branch.id);
    db.prepare('INSERT INTO user_roles(user_id,role_id) VALUES(?,?)').run(id,role.id);
    db.prepare('INSERT INTO notification_preferences(user_id) VALUES(?)').run(id);
    if (a.role==='student') db.prepare('INSERT INTO students(id,user_id,branch_id) VALUES(?,?,?)').run(randomUUID(),id,branch.id);
    db.prepare("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,metadata_json) VALUES(?,'demo_setup','user',?,'{}')").run(id,id);
  });
})();
db.close();
console.log('Local demo accounts created.');
