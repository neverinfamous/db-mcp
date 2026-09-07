import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

async function main() {
  const transport = new StdioClientTransport({
    command: "bun",
    args: ["run", "src/index.ts"],
    env: { ...process.env, ALLOWED_IO_ROOTS: process.cwd() }
  });

  const client = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
  await client.connect(transport);

  console.log("Connected to MCP server.");

  const testCode = `
    const results = [];

    // Setup: create a test table for analyzeSchema
    await sqlite.core.writeQuery({
      query: \`
        CREATE TABLE test_analyze_schema (
          id INTEGER PRIMARY KEY,
          data JSONB
        );
      \`
    });

    // deeply nested JSON
    await sqlite.core.writeQuery({
      query: \`INSERT INTO test_analyze_schema (data) VALUES (json(?))\`,
      parameters: [JSON.stringify({ nested: { level1: { level2: { level3: "deep" } } } })]
    });

    // malformed buffers
    await sqlite.core.writeQuery({
      query: \`INSERT INTO test_analyze_schema (data) VALUES (?)\`,
      parameters: [Buffer.from([0x81, 0x82, 0x83])]
    });

    // Test analyzeSchema
    try {
      const res = await sqlite.json.analyzeSchema({ table: "test_analyze_schema", column: "data" });
      results.push({ test: "analyzeSchema", success: true, res });
    } catch (e) {
      results.push({ test: "analyzeSchema", success: false, error: e });
    }

    // Test createJsonCollection
    try {
      const res2 = await sqlite.json.createJsonCollection({
        tableName: "test_json_collection",
        idColumn: "my_id",
        dataColumn: "my_data",
        timestamps: true,
        indexes: [{ path: "$.nested.level1" }]
      });
      results.push({ test: "createJsonCollection", success: true, res: res2 });
    } catch (e) {
      results.push({ test: "createJsonCollection", success: false, error: e });
    }

    return results;
  `;

  try {
    const result = await client.callTool({
      name: "sqlite_execute_code",
      arguments: {
        code: testCode,
        transactionMode: "none"
      }
    });
    console.log("Result:", JSON.stringify(result, null, 2));
  } catch (err) {
    console.error("Execution error:", err);
  }

  await transport.close();
}

main().catch(console.error);
