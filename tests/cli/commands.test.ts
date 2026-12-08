import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import crypto from "node:crypto";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { ExitCode } from "../../src/cli/constants.js";

describe("CLI Commands (--json mode)", { timeout: 30000 }, () => {
  const tempDir = path.join(os.tmpdir(), `db-mcp-cli-commands-tests-${crypto.randomUUID()}`);
  const cliPath = path.join(process.cwd(), "dist", "cli.js");
  
  beforeAll(() => {
    if (!fs.existsSync(cliPath)) {
      throw new Error("dist/cli.js not found. Please run 'pnpm run build' before testing.");
    }
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir);
    }
  });

  afterAll(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  function runCli(args: string[], env: Record<string, string> = {}, expectedExitCode = 0): any {
    const cleanEnv = { ...process.env, ...env };
    // Strip DB_MCP_ variables to ensure clean test environment for config logic
    for (const key of Object.keys(cleanEnv)) {
      if (key.startsWith("DB_MCP_") || key.startsWith("SQLITE_")) {
        delete cleanEnv[key];
      }
    }
    
    try {
      const output = execFileSync("node", [cliPath, ...args], {
        encoding: "utf-8",
        env: cleanEnv,
        cwd: tempDir, // Run in tempDir so db-mcp.config.json gets created there
      });
      return JSON.parse(output);
    } catch (err: any) {
      if (err.status !== expectedExitCode) {
        throw err;
      }
      return JSON.parse(err.stdout);
    }
  }

  describe("auth generate-token", () => {
    it("should generate a 32-byte hex token in JSON format", () => {
      const result = runCli(["auth", "generate-token", "--json"]);
      expect(result).toHaveProperty("token");
      expect(typeof result.token).toBe("string");
      expect(result.token.length).toBe(64); // 32 bytes = 64 hex chars
      
      // Ensure it's a valid hex string
      const hexRegex = /^[0-9a-f]{64}$/i;
      expect(hexRegex.test(result.token)).toBe(true);
    });
  });

  describe("auth status", () => {
    it("should report mode 'none' when oauth.enabled is false", () => {
      const cfgPath = path.join(tempDir, "oauth-disabled.json");
      fs.writeFileSync(
        cfgPath,
        JSON.stringify({
          name: "test-server",
          version: "1.0.0",
          transport: "http",
          databases: [{ type: "sqlite", connectionString: ":memory:" }],
          oauth: {
            enabled: false,
            issuer: "https://auth.example.com",
          },
        }),
      );
      try {
        const result = runCli(["auth", "status", "--config", cfgPath, "--json"]);
        expect(result).toEqual({ mode: "none" });
      } finally {
        if (fs.existsSync(cfgPath)) fs.rmSync(cfgPath);
      }
    });
  });

  describe("doctor", () => {
    it("should output valid JSON report even when missing configs", () => {
      // Running doctor in an empty directory without a config file
      const result = runCli(["doctor", "--json"], {}, ExitCode.VALIDATION);
      expect(result).toHaveProperty("valid");
      expect(result.valid).toBe(false);
      expect(result).toHaveProperty("errors");
      expect(Array.isArray(result.errors)).toBe(true);
      expect(result).toHaveProperty("warnings");
      expect(Array.isArray(result.warnings)).toBe(true);
      
      // Should complain about no config file or no databases
      expect(result.warnings.some((w: string) => w.includes("No configuration file found"))).toBe(true);
      expect(result.errors.some((e: string) => e.includes("No databases configured"))).toBe(true);
    });
  });

  describe("init", () => {
    const configPath = path.join(tempDir, "db-mcp.config.json");

    afterAll(() => {
      if (fs.existsSync(configPath)) {
        fs.rmSync(configPath);
      }
    });

    it("should initialize a new configuration file", () => {
      // Ensure file doesn't exist
      if (fs.existsSync(configPath)) {
        fs.rmSync(configPath);
      }

      const result = runCli(["init", "--yes", "--json"]);
      expect(result).toHaveProperty("success", true);
      expect(result).toHaveProperty("path", configPath);
      expect(result).toHaveProperty("config");
      
      // Defaults should be populated
      expect(result.config.transport).toBe("stdio");
      expect(result.config.databases[0].type).toBe("sqlite");
      expect(result.config.databases[0].connectionString).toBe(":memory:");

      // Ensure it actually created the file
      expect(fs.existsSync(configPath)).toBe(true);
      const content = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      expect(content.transport).toBe("stdio");
    });

    it("should fail gracefully when file already exists without --force", () => {
      // File exists from previous test
      expect(fs.existsSync(configPath)).toBe(true);

      const result = runCli(["init", "--yes", "--json"], {}, ExitCode.VALIDATION);
      expect(result).toHaveProperty("valid", false);
      expect(result).toHaveProperty("errors");
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors[0]).toContain("already exists");
      expect(result.errors[0]).toContain("--force");
    });

    it("should overwrite file when --force is provided", () => {
      expect(fs.existsSync(configPath)).toBe(true);

      const result = runCli(["init", "--yes", "--force", "--json"]);
      expect(result).toHaveProperty("success", true);
      expect(result).toHaveProperty("path", configPath);
      expect(result).toHaveProperty("config");
    });
  });

  describe("global --log-level validation", () => {
    it("fails closed on invalid or blank --log-level even when combined with --json or --quiet", () => {
      for (const combo of [
        ["auth", "generate-token", "--json", "--log-level", "invalid"],
        ["auth", "generate-token", "--quiet", "--log-level", ""],
      ]) {
        let caught: { status?: number; stderr?: string; stdout?: string } | undefined;
        try {
          execFileSync("node", [cliPath, ...combo], {
            encoding: "utf-8",
            cwd: tempDir,
          });
        } catch (err: unknown) {
          caught = err as { status?: number; stderr?: string; stdout?: string };
        }
        expect(caught).toBeDefined();
        expect(caught?.status).not.toBe(0);
        const combinedOutput = `${caught?.stderr ?? ""}${caught?.stdout ?? ""}`;
        expect(combinedOutput).toContain("AUTONOMOUS HEALING: Invalid --log-level");
      }
    });
  });

  describe("stdio EOF shutdown", () => {
    it("exits cleanly on stdin EOF when prometheus metrics server is active", async () => {
      const freePort = await new Promise<number>((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, "127.0.0.1", () => {
          const addr = srv.address();
          srv.close((err) => {
            if (err || !addr || typeof addr === "string") {
              reject(err ?? new Error("Failed to resolve ephemeral port"));
            } else {
              resolve(addr.port);
            }
          });
        });
      });

      const cleanEnv: NodeJS.ProcessEnv = { ...process.env, LOG_LEVEL: "info" };
      delete cleanEnv["DB_ENCRYPTION_KEY"];
      for (const key of Object.keys(cleanEnv)) {
        if (key.startsWith("DB_MCP_") || key.startsWith("SQLITE_")) {
          delete cleanEnv[key];
        }
      }

      let stdinClosed = false;
      const exitCode = await new Promise<number | null>((resolve, reject) => {
        const child = spawn(
          "node",
          [
            cliPath,
            "--transport",
            "stdio",
            "--sqlite",
            ":memory:",
            "--metrics-export",
            "prometheus",
            "--port",
            String(freePort),
          ],
          {
            env: cleanEnv,
            cwd: tempDir,
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
          },
        );

        let stderrBuf = "";
        let eofTimer: ReturnType<typeof setTimeout> | undefined;
        const clearTimers = (): void => {
          clearTimeout(startupTimer);
          if (eofTimer !== undefined) {
            clearTimeout(eofTimer);
          }
        };

        const startupTimer = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error(`stdio process failed to start within 45s:\n${stderrBuf}`));
        }, 45_000);

        child.stderr?.on("data", (chunk: Buffer) => {
          stderrBuf += chunk.toString("utf8");
          if (!stdinClosed && stderrBuf.includes("started (stdio transport)")) {
            stdinClosed = true;
            clearTimeout(startupTimer);
            eofTimer = setTimeout(() => {
              child.kill("SIGKILL");
              reject(new Error(`stdio process hung after stdin EOF:\n${stderrBuf}`));
            }, 10_000);
            child.stdin?.end();
          }
        });
        child.stdout?.resume();
        child.on("error", (err) => {
          clearTimers();
          reject(err);
        });
        child.on("exit", (code) => {
          clearTimers();
          resolve(code);
        });
      });

      expect(stdinClosed).toBe(true);
      expect(exitCode).toBe(ExitCode.SUCCESS);
    }, 60_000);
  });
});
