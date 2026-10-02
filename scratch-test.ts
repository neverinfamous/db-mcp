import { createSqliteAdapter } from "./src/adapters/sqlite/sqlite-adapter.js";
import { createMemoryUsageTool } from "./src/adapters/sqlite/tools/monitoring/metrics.js";

async function test() {
  const adapter = createSqliteAdapter();
  await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
  
  const tool = createMemoryUsageTool(adapter);
  const result = await tool.handler({ database: "invalid_db" }, {} as any);
  
  console.log(JSON.stringify(result, null, 2));
}

test().catch(console.error);
