import { createTextCaseTool } from "./src/adapters/sqlite/tools/text/formatting.js";
import { NativeSqliteAdapter } from "./src/adapters/sqlite-native/native-sqlite-adapter.js";

async function run() {
  const adapter = new NativeSqliteAdapter();
  await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
  await adapter.executeWriteQuery("CREATE TABLE test_users (id INTEGER, \"has space\" TEXT);", []);
  await adapter.executeWriteQuery("INSERT INTO test_users VALUES (1, 'hello');", []);
  
  const tool = createTextCaseTool(adapter);
  
  try {
    const res = await tool.handler({ table: "test_users", column: "has space", mode: "upper" }, {});
    console.log("Result:", JSON.stringify(res, null, 2));
  } catch (e) {
    console.error("Error:", e);
  }
}

run().catch(console.error);
