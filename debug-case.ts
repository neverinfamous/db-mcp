import { createTextCaseTool } from "./src/adapters/sqlite/tools/text/formatting.js";
import { NativeSqliteAdapter } from "./src/adapters/sqlite-native/native-sqlite-adapter.js";
import Database from "better-sqlite3";

async function run() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE test_users (id INTEGER, email TEXT); INSERT INTO test_users VALUES (1, 'hello@world.com');");
  
  const adapter = new NativeSqliteAdapter(db, { type: "sqlite", dbPath: ":memory:", auditLog: false, metricsExport: false } as any);
  await adapter.connect();
  const tool = createTextCaseTool(adapter);
  
  try {
    const res = await tool.handler({ table: "test_users", column: "has space", mode: "upper" }, {});
    console.log("Result:", JSON.stringify(res, null, 2));
  } catch (e) {
    console.error("Error:", e);
  }
}

run().catch(console.error);
