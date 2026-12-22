import { db } from '../src/database/connection.js';
import { config } from '../src/config/env.js';
import { randomUUID } from 'node:crypto';

if(config.NODE_ENV==='production')throw new Error('Demo training data is development only.');
const trainer=db.prepare("SELECT t.id,u.branch_id FROM trainers t JOIN users u ON u.id=t.user_id WHERE u.email='trainer@demo.test' AND t.active=1").get();
const student=db.prepare("SELECT s.id,s.branch_id FROM students s JOIN users u ON u.id=s.user_id WHERE u.email='student@demo.test'").get();
const course=db.prepare("SELECT id FROM courses WHERE status='Published' ORDER BY name LIMIT 1").get();
if(!trainer||!student||!course||!trainer.branch_id||trainer.branch_id!==student.branch_id)throw new Error('Matching demo accounts and a published course are required.');
db.transaction(()=>{
  const existing=db.prepare("SELECT id FROM batches WHERE name='Local demo training batch' AND trainer_id=?").get(trainer.id);
  if(existing)return;
  const id=randomUUID(),start=new Date(Date.now()+86400000),end=new Date(start.getTime()+3600000);
  db.prepare("INSERT INTO batches(id,branch_id,course_id,trainer_id,name,mode,capacity,start_date,status) VALUES(?,?,?,?,?,'Online',30,?,'Active')")
    .run(id,trainer.branch_id,course.id,trainer.id,'Local demo training batch',start.toISOString().slice(0,10));
  db.prepare('INSERT INTO batch_students(batch_id,student_id) VALUES(?,?)').run(id,student.id);
  db.prepare("INSERT INTO enrollments(id,student_id,course_id,batch_id,status) VALUES(?,?,?,?,'Active')").run(randomUUID(),student.id,course.id,id);
  db.prepare('INSERT INTO class_schedules(id,batch_id,topic,starts_at,ends_at) VALUES(?,?,?,?,?)')
    .run(randomUUID(),id,'Demo introduction',start.toISOString(),end.toISOString());
  db.prepare('INSERT INTO assignments(id,batch_id,title,instructions) VALUES(?,?,?,?)')
    .run(randomUUID(),id,'Introduction exercise','Write a short summary of what you learned.');
})();
db.close();
console.log('Local demo training batch ready.');
