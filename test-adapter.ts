import { createNativeSqliteAdapter } from './src/adapters/sqlite-native/native-sqlite-adapter.js';
import { logger } from './src/utils/logger/index.js';

async function main() {
  const adapter = createNativeSqliteAdapter();
  await adapter.connect({ type: 'sqlite', connectionString: 'test2.db' });
  
  // enable WAL
  await adapter.rawQuery('PRAGMA journal_mode=WAL');
  
  // checkpoint via rawQuery
  try {
    const res = await adapter.rawQuery('PRAGMA wal_checkpoint(PASSIVE)');
    console.log('rawQuery PASSIVE worked:', res.rows);
  } catch (e) {
    console.error('rawQuery PASSIVE failed:', e.message);
  }
  
  // checkpoint via executeReadQuery
  try {
    const res = await adapter.executeReadQuery('PRAGMA wal_checkpoint(PASSIVE)');
    console.log('executeReadQuery PASSIVE worked:', res.rows);
  } catch (e) {
    console.error('executeReadQuery PASSIVE failed:', e.message);
  }
}
main().catch(console.error);
