import { createNativeAdapter } from "./src/adapters/sqlite-native/index.js";
import { tryLoadSpatialite } from "./src/adapters/sqlite-native/tools/spatialite/loader.js";

async function main() {
  const adapter = await createNativeAdapter({ path: "./data/test.db" });
  await adapter.connect();
  
  process.env.SPATIALITE_PATH = "./extensions/mod_spatialite-5.1.0-win-amd64/mod_spatialite.dll";
  const loadRes = tryLoadSpatialite(adapter as any);
  console.log("Load result:", loadRes);
  
  const hasMetadata = await adapter.executeReadQuery("SELECT name FROM sqlite_master WHERE type='table' AND name='geometry_columns'");
  console.log("hasMetadata:", hasMetadata);
  
  try {
    const sridCount = await adapter.executeReadQuery("SELECT count(*) as count FROM spatial_ref_sys");
    console.log("srid count:", sridCount);
  } catch (e) {
    console.log("srid error:", e.message);
  }
  
  await adapter.executeWriteQuery("CREATE TABLE IF NOT EXISTS _e2e_spatial_test (label TEXT)");
  
  try {
    const addRes = await adapter.executeReadQuery("SELECT AddGeometryColumn('_e2e_spatial_test', 'geom', 4326, 'POINT', 'XY') as res");
    console.log("AddGeometryColumn:", addRes);
  } catch(e) {
    console.log("AddGeometryColumn error:", e.message);
  }

  await adapter.close();
}

main().catch(console.error);
