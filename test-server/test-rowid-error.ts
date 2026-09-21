import { NativeSqliteAdapter } from "../src/adapters/sqlite-native/native-sqlite-adapter.js";

async function run() {
  const adapter = new NativeSqliteAdapter({ 
    file: ":memory:", 
    readOnly: false,
    useMemoryDb: true 
  });
  
  await adapter.executeWriteQuery("CREATE TABLE test_no_rowid (id TEXT PRIMARY KEY, name TEXT) WITHOUT ROWID");
  
  try {
    await adapter.executeReadQuery("SELECT rowid FROM test_no_rowid");
  } catch (err: any) {
    console.log("Error details:", {
      code: err.code,
      message: err.message,
      name: err.name,
      details: err.details
    });
  }
}
run();
