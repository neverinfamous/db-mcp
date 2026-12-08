import { describe, it, expect, beforeAll } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import fs from "node:fs";
import { ExitCode } from "../src/cli/constants.js";

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve(__dirname, "../dist/cli.js");

describe("CLI E2E Integration", { timeout: 60_000 }, () => {
  beforeAll(() => {
    if (!fs.existsSync(CLI_PATH)) {
      throw new Error(`CLI binary not found at ${CLI_PATH}. Did you run 'pnpm run build:js'?`);
    }
  });

  it("should output valid JSON for 'auth generate --json' without stderr pollution", async () => {
    const { stdout, stderr } = await execFileAsync("node", [CLI_PATH, "auth", "generate", "--json"]);
    expect(stderr).toBe(""); // No stderr pollution
    
    const result = JSON.parse(stdout);
    expect(result.token).toBeDefined();
    expect(typeof result.token).toBe("string");
    expect(result.token.length).toBeGreaterThan(32);
  });

  it("should fail gracefully with ExitCode.VALIDATION on invalid configuration", async () => {
    try {
      // Intentionally passing an invalid port to trigger Zod validation error
      await execFileAsync("node", [CLI_PATH, "start", "--port", "invalid-port", "--json"]);
      expect.fail("Command should have failed");
    } catch (err: any) {
      expect(err.code).toBe(ExitCode.VALIDATION);
      expect(err.stderr).toBe(""); // Errors should go to stdout in --json mode
      
      const result = JSON.parse(err.stdout);
      expect(result.valid).toBe(false);
      expect(Array.isArray(result.errors)).toBe(true);
      expect(result.errors[0]).toContain("Invalid configuration");
    }
  });

  it("should require interaction or --yes for init command in non-interactive environment", async () => {
    try {
      await execFileAsync("node", [CLI_PATH, "init"], {
        env: { ...process.env, CI: "true" }, // Force non-interactive environment
      });
      expect.fail("Command should have failed");
    } catch (err: any) {
      expect(err.code).toBe(ExitCode.VALIDATION);
      // In non-json mode, error should be printed to stderr
      expect(err.stderr).toContain("Interactive prompts are unavailable");
      expect(err.stderr).toContain("--yes");
    }
  });

  it("should output valid JSON for 'config dump --json' without stderr pollution", async () => {
    const { stdout, stderr } = await execFileAsync("node", [CLI_PATH, "config", "dump", "--json"]);
    expect(stderr).toBe(""); // No stderr pollution
    
    const result = JSON.parse(stdout);
    // Transport should exist because resolveServerConfig provides defaults
    expect(result.transport).toBeDefined();
  });
  
  it("should output help in JSON format when 'start --help --json' is called", async () => {
    const { stdout, stderr } = await execFileAsync("node", [CLI_PATH, "start", "--help", "--json"]);
    expect(stderr).toBe(""); // No stderr pollution
    
    const result = JSON.parse(stdout);
    expect(result.success).toBe(true);
    expect(result.help).toContain("Start the db-mcp server");
  });
});
