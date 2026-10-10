import { NativeSqliteAdapter } from "./src/adapters/sqlite-native/native-sqlite-adapter.js";
import { createJsonTypeTool, createJsonArrayLengthTool } from "./src/adapters/sqlite/tools/json-operations/crud.js";

async function main() {
  const config = {
    type: 'sqlite',
    filepath: "./data/test.db",
    autoInit: true
  };
  const adapter = new NativeSqliteAdapter(config);
  await adapter.connect();

  const typeTool = createJsonTypeTool(adapter);
  const arrayLenTool = createJsonArrayLengthTool(adapter);

  // set up table
  await adapter.executeWriteQuery("CREATE TABLE IF NOT EXISTS test_malformed (id INTEGER PRIMARY KEY, j TEXT, b BLOB)");
  await adapter.executeWriteQuery("INSERT INTO test_malformed (j, b) VALUES ('{ malformed }', X'1234'), ('', X''), ('[]', X'5B5D')");

  const typeRes = await typeTool.handler({ table: 'test_malformed', column: 'j' }, { requestMeta: {} });
  const arrRes = await arrayLenTool.handler({ table: 'test_malformed', column: 'j' }, { requestMeta: {} });
  
  const typeBlobRes = await typeTool.handler({ table: 'test_malformed', column: 'b' }, { requestMeta: {} });

  console.log(JSON.stringify({ typeRes, arrRes, typeBlobRes }, null, 2));
}

main().catch(console.error);
