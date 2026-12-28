-- The initial schema used a legacy quiz structure. Preserve its tables intact,
-- then install the current assessment model used by the student and trainer portals.
ALTER TABLE assessment_answers RENAME TO legacy_assessment_answers;
ALTER TABLE assessment_attempts RENAME TO legacy_assessment_attempts;
ALTER TABLE assessment_options RENAME TO legacy_assessment_options;
ALTER TABLE assessment_questions RENAME TO legacy_assessment_questions;
ALTER TABLE assessments RENAME TO legacy_assessments;

CREATE TABLE assessments (
  id TEXT PRIMARY KEY,
  course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
  batch_id TEXT REFERENCES batches(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('Upcoming Test','Contest','Practice')),
  duration_minutes INTEGER NOT NULL CHECK(duration_minutes BETWEEN 1 AND 360),
  published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0,1)),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE assessment_questions (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL,
  question_type TEXT NOT NULL CHECK(question_type IN ('MCQ','Coding')),
  choices_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(choices_json)),
  correct_answer TEXT NOT NULL,
  explanation TEXT NOT NULL DEFAULT '',
  points INTEGER NOT NULL DEFAULT 1 CHECK(points BETWEEN 1 AND 100),
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE assessment_attempts (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  submitted_at TEXT,
  score INTEGER,
  max_score INTEGER,
  status TEXT NOT NULL DEFAULT 'In Progress' CHECK(status IN ('In Progress','Submitted','Auto Submitted'))
);
CREATE TABLE assessment_answers (
  attempt_id TEXT NOT NULL REFERENCES assessment_attempts(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES assessment_questions(id) ON DELETE CASCADE,
  answer TEXT NOT NULL DEFAULT '',
  marked_for_review INTEGER NOT NULL DEFAULT 0 CHECK(marked_for_review IN (0,1)),
  is_correct INTEGER CHECK(is_correct IN (0,1)),
  PRIMARY KEY(attempt_id,question_id)
);
CREATE INDEX assessment_batch ON assessments(batch_id,created_at DESC);
-- Company question bank and AI tutor tables were created by migration 009.
