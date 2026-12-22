ALTER TABLE learner_discussions ADD COLUMN assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE learner_discussions ADD COLUMN assigned_role TEXT NOT NULL DEFAULT 'admin' CHECK (assigned_role IN ('admin','trainer'));
UPDATE learner_discussions AS d SET assigned_to=(
  SELECT tr.user_id FROM enrollments e JOIN batches b ON b.id=e.batch_id JOIN trainers tr ON tr.id=b.trainer_id
  WHERE e.student_id=d.student_id AND e.course_id=d.course_id AND e.status='Active' AND tr.active=1 LIMIT 1
), assigned_role=CASE WHEN EXISTS(
  SELECT 1 FROM enrollments e JOIN batches b ON b.id=e.batch_id JOIN trainers tr ON tr.id=b.trainer_id
  WHERE e.student_id=d.student_id AND e.course_id=d.course_id AND e.status='Active' AND tr.active=1
) THEN 'trainer' ELSE 'admin' END;
CREATE INDEX IF NOT EXISTS learner_discussions_assignee_idx ON learner_discussions(assigned_to,assigned_role,created_at DESC);

CREATE TABLE IF NOT EXISTS professional_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  job_title TEXT NOT NULL DEFAULT '',
  employer TEXT NOT NULL DEFAULT '',
  primary_technology TEXT NOT NULL DEFAULT '',
  support_goal TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS professional_conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
  routed_role TEXT NOT NULL CHECK (routed_role IN ('admin','trainer')),
  assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL,
  topic TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open','In Progress','Waiting for User','Resolved','Closed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS professional_conversations_user_idx ON professional_conversations(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS professional_conversations_route_idx ON professional_conversations(branch_id,routed_role,status,created_at DESC);
CREATE TABLE IF NOT EXISTS professional_conversation_replies (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES professional_conversations(id) ON DELETE CASCADE,
  author_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS professional_conversation_replies_idx ON professional_conversation_replies(conversation_id,created_at);
