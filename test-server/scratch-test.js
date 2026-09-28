import { createModuleLogger } from "../../src/utils/logger/module-logger.js";
import { SandboxPool } from "../../src/codemode/sandbox.js";

async function run() {
  const pool = new SandboxPool({
    maxSandboxes: 1,
    maxMemoryMb: 64,
    timeoutMs: 5000,
  });

  const sb = await pool.acquire();

  // Test vector get and delete using raw codemode if possible?
  // Actually, I can just use the tool sqlite_execute_code via MCP.
}

run();
