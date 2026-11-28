import { cleanupDbMcpE2eServers } from "../../scripts/cleanup-ports.js";

/**
 * Playwright global teardown for db-mcp E2E tests.
 * Sweeps any orphaned db-mcp E2E HTTP server processes after the run finishes.
 */
export default async function globalTeardown(): Promise<void> {
  await cleanupDbMcpE2eServers(false);
}
