import Database from 'better-sqlite3';

const db = new Database(':memory:');
db.exec('CREATE TABLE test_malformed (id INTEGER PRIMARY KEY, j TEXT, b BLOB)');
db.exec("INSERT INTO test_malformed (j, b) VALUES ('{ malformed }', X'1234'), ('', X''), ('[]', X'5B5D')");

console.log('type on malformed text:', (() => { try { return db.prepare("SELECT CASE WHEN j IS NULL THEN NULL WHEN json_valid(j) = 0 THEN 'invalid' ELSE json_type(j, '$') END as type FROM test_malformed").all(); } catch(e) { return e.message; } })());
console.log('array_length on malformed text:', (() => { try { return db.prepare("SELECT CASE WHEN json_valid(j) = 0 THEN NULL WHEN json_type(j, '$') = 'array' THEN json_array_length(j, '$') ELSE NULL END as length FROM test_malformed").all(); } catch(e) { return e.message; } })());
