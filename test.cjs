const db = require('better-sqlite3')(':memory:'); 
db.exec('CREATE TABLE "test space" (col INT); CREATE INDEX "idx space" ON "test space"(col);'); 
console.log(db.prepare('EXPLAIN QUERY PLAN SELECT * FROM "test space" WHERE col = 1').all());
