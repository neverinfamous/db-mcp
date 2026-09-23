const Database = require('better-sqlite3');
const db = new Database('C:\\Users\\chris\\Desktop\\db-mcp\\data\\test.db');
db.prepare('DROP TABLE "a.b"').run();
console.log('Dropped');
