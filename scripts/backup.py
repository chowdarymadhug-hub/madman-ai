import sqlite3
import sys
from pathlib import Path
from datetime import datetime, timezone
import os
root = Path(__file__).resolve().parents[1]
source = Path(os.getenv("DATABASE_PATH") or root / "storage/database/madman.sqlite").resolve()
target_dir = Path(os.getenv("BACKUP_DIR") or root / "storage/backups").resolve()
target_dir.mkdir(parents=True, exist_ok=True)
target = target_dir / ("madman-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ") + ".sqlite")
with sqlite3.connect(source.as_uri() + "?mode=ro", uri=True) as db, sqlite3.connect(target) as backup:
    db.backup(backup)
    if backup.execute("PRAGMA integrity_check").fetchone() != ("ok",):
        sys.exit("Backup integrity check failed")
print(target)
