import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEncryptedCopy } from "../../test-server/scripts/lib/reset-database-helpers.mjs";

const repoRoot = process.cwd();
const resetScriptPath = join(repoRoot, "test-server", "scripts", "reset-database.mjs");
const scaffoldScriptPath = join(repoRoot, "test-server", "scripts", "scaffold-manifest.mjs");
const tsxCliPath = join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");
const sqlSeedPath = join(repoRoot, "test-server", "test-database.sql");

describe("test-server scripts hardening", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    process.exitCode = undefined;
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTempDir(): string {
    const dir = join(tmpdir(), `db-mcp-script-test-${randomUUID()}`);
    mkdirSync(dir, { recursive: true });
    tempDirs.push(dir);
    return dir;
  }

  it("writes unknown-flag errors to stderr (L1) and preserves active sidecars out of Step 1a backups (M1, M2)", () => {
    const errRun = spawnSync("node", [resetScriptPath, "--unknown-flag"], {
      cwd: repoRoot,
      encoding: "utf8",
      windowsHide: true,
    });
    expect(errRun.status).toBe(1);
    expect(errRun.stderr).toContain("Unknown or unexpected argument: --unknown-flag");
    expect(errRun.stdout).not.toContain("Unknown or unexpected argument");

    const dir = makeTempDir();
    const dbPath = join(dir, "custom.db");
    writeFileSync(`${dbPath}-wal`, "stale-wal");
    writeFileSync(join(dir, "custom-encrypted.db-wal"), "stale-enc-wal");

    const okRun = spawnSync("node", [resetScriptPath, "--db-path", dbPath, "-v"], {
      cwd: repoRoot,
      encoding: "utf8",
      windowsHide: true,
      env: {
        ...process.env,
        DB_ENCRYPTION_KEY: "",
        DB_ENCRYPTION_KEY_HEX: "",
        ADAMIC_SECRETS_ENV: "",
        MCP_CONFIG_PATH: join(dir, "missing-mcp-config.json"),
      },
    });
    expect(okRun.status).toBe(0);
    expect(okRun.stdout).not.toContain("Deleted backup: custom.db-wal");
    expect(okRun.stdout).not.toContain("Deleted backup: custom-encrypted.db-wal");
    expect(okRun.stdout).toContain("PRAGMA integrity_check passed (ok)");
    expect(okRun.stdout).toContain("PRAGMA foreign_key_check passed (0 violations)");
  }, 30000);

  it("removes partial encrypted DB files when createEncryptedCopy fails (M2)", async () => {
    const dir = makeTempDir();
    const dbPath = join(dir, "partial.db");
    const encryptedPath = join(dir, "partial-encrypted.db");
    const errors: string[] = [];
    const log = {
      writeStep: () => {},
      writeSuccess: () => {},
      writeInfo: () => {},
      writeWarn: () => {},
      writeErr: (msg: string) => {
        errors.push(msg);
      },
      c: { yellow: "", reset: "" },
    };

    const prevHex = process.env["DB_ENCRYPTION_KEY_HEX"];
    const prevKey = process.env["DB_ENCRYPTION_KEY"];
    try {
      delete process.env["DB_ENCRYPTION_KEY"];
      process.env["DB_ENCRYPTION_KEY_HEX"] = "abc"; // odd-length hex triggers throw after CipherDatabase open
      await createEncryptedCopy(dbPath, sqlSeedPath, false, log);
    } finally {
      if (prevHex === undefined) delete process.env["DB_ENCRYPTION_KEY_HEX"];
      else process.env["DB_ENCRYPTION_KEY_HEX"] = prevHex;
      if (prevKey === undefined) delete process.env["DB_ENCRYPTION_KEY"];
      else process.env["DB_ENCRYPTION_KEY"] = prevKey;
    }

    expect(errors.some((m) => m.includes("Failed to encrypt copy"))).toBe(true);
    expect(existsSync(encryptedPath)).toBe(false);
    expect(existsSync(`${encryptedPath}-wal`)).toBe(false);
    expect(existsSync(`${encryptedPath}-shm`)).toBe(false);
  });

  it("scaffold-manifest.mjs rejects unknown CLI flags with exitCode 1 (L3)", () => {
    const res = spawnSync(
      process.execPath,
      [tsxCliPath, scaffoldScriptPath, "--bad-flag"],
      {
        cwd: repoRoot,
        encoding: "utf8",
        windowsHide: true,
      },
    );
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("Unknown or unexpected argument: --bad-flag");
  }, 30000);
});
