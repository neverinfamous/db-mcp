const db = require('better-sqlite3')('data/test.db');
try {
  console.log(db.prepare(`PRAGMA "main".index_info("my index")`).all());
} catch(e) {
  console.error(e.message);
}
