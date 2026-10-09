import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import * as path from "path";
import * as fs from "fs";
import { spawn } from "child_process";

async function main() {
  const dbMcpDir = "C:\\Users\\chris\\Desktop\\db-mcp";
  const cmd = "node";
  const args = [path.join(dbMcpDir, "build", "index.js")];
  
  const transport = new StdioClientTransport({
    command: cmd,
    args: args,
    env: { ...process.env, ALLOWED_IO_ROOTS: "C:\\Users\\chris\\Desktop\\db-mcp" }
  });

  const client = new Client(
    { name: "test-client", version: "1.0.0" },
    { capabilities: {} }
  );

  await client.connect(transport);
  
  const testValidatePath = async (p: string) => {
    try {
      const res = await client.callTool({
        name: "sqlite_execute_code",
        arguments: {
          code: `return await sqlite.json.validatePath({ path: ${JSON.stringify(p)} });`
        }
      });
      console.log("validatePath:", p, "->", JSON.stringify(res, null, 2));
    } catch (e) {
      console.error("validatePath error:", p, "->", e);
    }
  };

  await testValidatePath("$.name");
  await testValidatePath("$[0]");
  await testValidatePath("invalid path");
  await testValidatePath("");

  const testMerge = async (argsObj: any) => {
    try {
      const res = await client.callTool({
        name: "sqlite_execute_code",
        arguments: {
          code: `return await sqlite.json.merge(${JSON.stringify(argsObj)});`
        }
      });
      console.log("merge:", JSON.stringify(argsObj), "->", JSON.stringify(res, null, 2));
    } catch (e) {
      console.error("merge error:", JSON.stringify(argsObj), "->", e);
    }
  };

  // setup table
  await client.callTool({
    name: "sqlite_execute_code",
    arguments: {
      code: `await sqlite.core.execute({ sql: "CREATE TABLE IF NOT EXISTS test_json_merge (id INTEGER PRIMARY KEY, data TEXT);" });
             await sqlite.core.execute({ sql: "INSERT INTO test_json_merge (id, data) VALUES (1, '{\"a\": 1}');" });`
    }
  });

  await testMerge({ table: "test_json_merge", column: "data", conditions: [{ column: "id", operator: "=", value: 1 }], mergeData: { b: 2 } });
  
  // Clean up
  await client.callTool({
    name: "sqlite_execute_code",
    arguments: {
      code: `await sqlite.core.execute({ sql: "DROP TABLE test_json_merge;" });`
    }
  });

  process.exit(0);
}

main().catch(console.error);
