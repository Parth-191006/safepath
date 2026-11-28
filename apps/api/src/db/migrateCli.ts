import { migrate, openDatabase } from './database';
import { loadDotEnv } from '../env';
import { resolveDbPath } from '../paths';

/** `npm run migrate` — creates the SQLite file and runs the schema statements. */
loadDotEnv();
const dbPath = resolveDbPath();
const db = openDatabase(dbPath);
migrate(db);
db.close();
console.log(`Schema applied. Database: ${dbPath}`);
