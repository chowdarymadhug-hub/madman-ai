import '../src/database/migrate.js';
import { seedDatabase } from '../src/services/seed.js';
import { db, closeDatabase } from '../src/database/connection.js';
import argon2 from 'argon2';
import { randomUUID } from 'node:crypto';
import readline from 'node:readline';

const ask = question => new Promise(resolve => {
  const rl = readline.createInterface({ input:process.stdin, output:process.stdout });
  rl.question(question, answer => { rl.close(); resolve(answer.trim()); });
});
const askSecret = prompt => new Promise((resolve,reject) => {
  if (!process.stdin.isTTY || !process.stdin.setRawMode) return reject(new Error('Run setup:admin from an interactive terminal so the password can be entered privately.'));
  process.stdout.write(prompt);
  let value='';
  const onData=chunk=>{
    for (const ch of chunk.toString('utf8')) {
      if (ch==='\u0003') { process.stdin.setRawMode(false); process.stdin.pause(); reject(new Error('Cancelled.')); return; }
      if (ch==='\r'||ch==='\n') { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.removeListener('data',onData); process.stdout.write('\n'); resolve(value); return; }
      if (ch==='\u007f'||ch==='\b') value=value.slice(0,-1);
      else if (ch>=' ') value+=ch;
    }
  };
  process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.on('data',onData);
});

try {
  seedDatabase();
  if (db.prepare("SELECT 1 FROM users WHERE is_owner_admin=1 LIMIT 1").get()) throw new Error('An owner Admin already exists. Use the authenticated account invitation flow for additional staff.');
  const email=(await ask('Owner Admin email: ')).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) throw new Error('That email already belongs to an account.');
  const fullName=await ask('Owner Admin full name: ');
  const password=await askSecret('Password (minimum 14 characters; hidden): ');
  const confirmation=await askSecret('Confirm password (hidden): ');
  if (password.length<14) throw new Error('Use a password with at least 14 characters.');
  if (password!==confirmation) throw new Error('Passwords did not match.');
  const hash=await argon2.hash(password,{type:argon2.argon2id,memoryCost:19456,timeCost:2,parallelism:1});
  const userId=randomUUID();
  db.transaction(()=>{
    db.prepare(`INSERT INTO users(id,email,password_hash,full_name,status,email_verified_at,is_owner_admin)
      VALUES(?,?,?,?,'Active',strftime('%Y-%m-%dT%H:%M:%fZ','now'),1)`).run(userId,email,hash,fullName);
    const role=db.prepare("SELECT id FROM roles WHERE code='admin'").get();
    if (!role) throw new Error('Roles are not seeded. Run npm run seed first.');
    db.prepare('INSERT INTO user_roles(user_id,role_id) VALUES(?,?)').run(userId,role.id);
    db.prepare(`INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,metadata_json) VALUES(?, 'bootstrap', 'user', ?, '{}')`).run(userId,userId);
  })();
  console.log(`Owner Admin created for ${email}. Sign in through the Admin portal.`);
} catch (error) {
  console.error(error.message);
  process.exitCode=1;
} finally { closeDatabase(); }
