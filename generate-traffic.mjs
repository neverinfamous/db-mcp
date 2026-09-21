import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";

async function run() {
  const transport = new SSEClientTransport(new URL("http://127.0.0.1:3120/sse"));
  const client = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
  
  await client.connect(transport);
  console.log("Connected via SSE");

  for (let i = 0; i < 50; i++) {
    try {
      await client.callTool({
        name: "sqlite_database_stats",
        arguments: {}
      });
      process.stdout.write(".");
    } catch (err) {
      process.stdout.write("E");
    }
    await new Promise(r => setTimeout(r, 100)); // Sleep 100ms
  }
  console.log("\nFinished 50 tool calls!");
  process.exit(0);
}
run().catch(console.error);
