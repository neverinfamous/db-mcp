import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const db = new Database(path.resolve(__dirname, '../../data/test.db'));
db.exec(`
  CREATE VIRTUAL TABLE fts_test USING fts5(body);
`);
db.close();
console.log("Done");
