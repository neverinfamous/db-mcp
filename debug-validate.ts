import { validateColumnExists } from "./src/adapters/sqlite/tools/column-validation.js";
import { NativeSqliteAdapter } from "./src/adapters/sqlite-native/native-sqlite-adapter.js";
import Database from "better-sqlite3";

async function run() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE test_users (id INTEGER, \"has space\" TEXT); INSERT INTO test_users VALUES (1, 'hello');");
  const adapter = new NativeSqliteAdapter(db, { type: "sqlite", dbPath: ":memory:", auditLog: false, metricsExport: false } as any);
  await adapter.connect();

  console.log("Testing validateColumnExists:");
  try {
    await validateColumnExists(adapter, "test_users", "has space");
    console.log("Success!");
  } catch (e) {
    console.error("Threw:", e);
  }
}

run().catch(console.error);
