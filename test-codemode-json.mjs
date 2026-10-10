import { SqliteAdapter } from "./src/adapters/sqlite/sqlite-adapter.js";

async function main() {
  const config = {
    filepath: "./data/test.db",
    autoInit: true
  };
  const adapter = new SqliteAdapter(config);
  await adapter.initialize();

  const { createCodeModeTool } = await import("./src/codemode/tools.js");
  const codeModeTool = createCodeModeTool(adapter);

  const testCode = `
    const typeRes = await sqlite.json.type({
      table: 'test_jsonb_docs',
      column: 'doc',
      path: '$.type',
      limit: 10
    });
    
    const arrayLen = await sqlite.json.arrayLength({
      table: 'test_jsonb_docs',
      column: 'tags',
      limit: 10
    });
    
    // Malformed JSON check (empty string, malformed buffer)
    await sqlite.core.writeQuery("CREATE TABLE IF NOT EXISTS test_malformed (id INTEGER PRIMARY KEY, j TEXT, b BLOB)");
    await sqlite.core.writeQuery("INSERT INTO test_malformed (j, b) VALUES ('{ malformed }', X'1234'), ('', X''), ('[]', X'5B5D')");
    
    let typeErr;
    try {
      await sqlite.json.type({ table: 'test_malformed', column: 'j' });
    } catch(e) { typeErr = e; }

    let arrErr;
    try {
      await sqlite.json.arrayLength({ table: 'test_malformed', column: 'j' });
    } catch(e) { arrErr = e; }

    let typeBlobErr;
    try {
      await sqlite.json.type({ table: 'test_malformed', column: 'b' });
    } catch(e) { typeBlobErr = e; }

    return { typeRes, arrayLen, typeErr, arrErr, typeBlobErr };
  `;

  const result = await codeModeTool.handler({ code: testCode }, { requestMeta: {} });
  console.log(JSON.stringify(result, null, 2));
}

main().catch(console.error);
