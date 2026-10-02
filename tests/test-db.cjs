const Database = require('better-sqlite3');
const db = new Database('./data/e2e-native-test.db');
const sql = `SELECT DISTINCT json_each.key FROM (SELECT * FROM test_jsonb_docs WHERE json_valid(doc, 15)) AS t CROSS JOIN json_each(t.doc, '$') WHERE typeof(json_each.key) IN ('text', 'integer') LIMIT 100`;
const rows = db.prepare(sql).all();
console.log("JSON_VALID 15 ROWS:", rows);

const sql2 = `SELECT DISTINCT json_each.key FROM (SELECT * FROM test_jsonb_docs WHERE json_valid(doc)) AS t CROSS JOIN json_each(t.doc, '$') WHERE typeof(json_each.key) IN ('text', 'integer') LIMIT 100`;
const rows2 = db.prepare(sql2).all();
console.log("JSON_VALID 0 ROWS:", rows2);

const sql3 = `SELECT DISTINCT json_each.key FROM test_jsonb_docs AS t CROSS JOIN json_each(t.doc, '$') WHERE typeof(json_each.key) IN ('text', 'integer') LIMIT 100`;
const rows3 = db.prepare(sql3).all();
console.log("NO WHERE ROWS:", rows3);
