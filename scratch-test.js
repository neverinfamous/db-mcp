import Database from 'better-sqlite3';
const db = new Database(':memory:');
db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE)');
db.exec('INSERT INTO users (email) VALUES (\'test@test.com\')');
db.exec('BEGIN TRANSACTION');
console.log('inTx before:', db.inTransaction);
try {
  db.prepare('INSERT OR ROLLBACK INTO users (email) VALUES (\'test@test.com\')').run();
} catch (e) {
  console.log('Error caught:', e.message);
}
console.log('inTx after:', db.inTransaction);
