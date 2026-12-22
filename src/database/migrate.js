import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from './connection.js';

const migrationDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
const applied = new Set(db.prepare('SELECT name FROM schema_migrations').all().map(x => x.name));
for (const name of fs.readdirSync(migrationDir).filter(x => x.endsWith('.sql')).sort()) {
  if (applied.has(name)) continue;
  const sql = fs.readFileSync(path.join(migrationDir, name), 'utf8');
  db.transaction(() => { db.exec(sql); db.prepare('INSERT INTO schema_migrations(name) VALUES(?)').run(name); })();
  console.log(`Applied migration ${name}`);
}
