CREATE TABLE assignment_questions (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL,
  question_type TEXT NOT NULL CHECK(question_type IN ('MCQ','Text')),
  choices_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(choices_json)),
  correct_answer TEXT NOT NULL DEFAULT '',
  points INTEGER NOT NULL DEFAULT 1 CHECK(points BETWEEN 1 AND 100),
  position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX assignment_questions_order ON assignment_questions(assignment_id,position);
CREATE TABLE assignment_question_answers (
  question_id TEXT NOT NULL REFERENCES assignment_questions(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  answer TEXT NOT NULL,
  is_correct INTEGER NOT NULL CHECK(is_correct IN (0,1)),
  answered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(question_id,student_id)
);
