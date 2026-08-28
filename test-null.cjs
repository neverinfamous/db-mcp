const db = require('better-sqlite3')(':memory:');
try {
  console.log(db.prepare("SELECT json_each.key FROM (SELECT null as c) AS t CROSS JOIN json_each(t.c, '$')").all());
} catch (e) {
  console.error(e.message);
}
