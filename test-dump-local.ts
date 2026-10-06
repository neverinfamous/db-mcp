import { SqliteAdapter } from "./src/adapters/sqlite/sqlite-adapter.js";
import { createDumpTool } from "./src/adapters/sqlite/tools/admin/backup/dump.js";

async function main() {
  const adapter = new SqliteAdapter({
    type: "sqlite",
    path: "C:/Users/chris/Desktop/db-mcp/data/test.db",
    allowedIoRoots: ["C:/Users/chris/Desktop/db-mcp"]
  });
  
  // Need to provide proper config so adapter.connect() doesn't fail
  await adapter.connect();
  
  const dumpTool = createDumpTool(adapter);
  const res = await dumpTool.handler({ outputPath: "C:/Users/chris/Desktop/db-mcp/data/test_dump_direct.sql" }, { progressToken: "" });
  console.log(JSON.stringify(res, null, 2));
}

main().catch(console.error);
