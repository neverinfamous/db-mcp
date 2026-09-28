
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import fs from 'fs';

async function run() {
  const transport = new StdioClientTransport({
    command: 'node',
    args: ['dist/cli.js', 'start', '--transport', 'stdio', '--audit-log', 'false'],
    env: { ...process.env, ALLOWED_IO_ROOTS: process.cwd() }
  });
  
  const client = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });
  await client.connect(transport);
  
  const failures = [];
  
  const exec = async (code) => {
    const res = await client.callTool({ name: "sqlite_execute_code", arguments: { code } });
    const content = res.content[0].text;
    const match = content.match(/<database_output>\s*([\s\S]*?)\s*<\/database_output>/);
    const jsonStr = match ? match[1] : content;
    const parsed = JSON.parse(jsonStr);
    return parsed.result;
  };
  
  try {
    // 1. cascadeSimulator
    let cascade1 = await exec(`return await sqlite.introspection.cascadeSimulator({ table: "test_products", operation: "DELETE" })`);
    if (!cascade1.success || cascade1.affectedTables.length === 0) {
      failures.push("cascadeSimulator basic failed");
    }
    
    // Invalid table
    let cascade2 = await exec(`return await sqlite.introspection.cascadeSimulator({ table: "nonexistent", operation: "DELETE" })`);
    if (cascade2.success) failures.push("cascadeSimulator invalid table should fail");
    if (cascade2.code !== "TABLE_NOT_FOUND") failures.push("cascadeSimulator should return TABLE_NOT_FOUND");
    
    // 2. schemaSnapshot
    let snap1 = await exec(`return await sqlite.introspection.schemaSnapshot({ compact: true })`);
    if (!snap1.success || !snap1.snapshot.tables) {
      failures.push("schemaSnapshot basic failed");
    }
    
    // Exclude system
    let snap2 = await exec(`return await sqlite.introspection.schemaSnapshot({ excludeSystemTables: true })`);
    if (!snap2.success) failures.push("schemaSnapshot excludeSystemTables failed");
    
    let snap3 = await exec(`return await sqlite.introspection.schemaSnapshot({ sections: ["tables"] })`);
    if (snap3.snapshot.views || snap3.snapshot.indexes) failures.push("schemaSnapshot sections filter failed");

    console.log(JSON.stringify({ failures }, null, 2));
  } catch (err) {
    console.error(err);
    failures.push(err.message);
  } finally {
    process.exit(failures.length > 0 ? 1 : 0);
  }
}

run();
