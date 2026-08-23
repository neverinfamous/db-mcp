import Database from 'better-sqlite3';
const db = new Database(':memory:');
try {
  db.exec('PRAGMA "trusted_schema"=1');
  console.log("Success:", db.pragma('trusted_schema', {simple: true}));
} catch (e) {
  console.error("Error:", e);
}
