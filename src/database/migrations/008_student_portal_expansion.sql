ALTER TABLE users ADD COLUMN phone_verified_at TEXT;
ALTER TABLE students ADD COLUMN theme_preference TEXT NOT NULL DEFAULT 'Light' CHECK(theme_preference IN ('Light','Dark'));
CREATE TABLE IF NOT EXISTS auth_phone_otps (
  id TEXT PRIMARY KEY,
  phone TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  intent TEXT NOT NULL CHECK(intent IN ('login','signup')),
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS auth_phone_otps_recent ON auth_phone_otps(phone,created_at DESC);
CREATE TABLE IF NOT EXISTS student_profile_items (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  section TEXT NOT NULL CHECK(section IN ('education','projects','experience','certificates')),
  data_json TEXT NOT NULL CHECK(json_valid(data_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS student_profile_items_student ON student_profile_items(student_id,section,created_at);
CREATE TABLE IF NOT EXISTS student_resumes (
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL UNIQUE REFERENCES uploaded_files(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT 'Resume',
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK(is_primary IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(student_id,file_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS student_primary_resume ON student_resumes(student_id) WHERE is_primary=1;
UPDATE courses SET status='Archived' WHERE id IN ('COURSE-POWER-BI-ANALYTICS','COURSE-AI-MACHINE-LEARNING');
