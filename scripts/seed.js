import { db } from '../src/database/connection.js';
import { institute } from '../src/config/institute.js';
import { config } from '../src/config/env.js';

const permissions = {
  'admin.dashboard':'View administration dashboard', 'users.manage':'Invite and manage accounts',
  'branches.read':'View training centres', 'branches.manage':'Manage training centres and branch data',
  'courses.read':'View courses', 'courses.manage':'Manage course catalogue and learning content',
  'admissions.read':'View enquiries and admissions', 'admissions.manage':'Manage enquiries and admission decisions',
  'students.read':'View student records', 'students.manage':'Manage student records and enrolments',
  'trainers.manage':'Manage trainer accounts and assignments', 'batches.manage':'Manage batches and schedules',
  'lms.manage':'Manage LMS modules, lessons, and materials', 'attendance.manage':'Record and review attendance',
  'assignments.manage':'Create and review assignments', 'assessments.manage':'Manage examinations and grading',
  'billing.read':'View payments and invoices', 'billing.manage':'Manage manual payments, refunds, and invoices',
  'support.manage':'Manage employee support tickets', 'mentors.manage':'Manage mentor profiles and availability',
  'placements.manage':'Manage job listings and candidate applications', 'corporate.manage':'Manage corporate enquiries and batches',
  'content.manage':'Manage public website content', 'reports.read':'View and export reports', 'backups.manage':'Create and review backups',
  'profile.self':'Read and update own profile', 'learning.self':'Access own enrolled learning',
  'assignments.self':'View and submit own assignments', 'attendance.self':'View own attendance',
  'billing.self':'View own payment records', 'support.self':'Manage own support requests',
  'mentoring.self':'Manage own mentor sessions', 'notifications.self':'Manage own notifications',
  'trainer.batches':'View assigned batches', 'trainer.students':'View students in assigned batches',
  'trainer.materials':'Create course materials for assigned batches', 'trainer.grading':'Review assigned student work',
  'professional.support':'Request work guidance and mentoring as a working professional',
  'trainer.support':'Contact Admin and assigned learners'
};
const roles = [
  // Owner Admin bypass is explicit in the authorization middleware. Delegated Admin accounts receive selected rows in user_permissions.
  { code:'admin', label:'Admin', permissions:[] },
  { code:'trainer', label:'Trainer', permissions:['profile.self','notifications.self','trainer.batches','trainer.students','trainer.materials','trainer.grading','trainer.support','attendance.manage','assignments.manage','assessments.manage'] },
  { code:'student', label:'Student', permissions:['profile.self','learning.self','assignments.self','attendance.self','billing.self','support.self','mentoring.self','notifications.self'] },
  { code:'employee_support', label:'Employee Support', permissions:['profile.self','support.self','mentoring.self','notifications.self'] },
  { code:'professional', label:'Working Professional', permissions:['profile.self','professional.support','support.self','mentoring.self','notifications.self'] }
];
const courseCatalog = [
  {id:'COURSE-SNOWFLAKE-DATA-ENGINEERING',slug:'snowflake-data-engineering',name:'Snowflake Data Engineering',category:'Data Engineering',level:'Beginner',duration:'8–10 weeks',description:'SQL, warehouses, stages, streams, tasks, stored procedures and data pipeline projects.',skills:['Snowflake','SQL','ETL','Data warehouse']},
  {id:'COURSE-AZURE-DATA-ENGINEERING',slug:'azure-data-engineering',name:'Azure Data Engineering',category:'Cloud',level:'Intermediate',duration:'8–10 weeks',description:'Azure Data Factory, ADLS Gen2, Databricks, Synapse and PySpark.',skills:['ADF','ADLS','Databricks','Synapse','PySpark']},
  {id:'COURSE-PYTHON-PROGRAMMING',slug:'python-programming',name:'Python Programming',category:'Programming',level:'Beginner',duration:'6–8 weeks',description:'Python fundamentals, OOP, APIs, scripting and practical automation.',skills:['Python','API','Programming']},
  {id:'COURSE-AWS-DATA-ENGINEERING',slug:'aws-data-engineering',name:'AWS Data Engineering',category:'Cloud',level:'Intermediate',duration:'8 weeks',description:'S3, Glue, Lambda, IAM concepts and cloud data pipelines.',skills:['AWS','S3','Glue','Lambda']},
  {id:'COURSE-APACHE-AIRFLOW',slug:'apache-airflow',name:'Apache Airflow',category:'Data Engineering',level:'Intermediate',duration:'4–6 weeks',description:'DAGs, operators, scheduling, dependencies, monitoring and production patterns.',skills:['Airflow','DAG','Orchestration']},
  {id:'COURSE-DATABRICKS-PYSPARK',slug:'databricks-pyspark',name:'Databricks & PySpark',category:'Data Engineering',level:'Advanced',duration:'8 weeks',description:'Spark architecture, notebooks, transformations and lakehouse patterns.',skills:['Databricks','Spark','PySpark']},
  {id:'COURSE-SQL-DATABASE',slug:'sql-database',name:'SQL & Database',category:'Programming',level:'Beginner',duration:'4–6 weeks',description:'SQL fundamentals, joins, CTEs, window functions and query tuning.',skills:['SQL','Database']}
];

export function seedDatabase(){
const seed = db.transaction(() => {
  const addPermission = db.prepare('INSERT OR IGNORE INTO permissions(code,description) VALUES(?,?)');
  for (const [code,description] of Object.entries(permissions)) addPermission.run(code,description);
  const addRole = db.prepare('INSERT INTO roles(code,label,system_role) VALUES(?,?,1) ON CONFLICT(code) DO UPDATE SET label=excluded.label');
  const roleId = db.prepare('SELECT id FROM roles WHERE code=?');
  const permissionId = db.prepare('SELECT id FROM permissions WHERE code=?');
  const grant = db.prepare('INSERT OR IGNORE INTO role_permissions(role_id,permission_id) VALUES(?,?)');
  for (const role of roles) {
    addRole.run(role.code,role.label);
    const rid = roleId.get(role.code).id;
    for (const perm of role.permissions) grant.run(rid,permissionId.get(perm).id);
  }

  const branchId='BR-MARATHAHALLI-001';
  db.prepare(`INSERT INTO branches(id,code,name,address,city,state,pincode,phone,email,latitude,longitude)
    VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`).run(branchId,'BLR-MAR',institute.name,institute.address,'Bengaluru','Karnataka','560037',institute.phone,institute.email,institute.latitude,institute.longitude);
  // Production catalogues are managed by the institute.
  if(config.isProduction)return;
  const addCategory=db.prepare('INSERT OR IGNORE INTO course_categories(name) VALUES(?)');
  const categoryId=db.prepare('SELECT id FROM course_categories WHERE name=?');
  const addCourse=db.prepare(`INSERT OR IGNORE INTO courses(id,slug,name,category_id,level,duration,short_description,skills_json,status)
    VALUES(?,?,?,?,?,?,?,?, 'Published')`);
  for(const course of courseCatalog){addCategory.run(course.category);addCourse.run(course.id,course.slug,course.name,categoryId.get(course.category).id,course.level,course.duration,course.description,JSON.stringify(course.skills))}
});
seed();
}
