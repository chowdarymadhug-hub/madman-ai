ALTER TABLE assessments ADD COLUMN module_id TEXT REFERENCES course_modules(id) ON DELETE SET NULL;
