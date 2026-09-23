const Database = require('better-sqlite3');
const db = new Database('C:\\Users\\chris\\Desktop\\db-mcp\\data\\test.db');

try {
  const tables = db.prepare(`SELECT type, name, sql FROM sqlite_master WHERE type IN ('table', 'index', 'view', 'trigger') AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 1 WHEN 'index' THEN 2 WHEN 'view' THEN 3 WHEN 'trigger' THEN 4 END, name`).all();
  
  for (const row of tables) {
    if (row.type === 'table') {
      const name = row.name;
      console.log('Processing table:', name);
      
      const isVirtual = row.sql.toUpperCase().includes('VIRTUAL TABLE');
      if (isVirtual) continue;

      const quotedTable = `"${name.replace(/"/g, '""')}"`;
      
      let tableCols = [];
      try {
        const xinfo = db.prepare(`PRAGMA table_xinfo(${quotedTable})`).all();
        tableCols = xinfo.filter(r => r.hidden < 2).map(r => r.name);
      } catch (e) {
        console.error('table_xinfo error:', e.message);
      }
      
      const colsSelectStr = tableCols.length > 0 ? tableCols.map(c => `"${c.replace(/"/g, '""')}"`).join(", ") : "*";
      
      const query = `SELECT rowid as __sys_rowid, ${colsSelectStr} FROM ${quotedTable} ORDER BY rowid ASC LIMIT 5000`;
      
      console.log('Query:', query);
      try {
        const stmt = db.prepare(query);
        stmt.all();
      } catch (e) {
        console.error('ERROR ON QUERY:', e.message);
      }
    }
  }
} catch (e) {
  console.error(e);
}
