const Database = require('better-sqlite3');
const db = new Database('data/test.db');
try {
  db.prepare("PRAGMA integrity_check('non_existent_table')").all();
} catch (e) {
  console.log("ERROR MESSAGE:", e.message);
}
