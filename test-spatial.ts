import { createNativeSqliteAdapter } from "./src/adapters/sqlite-native/native-sqlite-adapter.ts";
import { getCodeModeTools } from "./src/adapters/sqlite/tools/codemode.ts";
import path from "node:path";

async function run() {
  const dbPath = path.join(process.cwd(), "data", "test.db");
  const config = {
    type: "sqlite" as const,
    connectionString: dbPath
  };
  const adapter = await createNativeSqliteAdapter(config);
  await adapter.connect(config);

  const tools = getCodeModeTools(adapter);
  const executeCode = tools.find(t => t.name === "sqlite_execute_code");

  const context = {
    auth: { scopes: ["write", "read"], sub: "test", client_id: "test" },
    clientIp: "127.0.0.1"
  };

  const testCode = `
    sqlite.geo.spatialiteLoad();
    sqlite.geo.spatialiteCreateTable({
      tableName: "test_spatial",
      geometryColumn: "geom",
      geometryType: "POINT",
      srid: 4326
    });

    const runImport = sqlite.geo.spatialiteImport;
    const result = await runImport({
      tableName: "test_spatial",
      format: "geojson",
      data: JSON.stringify({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [-73.935242, 40.730610] },
            properties: { name: "NYC" }
          }
        ]
      })
    });
    return result;
  `;
  const response = await executeCode.handler({
    code: testCode,
    readonly: false,
    timeout: 5000
  }, context);
  console.log("GOOD DATA:");
  console.log(JSON.stringify(response, null, 2));

  // test edge cases
  const badDataCode = `
    const runImport = sqlite.geo.spatialiteImport;
    return await runImport({
      tableName: "test_spatial",
      format: "geojson",
      data: "{"
    });
  `;
  const badDataResponse = await executeCode.handler({
    code: badDataCode,
    readonly: false,
    timeout: 5000
  }, context);
  console.log("BAD DATA:");
  console.log(JSON.stringify(badDataResponse, null, 2));
}

run().catch(console.error);
