import Database from 'better-sqlite3';
const db = new Database(':memory:');
try {
  db.exec('SELECT "load_extension"(\'foo\')');
  console.log("Success");
} catch (e) {
  console.error("Error:", e);
}
