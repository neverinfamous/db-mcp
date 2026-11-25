import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const db = new Database(path.resolve(__dirname, '../../data/test.db'));
db.exec(`
  CREATE TABLE "weird '' table" (id int);
  CREATE INDEX "weird '' idx" on "weird '' table"(id);
`);
db.close();
console.log("Done");
