-- Disable historical sample accounts and expire their sessions.
DELETE FROM sessions WHERE json_extract(sess,'$.userId') IN (SELECT id FROM users WHERE lower(email) LIKE '%@demo.test');
UPDATE users SET status='Disabled' WHERE lower(email) LIKE '%@demo.test';
