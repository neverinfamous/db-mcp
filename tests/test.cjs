const Database = require('better-sqlite3');
const db = new Database(':memory:');
db.exec("CREATE TABLE t(doc blob); INSERT INTO t VALUES (jsonb('{\"type\":\"article\"}'));");
const row = db.prepare("SELECT DISTINCT json_each.key as k, typeof(json_each.key) as type FROM (SELECT * FROM t WHERE json_valid(doc, 15)) AS t1 CROSS JOIN json_each(t1.doc, '$')").get();
console.log(row);
