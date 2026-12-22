import '../src/database/migrate.js';
import { createDatabaseBackup } from '../src/services/backups.js';
import { closeDatabase } from '../src/database/connection.js';
try{const result=await createDatabaseBackup();console.log(`Backup created: ${result.filename} (integrity ${result.integrity})`)}catch(error){console.error(error.message);process.exitCode=1}finally{closeDatabase()}
