import { NativeSqliteAdapter } from "./src/adapters/sqlite-native/native-sqlite-adapter.js";
import { getNativeToolDefinitions } from "./src/adapters/sqlite-native/registration/index.js";
import { WorkerSandbox } from "./src/codemode/worker-sandbox.js";
import { toolNameToMethodName } from "./src/codemode/api-constants.js";
import { buildContext } from "./src/cli/request-context.js";

async function runTests() {
  const adapter = new NativeSqliteAdapter("data/test.db");
  await adapter.connect({ type: "sqlite", connectionString: "data/test.db" });
  const tools = getNativeToolDefinitions(adapter);

  const sandbox = new WorkerSandbox(adapter);
  
  async function runQuery(code) {
    const res = await sandbox.execute(code, tools, buildContext({}));
    return JSON.stringify(res);
  }

  const q1 = `
    const res = await sqlite.stats.statsHypothesis({ table: "test_measurements", column: "temperature", testType: "ttest_one", expectedMean: 10 });
    return res;
  `;
  console.log("Hypo 1 (ttest_one):", await runQuery(q1));

  const q2 = `
    const res = await sqlite.stats.statsHypothesis({ table: "test_measurements", column: "temperature", column2: "humidity", testType: "ttest_two" });
    return res;
  `;
  console.log("Hypo 2 (ttest_two):", await runQuery(q2));

  const q3 = `
    const res = await sqlite.stats.windowRowNumber({ table: "test_measurements", partitionBy: "sensor_id", orderBy: "measured_at ASC" });
    return res;
  `;
  console.log("Window 1:", await runQuery(q3));

  const q4 = `
    const res = await sqlite.stats.statsHypothesis({ table: "zero_var", column: "col1", column2: "col2", testType: "ttest_two" });
    return res;
  `;
  console.log("Hypo Zero Var:", await runQuery(q4));

  const q5 = `
    const res = await sqlite.stats.windowRowNumber({ table: "test_measurements", orderBy: "measured_at ASC" });
    return res;
  `;
  console.log("Window No Part:", await runQuery(q5));

  await sandbox.terminate();
  await adapter.disconnect();
}

runTests();
