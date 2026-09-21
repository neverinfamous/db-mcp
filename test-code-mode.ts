import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

async function main() {
  const transport = new StdioClientTransport({
    command: "bun",
    args: ["run", "src/index.ts"],
    env: { ...process.env, ALLOWED_IO_ROOTS: process.cwd() }
  });

  const client = new Client(
    { name: "test-client", version: "1.0.0" },
    { capabilities: { tools: {} } }
  );

  await client.connect(transport);

  console.log("Connected to MCP server");

  const result = await client.callTool({
    name: "sqlite_execute_code",
    arguments: {
      code: `(async () => {
        const results = [];
        await sqlite.migration.migrationInit();
        
        try {
            const h = await sqlite.migration.migrationHistory({});
            results.push({ test: 'history empty', success: true, count: h.length });
        } catch(e) {
            results.push({ test: 'history empty', success: false, error: e.message });
        }

        try {
            const h = await sqlite.migration.migrationStatus();
            results.push({ test: 'status empty', success: true, status: h });
        } catch(e) {
            results.push({ test: 'status empty', success: false, error: e.message });
        }

        try {
            await sqlite.migration.migrationHistory({ limit: -1 });
        } catch(e) {
            results.push({ test: 'history limit error', error: e.message });
        }

        return [{ data: results }];
      })();`
    }
  });

  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

main().catch(console.error);
