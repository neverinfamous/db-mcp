import { createNativeSqliteAdapter } from "./dist/adapters/sqlite-native/native-sqlite-adapter.js";
import { getCodeModeTools } from "./dist/adapters/sqlite/tools/codemode.js";
import path from "node:path";
import fs from "node:fs";

async function run() {
  const dbPath = path.join(process.cwd(), "data", "test.db");
  const adapter = await createNativeSqliteAdapter({
    type: "sqlite",
    connectionString: dbPath
  });

  const tools = getCodeModeTools(adapter);
  const executeCode = tools.find(t => t.name === "sqlite_execute_code");

  const testCode = `
    sqlite.spatialite.load();
    sqlite.spatialite.createTable({
      tableName: "test_spatial",
      geometryColumn: "geom",
      geometryType: "POINT",
      srid: 4326
    });

    const result = await sqlite.spatialite.import({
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

  const context = {
    auth: null,
    clientIp: "127.0.0.1"
  };

  const response = await executeCode.handler({
    code: testCode,
    readonly: false,
    timeout: 5000
  }, context);

  console.log(JSON.stringify(response, null, 2));

  // test domain error / zod error edge cases
  const badDataCode = `
    return await sqlite.spatialite.import({
      tableName: "test_spatial",
      format: "geojson",
      data: "{" // malformed JSON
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
