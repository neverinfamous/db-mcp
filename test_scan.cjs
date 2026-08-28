const db = require('better-sqlite3')(':memory:'); 
db.exec('CREATE TABLE "test space" (col INT);'); 
console.log(db.prepare('EXPLAIN QUERY PLAN SELECT * FROM "test space"').all());
