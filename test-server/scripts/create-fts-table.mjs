import Database from 'better-sqlite3';
const db = new Database('C:/Users/chris/Desktop/db-mcp/data/test.db');
db.exec(`
  CREATE VIRTUAL TABLE fts_test USING fts5(body);
`);
db.close();
console.log("Done");
