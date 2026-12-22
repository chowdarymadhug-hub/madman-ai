import { db } from '../src/database/connection.js';
import { config } from '../src/config/env.js';

if(config.NODE_ENV==='production')throw new Error('Demo learning data is development only.');
const course=db.prepare("SELECT id FROM courses WHERE id='COURSE-AWS-DATA-ENGINEERING' AND status='Published'").get();
const batch=db.prepare("SELECT b.id,t.user_id AS author FROM batches b JOIN trainers t ON t.id=b.trainer_id WHERE b.course_id=? AND b.name='Local demo training batch'").get(course?.id||'');
const student=db.prepare("SELECT s.id FROM students s JOIN users u ON u.id=s.user_id WHERE u.email='student@demo.test'").get();
if(!course||!batch||!student)throw new Error('Create the local demo training batch first.');
if(db.prepare('SELECT 1 FROM authorized_enrollments WHERE course_id=? AND student_id<>?').get(course.id,student.id))
  throw new Error('The demo course has other learners. No changes made.');
db.transaction(()=>{
  const module=db.prepare('INSERT OR IGNORE INTO course_modules(id,course_id,title,position) VALUES(?,?,?,?)');
  const lesson=db.prepare('INSERT OR IGNORE INTO lessons(id,module_id,title,content,position,published) VALUES(?,?,?,?,?,1)');
  const material=db.prepare("INSERT OR IGNORE INTO learning_materials(id,lesson_id,course_id,title,material_type,external_url,created_by) VALUES(?,?,?,?,'video',?,?)");
  module.run('demo-learning-s3',course.id,'Amazon S3',0);
  lesson.run('demo-learning-s3-intro','demo-learning-s3','Introduction to Amazon S3','Explore object storage, buckets and objects with this AWS introduction.',0);
  lesson.run('demo-learning-s3-demo','demo-learning-s3','Getting started with S3','Watch the AWS demonstration of getting started with S3.',1);
  material.run('demo-learning-video-1','demo-learning-s3-intro',course.id,'Introduction to Amazon S3 · AWS','https://www.youtube.com/watch?v=ecv-19sYL3w',batch.author);
  material.run('demo-learning-video-2','demo-learning-s3-demo',course.id,'Getting started with Amazon S3 · AWS','https://www.youtube.com/watch?v=FZCZbPEMlXk',batch.author);
  db.prepare("INSERT OR IGNORE INTO assessments(id,course_id,batch_id,module_id,title,category,duration_minutes,published,created_by) VALUES(?,?,?,?,?,'Practice',10,1,?)")
    .run('demo-learning-test',course.id,batch.id,'demo-learning-s3','S3 practice',batch.author);
  db.prepare("INSERT OR IGNORE INTO assessment_questions(id,assessment_id,prompt,question_type,choices_json,correct_answer,points,position) VALUES(?,?,?,'MCQ',?,?,1,0)")
    .run('demo-learning-test-q','demo-learning-test','Which service provides object storage?',JSON.stringify(['Amazon S3','Amazon EC2','AWS Lambda']),'Amazon S3');
  const a=db.prepare('SELECT id FROM assignments WHERE batch_id=? AND title=?').get(batch.id,'Introduction exercise');
  if(a)db.prepare("INSERT OR IGNORE INTO assignment_questions(id,assignment_id,prompt,question_type,choices_json,correct_answer,points) VALUES(?,?,?,'MCQ',?,?,1)")
    .run('demo-learning-assignment-q',a.id,'What does an S3 bucket contain?',JSON.stringify(['Objects','Virtual machines']),'Objects');
})();
db.close();
console.log('Local demo learning content ready.');
