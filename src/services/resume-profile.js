import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const heading = /^(personal(?: information| details)?|contact(?: information| details)?|education|academic(?: qualifications| background)?|projects?|(?:work |professional )?experience|employment(?: history)?|certifications?|certificates?|skills|technical skills|summary|profile|objective)\s*[:–-]?$/i;
const sectionFor = value => /education|academic/i.test(value) ? 'education' : /project/i.test(value) ? 'projects' : /experience|employment/i.test(value) ? 'experience' : /certificat/i.test(value) ? 'certificates' : 'other';

// Read only text contained in the uploaded PDF. No document content leaves the server.
export async function extractResumeProfile(buffer) {
  const task = getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, useSystemFonts: false });
  const pdf = await task.promise;
  const lines = [];
  try {
    for (let page = 1; page <= Math.min(pdf.numPages, 20); page++) {
      const content = await (await pdf.getPage(page)).getTextContent();
      const rows = [];
      for (const item of content.items) {
        if (!('str' in item) || !item.str.trim()) continue;
        const y = item.transform[5], x = item.transform[4];
        let row = rows.find(r => Math.abs(r.y - y) < 3);
        if (!row) rows.push(row = { y, parts: [] });
        row.parts.push({ x, text: item.str });
      }
      const ordered = rows.sort((a,b) => b.y-a.y);
      let previousY;
      for (const row of ordered) {
        if (previousY != null && previousY-row.y > 18) lines.push('');
        lines.push(row.parts.sort((a,b) => a.x-b.x).map(p => p.text).join(' ').trim());
        previousY = row.y;
      }
      lines.push('');
    }
  } finally { await task.destroy(); }
  return parseResumeLines(lines);
}

export function parseResumeLines(lines) {
  const text = lines.join('\n').slice(0, 80000);
  const personal = {};
  const email = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
  const phone = text.match(/(?:\+\d{1,3}[ -]?)?(?:\(?\d{3,5}\)?[ -]?){2,3}\d{2,4}/)?.[0];
  const linkedin = text.match(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[\w%-]+/i)?.[0];
  const dob = text.match(/(?:date of birth|dob|d\.o\.b\.)\s*[:–-]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{4})/i)?.[1];
  const address = text.match(/(?:address|location)\s*[:–-]\s*([^\n]+)/i)?.[1];
  if (email) personal.email = email;
  if (phone && phone.replace(/\D/g,'').length >= 10) personal.phone = phone.trim();
  if (linkedin) personal.linkedin = linkedin;
  if (dob) personal.dateOfBirth = dob;
  if (address) personal.address = address;
  const first = lines.find(x => x.trim());
  if (first && /^[\p{L}][\p{L} .'-]{2,65}$/u.test(first) && !heading.test(first) && !/resume|curriculum vitae/i.test(first)) personal.name = first.trim();
  const items = [];
  let section = 'other', block = [];
  function flush() {
    if (!block.length || section === 'other') { block = []; return; }
    const clean = block.map(s => s.replace(/^[•●▪*-]\s*/, '').trim()).filter(Boolean);
    if (!clean.length) { block = []; return; }
    const joined = clean.join(' · ').slice(0, 3000);
    const dateLine=clean.find(line=>/\b(?:19|20)\d{2}\s*[-–—to]+\s*(?:(?:19|20)\d{2}|present|current)\b/i.test(line));
    const years=dateLine?.match(/\b(?:19|20)\d{2}\b|present|current/gi)||[];
    const details=clean.filter(line=>line!==dateLine);
    const link=clean.join(' ').match(/https?:\/\/[^\s,]+/i)?.[0];
    const data = section === 'education' ? { degree: details[0], college: details[1] || '', qualification: details[0], startYear:years[0]||'', endYear:years[1]||'' }
      : section === 'projects' ? { title: details[0], description: details.slice(1).join('\n').slice(0,3000), githubUrl:link&&/github\.com/i.test(link)?link:'' }
      : section === 'experience' ? { jobTitle: details[0], company: details[1] || '', startDate:years[0]||'', endDate:years[1]||'', description: details.slice(2).join('\n').slice(0,3000) }
      : { name: details[0], organization: details[1] || '' };
    if (joined) items.push({ section, data });
    block = [];
  }
  for (const line of lines) {
    const value = line.trim();
    if (heading.test(value)) { flush(); section = sectionFor(value); }
    else if (!value) flush();
    else if (section !== 'other' && block.length < 12) block.push(value);
  }
  flush();
  return { personal, items: items.slice(0, 60), textFound: Boolean(text.trim()) };
}
