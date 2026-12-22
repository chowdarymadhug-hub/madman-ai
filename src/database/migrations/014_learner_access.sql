CREATE TABLE subscription_plans (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, fee_minor INTEGER NOT NULL CHECK(fee_minor>=0),
  currency TEXT NOT NULL DEFAULT 'INR', duration_days INTEGER NOT NULL CHECK(duration_days BETWEEN 1 AND 3650),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)), created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE subscription_plan_courses (
  plan_id TEXT NOT NULL REFERENCES subscription_plans(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL REFERENCES courses(id), PRIMARY KEY(plan_id,course_id)
);
CREATE TABLE access_invoice_items (
  invoice_id TEXT PRIMARY KEY REFERENCES invoices(id),
  course_id TEXT REFERENCES courses(id), plan_id TEXT REFERENCES subscription_plans(id),
  duration_days INTEGER, CHECK((course_id IS NOT NULL AND plan_id IS NULL) OR (course_id IS NULL AND plan_id IS NOT NULL))
);
CREATE TABLE student_course_grants (
  id TEXT PRIMARY KEY, student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL REFERENCES courses(id), source TEXT NOT NULL CHECK(source IN ('Legacy','Complimentary','Payment')),
  invoice_id TEXT REFERENCES invoices(id), status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Revoked')),
  expires_at TEXT, notes TEXT NOT NULL DEFAULT '', granted_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX student_course_grants_lookup ON student_course_grants(student_id,course_id,status);
CREATE UNIQUE INDEX student_paid_invoice_grant ON student_course_grants(invoice_id) WHERE invoice_id IS NOT NULL;
CREATE TABLE student_subscriptions (
  id TEXT PRIMARY KEY, student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  plan_id TEXT NOT NULL REFERENCES subscription_plans(id), invoice_id TEXT NOT NULL UNIQUE REFERENCES invoices(id),
  starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Revoked')),
  granted_by TEXT REFERENCES users(id), CHECK(ends_at>starts_at)
);
CREATE TABLE student_course_blocks (
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE, course_id TEXT NOT NULL REFERENCES courses(id),
  PRIMARY KEY(student_id,course_id)
);
CREATE TABLE student_portal_controls (
  student_id TEXT PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
  features_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(features_json)),
  updated_by TEXT REFERENCES users(id)
);
INSERT INTO student_course_grants(id,student_id,course_id,source,notes)
  SELECT lower(hex(randomblob(16))),student_id,course_id,'Legacy','Existing approved enrollment'
  FROM enrollments WHERE status IN ('Active','Completed') GROUP BY student_id,course_id;
CREATE VIEW effective_student_courses AS
  SELECT x.student_id,x.course_id FROM (
    SELECT g.student_id,g.course_id FROM student_course_grants g WHERE g.status='Active'
      AND (g.expires_at IS NULL OR g.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      AND (g.source<>'Payment' OR EXISTS(SELECT 1 FROM invoices i JOIN payments p ON p.id=i.payment_id
        WHERE i.id=g.invoice_id AND i.status='Paid' AND p.status='Paid'))
    UNION
    SELECT s.student_id,pc.course_id FROM student_subscriptions s JOIN subscription_plan_courses pc ON pc.plan_id=s.plan_id
    JOIN invoices i ON i.id=s.invoice_id JOIN payments p ON p.id=i.payment_id
    WHERE s.status='Active' AND i.status='Paid' AND p.status='Paid'
      AND s.starts_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND s.ends_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
  ) x WHERE NOT EXISTS(SELECT 1 FROM student_course_blocks b WHERE b.student_id=x.student_id AND b.course_id=x.course_id);
CREATE VIEW authorized_enrollments AS SELECT e.* FROM enrollments e JOIN effective_student_courses a
  ON a.student_id=e.student_id AND a.course_id=e.course_id;
CREATE VIEW authorized_batch_students AS SELECT bs.* FROM batch_students bs JOIN batches b ON b.id=bs.batch_id
  JOIN effective_student_courses a ON a.student_id=bs.student_id AND a.course_id=b.course_id;
