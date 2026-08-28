const db = require('better-sqlite3')(':memory:');
try {
  console.log('$.a[0][#] ->', db.prepare("SELECT json_insert('{\"a\":[[1,2]]}', '$.a[0][#]', 3) as r").get().r);
} catch (e) {
  console.error('$.a[0][#] failed', e.message);
}
try {
  console.log('$.a[0#] ->', db.prepare("SELECT json_insert('{\"a\":[[1,2]]}', '$.a[0#]', 3) as r").get().r);
} catch (e) {
  console.error('$.a[0#] failed', e.message);
}
