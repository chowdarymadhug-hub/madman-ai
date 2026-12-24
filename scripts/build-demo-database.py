"""Create a sample-only SQLite template from the checked-in migrations."""
from pathlib import Path
import gzip
import sqlite3
import tempfile

root = Path(__file__).resolve().parents[1]
target = root / "spring-backend/src/main/resources/demo.sqlite.gz"
with tempfile.TemporaryDirectory() as directory:
    file = Path(directory) / "demo.sqlite"
    with sqlite3.connect(file) as db:
        for migration in sorted((root / "src/database/migrations").glob("*.sql")):
            db.executescript(migration.read_text(encoding="utf-8"))
        db.executescript("""
            INSERT INTO branches(id,code,name,address,city,state) VALUES
              ('demo-centre','DEMO','Demo Training Centre','Sample address','Bengaluru','Karnataka');
            INSERT INTO roles(id,code,label) VALUES
              (1,'student','Student'),(2,'trainer','Trainer'),(3,'admin','Admin');
            INSERT INTO users(id,email,full_name,branch_id,status,email_verified_at,is_owner_admin) VALUES
              ('demo-student','student@demo.test','Demo Student','demo-centre','Active','2026-01-01',0),
              ('demo-trainer','trainer@demo.test','Demo Trainer','demo-centre','Active','2026-01-01',0),
              ('demo-admin','admin@demo.test','Demo Admin','demo-centre','Active','2026-01-01',1),
              ('demo-pending','pending@demo.test','Sample Trainer Applicant','demo-centre','Pending','2026-01-01',0);
            INSERT INTO user_roles(user_id,role_id) VALUES
              ('demo-student',1),('demo-trainer',2),('demo-admin',3),('demo-pending',2);
            INSERT INTO students(id,user_id,branch_id) VALUES ('demo-learner','demo-student','demo-centre');
            INSERT INTO trainers(id,user_id,active) VALUES ('demo-instructor','demo-trainer',1),('demo-applicant','demo-pending',0);
            INSERT INTO courses(id,slug,name,short_description,status,fee_minor) VALUES
              ('demo-sql','demo-sql','SQL Foundations','Learn filtering and querying data.','Published',0);
            INSERT INTO batches(id,branch_id,course_id,trainer_id,name,mode,capacity,start_date,status) VALUES
              ('demo-batch','demo-centre','demo-sql','demo-instructor','SQL Foundations · Demo batch','Online',25,date('now'),'Active');
            INSERT INTO student_course_grants(id,student_id,course_id,source) VALUES
              ('demo-grant','demo-learner','demo-sql','Complimentary');
            INSERT INTO enrollments(id,student_id,course_id,batch_id,status) VALUES
              ('demo-enrollment','demo-learner','demo-sql','demo-batch','Active');
            INSERT INTO batch_students(batch_id,student_id) VALUES ('demo-batch','demo-learner');
            INSERT INTO course_modules(id,course_id,title) VALUES ('demo-module','demo-sql','Getting started');
            INSERT INTO lessons(id,module_id,title,content,duration_minutes,published) VALUES
              ('demo-lesson','demo-module','Filter a table','Use WHERE to filter records by a condition.',10,1);
            INSERT INTO assignments(id,batch_id,title,instructions,allow_resubmit) VALUES
              ('demo-assignment','demo-batch','SQL practice','Write a query to filter customers by city.',1);
            INSERT INTO assessments(id,course_id,batch_id,title,category,duration_minutes,published,created_by) VALUES
              ('demo-test','demo-sql','demo-batch','SQL fundamentals','Practice',10,1,'demo-trainer');
            INSERT INTO assessment_questions(id,assessment_id,prompt,question_type,choices_json,correct_answer) VALUES
              ('demo-question','demo-test','Which SQL clause filters rows?','MCQ','["WHERE","ORDER BY","GROUP BY"]','WHERE');
            INSERT INTO class_schedules(id,batch_id,topic,starts_at,ends_at) VALUES
              ('demo-class','demo-batch','SQL workshop','2099-01-01T10:00:00Z','2099-01-01T11:00:00Z');
        """)
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    db.close()
    target.write_bytes(gzip.compress(file.read_bytes(), mtime=0))
