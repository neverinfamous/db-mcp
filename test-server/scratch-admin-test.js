// Code Mode script to test virtualTableInfo and dropVirtualTable
const results = [];

try {
  // 1. Create a virtual table (FTS5) to test with.
  sqlite.core.writeQuery({ sql: `CREATE VIRTUAL TABLE test_fts USING fts5(title, body);` });
  
  // Test virtualTableInfo
  const info1 = sqlite.admin.virtualTableInfo({ tableName: 'test_fts' });
  results.push({ name: 'virtualTableInfo_success', res: info1 });
  
  // Create a regular table to test the negative case
  sqlite.core.writeQuery({ sql: `CREATE TABLE test_reg(id INTEGER PRIMARY KEY);` });
  const info2 = sqlite.admin.virtualTableInfo({ tableName: 'test_reg' });
  results.push({ name: 'virtualTableInfo_regular_table', res: info2 });

  const info3 = sqlite.admin.virtualTableInfo({ tableName: 'does_not_exist' });
  results.push({ name: 'virtualTableInfo_missing', res: info3 });

  // Now test dropVirtualTable
  const drop1 = sqlite.admin.dropVirtualTable({ tableName: 'test_reg' });
  results.push({ name: 'dropVirtualTable_regular', res: drop1 });
  
  const drop2 = sqlite.admin.dropVirtualTable({ tableName: 'does_not_exist' });
  results.push({ name: 'dropVirtualTable_missing', res: drop2 });

  const drop3 = sqlite.admin.dropVirtualTable({ tableName: 'does_not_exist', ifExists: true });
  results.push({ name: 'dropVirtualTable_missing_ifExists', res: drop3 });

  const drop4 = sqlite.admin.dropVirtualTable({ tableName: 'test_fts' });
  results.push({ name: 'dropVirtualTable_success', res: drop4 });

} catch (err) {
  results.push({ error: err.message, stack: err.stack });
}

// Clean up
try {
  sqlite.core.writeQuery({ sql: `DROP TABLE IF EXISTS test_fts;` });
  sqlite.core.writeQuery({ sql: `DROP TABLE IF EXISTS test_reg;` });
} catch(e) {}

return results;
