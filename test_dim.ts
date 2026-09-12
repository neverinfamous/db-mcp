import { validateDimensions } from './src/adapters/sqlite/tools/vector/storage.js';
import { NativeSqliteAdapter } from './src/adapters/sqlite-native/native-sqlite-adapter.js';
async function run() {
  const adapter = new NativeSqliteAdapter({ dbPath: ':memory:' });
  await adapter.initialize();
  await adapter.executeQuery('CREATE TABLE t (id INT, vec TEXT)');
  await adapter.executeQuery('INSERT INTO t VALUES (1, \'not a vec\')');
  await adapter.executeQuery('INSERT INTO t VALUES (2, \'[1,2,3]\')');
  const res = await validateDimensions(adapter, 't', 't', 'vec');
  console.log(JSON.stringify(res));
}
run();
