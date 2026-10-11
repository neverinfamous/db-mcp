import { createJsonDiffTool } from "./src/adapters/sqlite/tools/json-operations/diff.js";
import { NativeSqliteAdapter } from "./src/adapters/sqlite-native/native-sqlite-adapter.js";

async function main() {
  const adapter = new NativeSqliteAdapter({ config: { type: "sqlite", dbPath: ":memory:" } } as any);
  await adapter.connect();
  
  await adapter.executeWriteQuery("CREATE TABLE test_json_adv (id INT PRIMARY KEY, data TEXT)");
  await adapter.executeWriteQuery("INSERT INTO test_json_adv (id, data) VALUES (1, '{\"a\": 1, \"b\": 2}')");
  await adapter.executeWriteQuery("INSERT INTO test_json_adv (id, data) VALUES (2, '{\"a\": 1, \"b\": 3}')");
  await adapter.executeWriteQuery("INSERT INTO test_json_adv (id, data) VALUES (3, '{malformed')");
  
  const tool = createJsonDiffTool(adapter as any);
  const result = await tool.handler({ table: "test_json_adv", column: "data", path1: "$.a", path2: "$.b" }, {} as any);
  
  console.log(JSON.stringify(result, null, 2));
  
  await adapter.close();
}

main().catch(console.error);
