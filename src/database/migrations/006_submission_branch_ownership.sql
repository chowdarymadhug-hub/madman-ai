ALTER TABLE contact_submissions ADD COLUMN branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL;
ALTER TABLE job_applications ADD COLUMN branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL;

UPDATE contact_submissions
SET branch_id=(SELECT id FROM branches WHERE status='Active' ORDER BY created_at,id LIMIT 1)
WHERE branch_id IS NULL;

UPDATE job_applications
SET branch_id=COALESCE(
  (SELECT s.branch_id FROM students s WHERE s.id=job_applications.student_id),
  (SELECT id FROM branches WHERE status='Active' ORDER BY created_at,id LIMIT 1)
)
WHERE branch_id IS NULL;

CREATE INDEX IF NOT EXISTS contact_submissions_branch_created_idx ON contact_submissions(branch_id,created_at DESC);
CREATE INDEX IF NOT EXISTS job_applications_branch_created_idx ON job_applications(branch_id,created_at DESC);
