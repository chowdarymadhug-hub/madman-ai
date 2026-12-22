import { randomUUID } from 'node:crypto';
import { db } from '../database/connection.js';
import { readUploadedFile } from './files.js';
import { extractResumeProfile } from './resume-profile.js';

export async function applyResumeProfile(student, userId, fileId) {
  const file = db.prepare(`SELECT f.* FROM uploaded_files f JOIN student_resumes r ON r.file_id=f.id
    WHERE r.student_id=? AND f.id=? AND f.owner_id=? AND f.status='Available' AND f.purpose='resume'`).get(student.id,fileId,userId);
  if (!file) return null;
  const parsed = await extractResumeProfile(await readUploadedFile(file));
  if (!parsed.textFound) return { textFound:false, updated:0, added:0 };
  return db.transaction(() => {
    const current = JSON.parse(db.prepare('SELECT profile_json FROM students WHERE id=?').get(student.id).profile_json || '{}');
    const personal = { ...(current.personal || {}) };
    let updated = 0, added = 0;
    for (const [key,value] of Object.entries(parsed.personal)) {
      if (!personal[key] && value) { personal[key] = String(value).slice(0,500); updated++; }
    }
    db.prepare('UPDATE students SET profile_json=? WHERE id=?').run(JSON.stringify({ ...current, personal }),student.id);
    const existing = db.prepare('SELECT section,data_json FROM student_profile_items WHERE student_id=?').all(student.id);
    for (const item of parsed.items) {
      const key = ({education:'degree',projects:'title',experience:'jobTitle',certificates:'name'})[item.section];
      const normalize = value => String(value || '').trim().toLowerCase();
      if (existing.some(row => row.section===item.section && normalize(JSON.parse(row.data_json)[key])===normalize(item.data[key]))) continue;
      db.prepare('INSERT INTO student_profile_items(id,student_id,section,data_json) VALUES(?,?,?,?)')
        .run(randomUUID(),student.id,item.section,JSON.stringify(item.data));
      existing.push({section:item.section,data_json:JSON.stringify(item.data)});
      added++;
    }
    return {textFound:true,updated,added};
  })();
}
