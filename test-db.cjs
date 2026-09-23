const Database = require('better-sqlite3');
const db = new Database('C:\\Users\\chris\\Desktop\\db-mcp\\data\\test.db');

try {
  const tables = db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'table'`).all();
  for (const t of tables) {
    if (t.name.includes('.')) {
      console.log('Found table:', t.name);
      try {
        const stmt = db.prepare(`SELECT * FROM "${t.name}"`);
        stmt.all();
        console.log(`SELECT * FROM "${t.name}" SUCCESS`);
      } catch (e) {
        console.error(`SELECT * FROM "${t.name}" FAILED:`, e.message);
      }
    }
  }
} catch (e) {
  console.error(e);
}
