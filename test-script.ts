import { createOutlierTool } from "./src/adapters/sqlite/tools/stats/inference/outlier.js";
import { createRegressionTool } from "./src/adapters/sqlite/tools/stats/inference/regression.js";
import { NativeSqliteAdapter } from "./src/adapters/sqlite-native/native-sqlite-adapter.js";

async function run() {
  const adapter = new NativeSqliteAdapter({ url: "data/test.db", maxConnections: 1, walMode: true });
  await adapter.connect();

  await adapter.executeWriteQuery("CREATE TABLE IF NOT EXISTS test_crash (id INTEGER PRIMARY KEY, v REAL)");
  await adapter.executeWriteQuery("DELETE FROM test_crash");

  const outlierTool = createOutlierTool(adapter as any);
  const regressionTool = createRegressionTool(adapter as any);
  
  console.log("Calling outlier handler...");
  const r1 = await outlierTool.handler({ table: "test_crash", column: "v" }, {} as any);
  console.log("Outlier Result:", JSON.stringify(r1, null, 2));
  
  console.log("Calling regression handler...");
  const r2 = await regressionTool.handler({ table: "test_crash", xColumn: "v", yColumn: "v" }, {} as any);
  console.log("Regression Result:", JSON.stringify(r2, null, 2));

  await adapter.close();
}

run().catch(e => {
  console.error("Uncaught Error:", e);
  process.exit(1);
});
