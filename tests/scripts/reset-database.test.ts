import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertNotSymlink,
  createEncryptedCopy,
  parseSecretsEnvKey,
  unquoteSingleLayer,
} from "../../test-server/scripts/lib/reset-database-helpers.mjs";
import { validateToolGroupsIntegrity } from "../../test-server/scripts/lib/generator-core.ts";
import {
  isAssociatedArtifact,
  parseCliArgs,
} from "../../test-server/scripts/reset-database.mjs";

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

  it("rejects symlinks via assertNotSymlink (M1) and :memory: CLI db paths (L2)", () => {
    const dir = makeTempDir();
    const targetDir = join(dir, "real-dir");
    const linkDir = join(dir, "link-dir");
    mkdirSync(targetDir, { recursive: true });
    symlinkSync(targetDir, linkDir, process.platform === "win32" ? "junction" : "dir");
    expect(() => assertNotSymlink(linkDir, "test directory")).toThrow("Refusing to follow symlink");
    expect(() => assertNotSymlink(targetDir, "test directory")).not.toThrow();

    expect(() => parseCliArgs(["--db-path", ":memory:"])).toThrow("Unsupported :memory:");
    expect(() => parseCliArgs(["--db-path=:MEMORY:"])).toThrow("Unsupported :memory:");
    expect(parseCliArgs(["--db-path=custom.db", "--skip-verify", "-v"])).toEqual({
      dbPath: "custom.db",
      skipVerify: true,
      verbose: true,
    });
  });

  it("unquotes secrets once and honors trailing empty overrides (M3)", () => {
    expect(unquoteSingleLayer(`"'secret'"`)).toBe("'secret'");
    expect(unquoteSingleLayer(`"x'abcd'"`)).toBe("x'abcd'");
    expect(unquoteSingleLayer(`x'abcd'`)).toBe("x'abcd'");

    const dir = makeTempDir();
    const secretsFile = join(dir, "secrets.env");
    writeFileSync(
      secretsFile,
      '\uFEFFDB_ENCRYPTION_KEY="first-secret"\nDB_ENCRYPTION_KEY=\n',
      "utf8",
    );
    const warnings: string[] = [];
    const parsed = parseSecretsEnvKey(secretsFile, (w: string) => warnings.push(w));
    expect(parsed.key).toBeNull();
    expect(warnings).toEqual([]);
  });

  it("preserves active sidecars case-insensitively on win32 (L1) and checkpoints WAL with --skip-verify (L4)", () => {
    if (process.platform === "win32") {
      expect(isAssociatedArtifact("TEST.DB-WAL", "test.db", "test", "test-encrypted.db", true)).toBe(false);
      expect(isAssociatedArtifact("TEST.DB.BAK", "test.db", "test", "test-encrypted.db", true)).toBe(true);
    }

    const dir = makeTempDir();
    const dbPath = join(dir, "skip-verify.db");
    const run = spawnSync("node", [resetScriptPath, `--db-path=${dbPath}`, "--skip-verify"], {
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
    expect(run.status).toBe(0);
    expect(existsSync(dbPath)).toBe(true);
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
  }, 30000);

  it("preserves DB_ENCRYPTION_KEY when a trailing blank DB_ENCRYPTION_KEY_HEX= follows (M2) and validates TOOL_GROUPS integrity (M3)", () => {
    const dir = makeTempDir();
    const secretsFile = join(dir, "secrets-mixed.env");
    writeFileSync(
      secretsFile,
      'DB_ENCRYPTION_KEY="my-raw-secret"\nDB_ENCRYPTION_KEY_HEX=\n',
      "utf8",
    );
    const warnings: string[] = [];
    const parsed = parseSecretsEnvKey(secretsFile, (w: string) => warnings.push(w));
    expect(parsed).toEqual({ key: "my-raw-secret", isHexKey: false });
    expect(warnings).toEqual([]);

    expect(
      validateToolGroupsIntegrity({ core: ["read_query"], json: ["read_query"] }, ["core", "json"]),
    ).toEqual(["Duplicate tool 'read_query' in TOOL_GROUPS ('core' and 'json')"]);
    expect(
      validateToolGroupsIntegrity({ core: ["read_query"] }, ["core", "json"]),
    ).toEqual(["ALL_TOOL_GROUPS entry 'json' missing from TOOL_GROUPS"]);
  });
});
