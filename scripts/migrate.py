"""Apply the shared SQLite migrations without starting a server."""
import argparse
import os
from pathlib import Path
import sqlite3

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--database", default=os.getenv("DATABASE_PATH") or str(root / "storage/database/madman.sqlite"))
args = parser.parse_args()
database = Path(args.database).expanduser().resolve()
database.parent.mkdir(parents=True, exist_ok=True)
if not database.exists():
    print(f"Initializing a new database at {database}. Restore a backup if previous records are expected.", flush=True)
else:
    print(f"Opening existing database at {database}", flush=True)
with sqlite3.connect(database, timeout=30) as connection:
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))")
    for migration in sorted((root / "database/migrations").glob("*.sql")):
        connection.execute("BEGIN IMMEDIATE")
        try:
            if connection.execute("SELECT 1 FROM schema_migrations WHERE name=?", (migration.name,)).fetchone():
                connection.commit()
                continue
            statement = ""
            for line in migration.read_text(encoding="utf-8").splitlines(keepends=True):
                statement += line
                if sqlite3.complete_statement(statement):
                    connection.execute(statement)
                    statement = ""
            if statement.strip():
                # A migration may end with a comment.
                connection.execute(statement)
            connection.execute("INSERT INTO schema_migrations(name) VALUES(?)", (migration.name,))
            connection.commit()
            print(f"Applied {migration.name}")
        except Exception:
            connection.rollback()
            raise
    connection.executemany("INSERT OR IGNORE INTO roles(code,label) VALUES(?,?)", [("student", "Student"), ("trainer", "Trainer")])
print("Database schema is ready.", flush=True)
