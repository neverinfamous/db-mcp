import Database from 'better-sqlite3';
const db = new Database('test.db');

try {
  // enable via iterate
  const enableIter = db.prepare('PRAGMA journal_mode=WAL').iterate();
  for (const row of enableIter) {
    console.log('Enable row:', row);
    break; // We break here simulating the case where we don't exhaust if it returns >1? No, we don't break in our code.
    // wait, in db-mcp we don't break. 
  }
} catch (e) {
  console.error('Error enable:', e);
}

try {
  // get mode via all
  const modeRows = db.prepare('PRAGMA journal_mode').all();
  console.log('Mode rows:', modeRows);
} catch (e) {
  console.error('Error mode:', e);
}

try {
  // checkpoint via iterate
  const iter = db.prepare('PRAGMA wal_checkpoint(PASSIVE)').iterate();
  for (const row of iter) {
    console.log('PASSIVE iterate() row:', row);
    // we don't break
  }
  console.log('PASSIVE iterate() DONE');
} catch (e) {
  console.error('Error PASSIVE iterate():', e.message);
}
