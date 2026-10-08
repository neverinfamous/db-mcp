import { NativeSqliteAdapter } from "./src/adapters/sqlite-native/native-sqlite-adapter.js";
import { getNativeToolDefinitions } from "./src/adapters/sqlite-native/registration/index.js";
import { resolveAliases } from "./src/adapters/sqlite/types.js";

async function run() {
  const adapter = new NativeSqliteAdapter("data/test.db");
  await adapter.connect({ type: "sqlite", connectionString: "data/test.db" });
  await adapter.executeWriteQuery(`
    CREATE TABLE IF NOT EXISTS test_measurements (
      id INTEGER PRIMARY KEY,
      sensor_id INTEGER,
      temperature REAL,
      humidity REAL,
      pressure REAL,
      measured_at TEXT
    )
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO test_measurements (sensor_id, temperature, humidity, pressure, measured_at)
    VALUES
      (1, 10.5, 50.1, 1010.5, '2023-01-01 10:00:00'),
      (1, 10.6, 50.2, 1010.6, '2023-01-01 10:01:00'),
      (1, 10.4, 50.0, 1010.4, '2023-01-01 10:02:00'),
      (2, 20.5, 60.1, 1012.5, '2023-01-01 10:00:00'),
      (2, 20.6, 60.2, 1012.6, '2023-01-01 10:01:00'),
      (2, 20.4, 60.0, 1012.4, '2023-01-01 10:02:00')
  `);

  const tools = getNativeToolDefinitions(adapter);

  const statsHypo = tools.find(t => t.name === "sqlite_stats_hypothesis");
  const rowNumber = tools.find(t => t.name === "sqlite_window_row_number");

  // Edge case 1: zero variance
  await adapter.executeWriteQuery("CREATE TABLE IF NOT EXISTS zero_var (col1 REAL, col2 REAL)");
  await adapter.executeWriteQuery("INSERT INTO zero_var (col1, col2) VALUES (1, 2), (1, 2), (1, 2)");
  const hResZero = await statsHypo.handler({ table: "zero_var", column: "col1", column2: "col2", testType: "ttest_two" }, {});
  console.log("Hypo Zero Var:", JSON.stringify(hResZero));

  // Edge case 2: chi_square insufficient categories
  const hResChi = await statsHypo.handler({ table: "zero_var", column: "col1", groupColumn: "col2", testType: "chi_square" }, {});
  console.log("Hypo Chi:", JSON.stringify(hResChi));

  // Edge case 3: window function no partition
  const wResNoPart = await rowNumber.handler({ table: "test_measurements", orderBy: "measured_at ASC" }, {});
  console.log("Window No Part:", JSON.stringify(wResNoPart));

  // Edge case 4: window function invalid column
  const wResInvalid = await rowNumber.handler({ table: "test_measurements", orderBy: "invalid_col ASC" }, {});
  console.log("Window Invalid:", JSON.stringify(wResInvalid));

  await adapter.disconnect();
}
run();
