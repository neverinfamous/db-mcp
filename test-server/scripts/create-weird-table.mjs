import Database from 'better-sqlite3';
const db = new Database('C:/Users/chris/Desktop/db-mcp/data/test.db');
db.exec(`
  CREATE TABLE "weird '' table" (id int);
  CREATE INDEX "weird '' idx" on "weird '' table"(id);
`);
db.close();
console.log("Done");
