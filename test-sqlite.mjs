import Database from 'better-sqlite3';

const db = new Database(':memory:');
db.exec('CREATE TABLE test_malformed (id INTEGER PRIMARY KEY, j TEXT, b BLOB)');
db.exec("INSERT INTO test_malformed (j, b) VALUES ('{ malformed }', X'1234'), ('', X''), ('[]', X'5B5D')");

console.log('type on malformed text:', (() => { try { return db.prepare('SELECT json_type(j) FROM test_malformed').all(); } catch(e) { return e.message; } })());
console.log('array_length on malformed text:', (() => { try { return db.prepare('SELECT json_array_length(j) FROM test_malformed').all(); } catch(e) { return e.message; } })());
console.log('type on blob:', (() => { try { return db.prepare('SELECT json_type(b) FROM test_malformed').all(); } catch(e) { return e.message; } })());
