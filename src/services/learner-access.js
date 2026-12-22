import { randomUUID } from 'node:crypto';
import { db } from '../database/connection.js';

export const portalFeatureKeys=['courses','schedule','assignments','tests','discussions','ai','applications','certificates','billing'];
export function portalFeatures(studentId){
  const row=db.prepare('SELECT features_json FROM student_portal_controls WHERE student_id=?').get(studentId);
  const saved=JSON.parse(row?.features_json||'{}');
  return Object.fromEntries(portalFeatureKeys.map(k=>[k,saved[k]!==false]));
}
export function ensureCourseEnrollment(studentId,courseId){
  const existing=db.prepare("SELECT id,status FROM enrollments WHERE student_id=? AND course_id=? ORDER BY CASE status WHEN 'Active' THEN 0 WHEN 'Completed' THEN 1 ELSE 2 END LIMIT 1").get(studentId,courseId);
  if(existing){
    if(['Pending','Withdrawn'].includes(existing.status))db.prepare("UPDATE enrollments SET status='Active' WHERE id=?").run(existing.id);
  }else db.prepare("INSERT INTO enrollments(id,student_id,course_id,status) VALUES(?,?,?,'Active')").run(randomUUID(),studentId,courseId);
}
export function hasCourseAccess(studentId,courseId){
  return Boolean(db.prepare('SELECT 1 FROM effective_student_courses WHERE student_id=? AND course_id=?').get(studentId,courseId));
}
