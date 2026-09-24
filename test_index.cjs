const db = require('better-sqlite3')('data/test.db');
db.exec(`CREATE TABLE "temp"."test10"(data text); CREATE INDEX "temp"."idx10" ON "test10"(json_extract("data", '$.name'));`);
console.log('done');
