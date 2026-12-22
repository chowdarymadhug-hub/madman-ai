import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const production={...process.env,NODE_ENV:'production',APP_BASE_URL:'https://training.example.org',
  SESSION_SECRET:'test-production-secret-with-at-least-32-characters',SMTP_HOST:'smtp.example.org',
  SMTP_FROM:'training@example.org',SMTP_USER:'',SMTP_PASSWORD:'',ADMIN_BOOTSTRAP_TOKEN:'',
  RAZORPAY_KEY_ID:'',RAZORPAY_KEY_SECRET:'',RAZORPAY_WEBHOOK_SECRET:'',PAYMENTS_LIVE:'false'};
const run=(source,env)=>spawnSync(process.execPath,['--input-type=module','-e',source],{env,encoding:'utf8'});
const loadConfig="await import('./src/config/env.js')";

test('production rejects unsafe configuration',()=>{
  for(const overrides of [{SESSION_SECRET:'replace-with-at-least-32-random-characters'},
    {APP_BASE_URL:'http://training.example.org'},{SMTP_HOST:''},{PAYMENTS_LIVE:'true'}]){
    const result=run(loadConfig,{...production,...overrides});
    assert.notEqual(result.status,0,JSON.stringify(overrides));
  }
  assert.equal(run(loadConfig,production).status,0);
});

test('production seeds permissions without publishing sample courses',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'madman-production-'));
  try{
    const result=run(`
      await import('./src/database/migrate.js');
      const {seedDatabase}=await import('./src/services/seed.js');seedDatabase();
      const {db}=await import('./src/database/connection.js');
      console.log(JSON.stringify({courses:db.prepare('SELECT COUNT(*) n FROM courses').get().n,
        roles:db.prepare('SELECT COUNT(*) n FROM roles').get().n}));db.close();
    `,{...production,DATABASE_PATH:path.join(dir,'test.sqlite')});
    assert.equal(result.status,0,result.stderr);
    const counts=JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(counts.courses,0);assert.ok(counts.roles>0);
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('production app serves health and issues secure sessions behind HTTPS proxy',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'madman-smoke-'));
  try{
    const result=run(`
      const {createApp}=await import('./src/app.js');
      const {seedDatabase}=await import('./src/services/seed.js');seedDatabase();
      const {db}=await import('./src/database/connection.js');
      const server=createApp().listen(0,'127.0.0.1');
      await new Promise(resolve=>server.once('listening',resolve));
      try{
        const base='http://127.0.0.1:'+server.address().port;
        const health=await fetch(base+'/api/v1/health');
        if(!health.ok||(await health.json()).database!=='connected')throw Error('Health failed');
        const csrf=await fetch(base+'/api/v1/auth/csrf',{headers:{'x-forwarded-proto':'https'}});
        const cookie=csrf.headers.get('set-cookie')||'';
        if(!csrf.ok||!cookie.includes('Secure')||!cookie.includes('HttpOnly'))throw Error('Secure session missing');
        const page=await fetch(base+'/');if(!page.ok)throw Error('Home page failed');
      }finally{await new Promise(resolve=>server.close(resolve));db.close()}
    `,{...production,DATABASE_PATH:path.join(dir,'test.sqlite')});
    assert.equal(result.status,0,result.stderr||result.stdout);
  }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
