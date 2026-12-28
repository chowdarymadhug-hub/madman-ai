CREATE TABLE IF NOT EXISTS training_feedback (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id),
  notes TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS training_feedback_student ON training_feedback(batch_id,student_id,created_at);
