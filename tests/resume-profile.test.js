import { test } from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { extractResumeProfile, parseResumeLines } from '../src/services/resume-profile.js';

test('extracts stated contact details and profile sections from a PDF', async () => {
  const doc = new PDFDocument();
  const chunks = [];
  doc.on('data', chunk => chunks.push(chunk));
  const finished = new Promise(resolve => doc.on('end', resolve));
  doc.text('Jane Doe').text('jane@example.com');
  doc.moveDown().text('Education').text('BSc Computer Science').text('Example College');
  doc.moveDown().text('Projects').text('Data Dashboard').text('Built a reporting dashboard');
  doc.end();
  await finished;
  const result = await extractResumeProfile(Buffer.concat(chunks));
  assert.equal(result.personal.email, 'jane@example.com');
  assert.equal(result.personal.name, 'Jane Doe');
  assert.ok(result.items.some(item => item.section === 'education'));
  assert.ok(result.items.some(item => item.section === 'projects'));
});

test('does not invent missing personal details', () => {
  const result = parseResumeLines(['Projects', 'Reporting tool']);
  assert.equal(result.personal.email, undefined);
  assert.equal(result.personal.dateOfBirth, undefined);
});
