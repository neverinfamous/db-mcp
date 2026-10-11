import { test, expect } from "@playwright/test";
import { startServer, stopServer, createClient, callToolAndParse, expectSuccess, expectHandlerError } from "../../../tests/e2e/helpers.js";
import { type Client } from "@modelcontextprotocol/sdk/client/index.js";
import { randomInt } from "node:crypto";

test.describe("Advanced admin part 8", () => {
  let client: Client;
  const port = 49000 + randomInt(1000);
  const baseURL = `http://localhost:${port}`;

  test.beforeAll(async () => {
    // Start standard test DB
    const cp = require("node:child_process");
    cp.execSync("node test-server/scripts/reset-database.mjs", { stdio: "inherit" });
    
    // We want the db to be data/test.db
    await startServer(port, ["--sqlite", "data/test.db", "--tool-filter", "full"]);
    client = await createClient(baseURL);
  });

  test.afterAll(async () => {
    if (client) await client.close();
    stopServer(port);
  });

  test("virtualTableInfo FTS5", async () => {
    const payload = await callToolAndParse(client, "sqlite_execute_code", {
      code: `return await sqlite.admin.virtualTableInfo({ tableName: "test_articles_fts" });`
    });
    expectSuccess(payload);
    expect(payload.name).toBe("test_articles_fts");
    expect(payload.module).toBe("fts5");
  });

  test("virtualTableInfo missing", async () => {
    const payload = await callToolAndParse(client, "sqlite_execute_code", {
      code: `return await sqlite.admin.virtualTableInfo({ tableName: "does_not_exist" });`
    });
    expectHandlerError(payload);
    expect(payload.error).toContain("not found");
  });

  test("virtualTableInfo view", async () => {
    const payload = await callToolAndParse(client, "sqlite_execute_code", {
      code: `return await sqlite.admin.virtualTableInfo({ tableName: "test_vw_recent_orders" });`
    });
    expectHandlerError(payload);
    expect(payload.error).toContain("is a view, not a virtual table");
  });

  test("virtualTableInfo normal table", async () => {
    const payload = await callToolAndParse(client, "sqlite_execute_code", {
      code: `return await sqlite.admin.virtualTableInfo({ tableName: "test_products" });`
    });
    expectHandlerError(payload);
    expect(payload.error).toContain("is a regular table");
  });

  test("dropVirtualTable works", async () => {
    const payload = await callToolAndParse(client, "sqlite_execute_code", {
      code: `return await sqlite.admin.dropVirtualTable({ tableName: "test_articles_fts" });`
    });
    expectSuccess(payload);
    expect(payload.message).toContain("Dropped virtual table");
  });

  test("dropVirtualTable ifExists", async () => {
    const payload = await callToolAndParse(client, "sqlite_execute_code", {
      code: `return await sqlite.admin.dropVirtualTable({ tableName: "test_articles_fts", ifExists: true });`
    });
    expectSuccess(payload);
    expect(payload.message).toContain("did not exist");
  });
});
