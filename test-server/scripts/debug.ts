import { SqliteAdapter } from "../../src/adapters/sqlite/sqlite-adapter.js";
import { buildForeignKeyGraph } from "../../src/adapters/sqlite/tools/introspection/graph/helpers.js";
import { createCascadeSimulatorTool } from "../../src/adapters/sqlite/tools/introspection/graph/tools.js";

async function run() {
  const adapter = new SqliteAdapter();
  await adapter.init({ path: "../../data/test.db" });
  
  const { fkInfo } = await buildForeignKeyGraph(adapter, {});
  const filtered = fkInfo.filter(fk => fk.fromTable === "test_cycle_b" || fk.toTable === "test_cycle_a");
  console.log("FK INFO:");
  console.log(JSON.stringify(filtered, null, 2));

  const tool = createCascadeSimulatorTool(adapter);
  const result = await tool.handler({ table: "test_cycle_a", operation: "DELETE" }, {} as any);
  
  console.log("TOOL RESULT:");
  console.log(JSON.stringify(result, null, 2));
}

run().catch(console.error);
