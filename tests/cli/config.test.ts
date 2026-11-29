import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { McpServerConfigSchema } from "../../src/cli/schema.js";
import { StartOptionsSchema, getSafeConfig, resolveServerConfig } from "../../src/cli/core/start.js";
import { bootstrapServer } from "../../src/server/bootstrap.js";
import { setConfigValue } from "../../src/cli/core/config.js";
import { loadConfigFile } from "../../src/cli/config-loader.js";

describe("CLI Configuration & Dumping", () => {
  const tempDir = path.join(os.tmpdir(), `db-mcp-cli-tests-${crypto.randomUUID()}`);
  const yamlConfigPath = path.join(tempDir, "test-config.yaml");
  const jsonConfigPath = path.join(tempDir, "test-config.json");
  const cliPath = path.join(process.cwd(), "dist", "cli.js");

  beforeAll(() => {
    // Ensure dist/cli.js exists
    if (!fs.existsSync(cliPath)) {
      throw new Error(
        "dist/cli.js not found. Please run 'npm run build' before testing.",
      );
    }

    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir);
    }

    // Write a sample YAML config
    fs.writeFileSync(
      yamlConfigPath,
      `
name: "yaml-server-name"
port: 4567
authToken: "super-secret-yaml-token"
metricsExport: "prometheus"
databases:
  - type: "sqlite"
    connectionString: "yaml-db.sqlite"
`.trim(),
    );

    // Write a sample JSON config
    fs.writeFileSync(
      jsonConfigPath,
      JSON.stringify({
        name: "json-server-name",
        port: 8910,
        authToken: "super-secret-json-token",
        metricsExport: "prometheus",
      }),
    );
  });

  afterAll(() => {
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  function runDumpConfig(
    args: string[] = [],
    env: Record<string, string> = {},
  ): Record<string, any> {
    const output = execFileSync("node", [cliPath, "config", "dump", ...args], {
      encoding: "utf-8",
      env: { ...process.env, ...env },
    });
    return JSON.parse(output);
  }

  it("should load configuration from a YAML file", () => {
    const config = runDumpConfig(["--config", yamlConfigPath]);
    expect(config.name).toBe("yaml-server-name");
    expect(config.port).toBe(4567);
    expect(config.metricsExport).toBe("prometheus");
    expect(config.databases).toBeDefined();
    expect(config.databases[0].connectionString).toBe(path.resolve(tempDir, "yaml-db.sqlite"));
  }, 30000);

  it("should load configuration from a JSON file", () => {
    const config = runDumpConfig(["--config", jsonConfigPath]);
    expect(config.name).toBe("json-server-name");
    expect(config.port).toBe(8910);
    expect(config.metricsExport).toBe("prometheus");
  }, 30000);

  it("should enforce precedence: Env Vars > File Config", () => {
    // HOST 127.0.0.1 from Env should override HOST from YAML
    const config = runDumpConfig(["--config", yamlConfigPath], {
      HOST: "127.0.0.1",
    });
    expect(config.host).toBe("127.0.0.1");
    expect(config.name).toBe("yaml-server-name"); // Fallback to YAML
  }, 30000);

  it("should safely redact sensitive auth tokens when dumping config", () => {
    const config = runDumpConfig(["--config", yamlConfigPath]);
    expect(config.authToken).toBe("***REDACTED***");
    expect(config.authToken).not.toBe("super-secret-yaml-token");
  }, 30000);

  it("should safely redact sensitive oauth JWKS URIs when dumping config", () => {
    // Test with Env vars since config dump doesn't accept --oauth-enabled flags
    const config = runDumpConfig([], {
      OAUTH_ENABLED: "true",
      OAUTH_JWKS_URI: "secret-jwks-uri",
    });
    expect(config.oauth).toBeDefined();
    expect(config.oauth.jwksUri).toBe("***REDACTED***");
    expect(config.oauth.jwksUri).not.toBe("secret-jwks-uri");
  }, 30000);

  it("enforces numeric bounds in McpServerConfigSchema and non-blank encryptionKey in StartOptionsSchema", () => {
    const baseConfig = {
      name: "test",
      version: "1.0.0",
      transport: "http" as const,
      databases: [{ type: "sqlite" as const, connectionString: ":memory:" }],
    };

    expect(McpServerConfigSchema.safeParse({ ...baseConfig, port: 0 }).success).toBe(false);
    expect(McpServerConfigSchema.safeParse({ ...baseConfig, port: -1 }).success).toBe(false);
    expect(McpServerConfigSchema.safeParse({ ...baseConfig, port: 99999 }).success).toBe(false);
    expect(McpServerConfigSchema.safeParse({ ...baseConfig, port: 3.14 }).success).toBe(false);
    expect(McpServerConfigSchema.safeParse({ ...baseConfig, port: 3000 }).success).toBe(true);

    expect(
      McpServerConfigSchema.safeParse({
        ...baseConfig,
        oauth: { enabled: true, clockTolerance: -1 },
      }).success,
    ).toBe(false);
    expect(
      McpServerConfigSchema.safeParse({
        ...baseConfig,
        audit: {
          enabled: true,
          logPath: "audit.log",
          redact: true,
          auditReads: false,
          maxSizeBytes: 100,
        },
      }).success,
    ).toBe(false);

    expect(StartOptionsSchema.safeParse({ encryptionKey: "" }).success).toBe(false);
    expect(StartOptionsSchema.safeParse({ encryptionKey: "   " }).success).toBe(false);
    expect(StartOptionsSchema.safeParse({ encryptionKey: "valid-key" }).success).toBe(true);
    expect(StartOptionsSchema.safeParse({ toolFilter: "" }).success).toBe(false);
    expect(StartOptionsSchema.safeParse({ toolFilter: "   " }).success).toBe(false);
    expect(StartOptionsSchema.safeParse({ toolFilter: "starter" }).success).toBe(true);
    expect(StartOptionsSchema.safeParse({ allowedIoRoots: "" }).success).toBe(false);
    expect(StartOptionsSchema.safeParse({ allowedIoRoots: "   " }).success).toBe(false);
    expect(StartOptionsSchema.safeParse({ allowedIoRoots: "./data" }).success).toBe(true);
    expect(StartOptionsSchema.safeParse({ oauthClockTolerance: 0 }).success).toBe(true);
    expect(StartOptionsSchema.safeParse({ oauthClockTolerance: "0" }).success).toBe(true);
    expect(StartOptionsSchema.safeParse({ oauthClockTolerance: -1 }).success).toBe(false);
    expect(StartOptionsSchema.safeParse({ oauthClockTolerance: 86401 }).success).toBe(false);

    expect(McpServerConfigSchema.safeParse({ ...baseConfig, allowedIoRoots: [""] }).success).toBe(false);
    expect(McpServerConfigSchema.safeParse({ ...baseConfig, allowedIoRoots: ["."] }).success).toBe(false);
    expect(McpServerConfigSchema.safeParse({ ...baseConfig, allowedIoRoots: ["relative/dir"] }).success).toBe(false);
    expect(McpServerConfigSchema.safeParse({ ...baseConfig, allowedIoRoots: [] }).success).toBe(true);
    expect(McpServerConfigSchema.safeParse({ ...baseConfig, allowedIoRoots: ["/app/data"] }).success).toBe(true);
    const untrimmedRoot = McpServerConfigSchema.safeParse({
      ...baseConfig,
      allowedIoRoots: [" /app/data "],
    });
    expect(untrimmedRoot.success).toBe(true);
    if (untrimmedRoot.success) {
      expect(untrimmedRoot.data.allowedIoRoots).toEqual(["/app/data"]);
    }
    expect(McpServerConfigSchema.safeParse({ ...baseConfig, host: "  " }).success).toBe(false);
    expect(McpServerConfigSchema.safeParse({ ...baseConfig, authToken: "" }).success).toBe(false);
    expect(
      McpServerConfigSchema.safeParse({
        ...baseConfig,
        audit: {
          enabled: true,
          logPath: "  ",
          redact: true,
          auditReads: false,
          maxSizeBytes: 2048,
        },
      }).success,
    ).toBe(false);
  });

  it("rejects blank config paths on direct setConfigValue calls", async () => {
    await expect(
      setConfigValue("port", "3001", { config: "   " }),
    ).rejects.toThrow("Config path cannot be blank");
  });

  it("rejects unknown or typo configuration keys in setConfigValue (L7)", async () => {
    const strictConfigPath = path.join(tempDir, "strict-config.json");
    fs.writeFileSync(strictConfigPath, JSON.stringify({ port: 3000 }), "utf-8");

    await expect(
      setConfigValue("porrt", "3001", { config: strictConfigPath }),
    ).rejects.toThrow();
    await expect(
      setConfigValue("oauth.typoKey", "true", { config: strictConfigPath }),
    ).rejects.toThrow();

    const persisted = JSON.parse(fs.readFileSync(strictConfigPath, "utf-8")) as Record<string, unknown>;
    expect(persisted).toEqual({ port: 3000 });
  });

  it("redacts sensitive keys inside databases[*].options in getSafeConfig (L6)", () => {
    const safe = getSafeConfig({
      name: "test",
      version: "1.0.0",
      transport: "stdio",
      databases: [
        {
          type: "sqlite",
          connectionString: ":memory:",
          options: {
            encryptionKey: "enc-secret",
            password: "db-password",
            apiKey: "api-secret",
            nested: { clientSecret: "nested-secret", label: "ok" },
            readOnly: true,
          },
        },
      ],
    });
    const opts = safe.databases?.[0]?.options as Record<string, unknown>;
    expect(opts["encryptionKey"]).toBe("***REDACTED***");
    expect(opts["password"]).toBe("***REDACTED***");
    expect(opts["apiKey"]).toBe("***REDACTED***");
    expect((opts["nested"] as Record<string, unknown>)["clientSecret"]).toBe("***REDACTED***");
    expect((opts["nested"] as Record<string, unknown>)["label"]).toBe("ok");
    expect(opts["readOnly"]).toBe(true);
  });

  it("redacts snake_case secrets and URL-embedded credentials in getSafeConfig", () => {
    const safe = getSafeConfig({
      name: "test",
      version: "1.0.0",
      transport: "http",
      oauth: {
        enabled: true,
        authorizationServerUrl: "https://client:oauth-secret@auth.example.com",
        tokenEndpoint: "https://client:tok-secret@auth.example.com/token",
        issuer: "https://client:iss-secret@auth.example.com",
      },
      databases: [
        {
          type: "sqlite",
          connectionString: "https://user:db-secret@host.example.com/db.sqlite",
          options: {
            encryption_key: "snake-enc-secret",
            auth_key: "snake-auth-secret",
            private_key: "snake-priv-secret",
            credential: "cred-secret",
          },
        },
      ],
    });
    expect(safe.oauth?.authorizationServerUrl).not.toContain("oauth-secret");
    expect(safe.oauth?.tokenEndpoint).not.toContain("tok-secret");
    expect(safe.oauth?.issuer).not.toContain("iss-secret");
    expect(safe.databases?.[0]?.connectionString).not.toContain("db-secret");
    const opts = safe.databases?.[0]?.options as Record<string, unknown>;
    expect(opts["encryption_key"]).toBe("***REDACTED***");
    expect(opts["auth_key"]).toBe("***REDACTED***");
    expect(opts["private_key"]).toBe("***REDACTED***");
    expect(opts["credential"]).toBe("***REDACTED***");
  });

  it("rejects dotted setConfigValue paths that traverse non-object arrays", async () => {
    const arrConfigPath = path.join(tempDir, "arr-config.json");
    fs.writeFileSync(
      arrConfigPath,
      JSON.stringify({ databases: [{ type: "sqlite", connectionString: ":memory:" }] }),
      "utf-8",
    );

    await expect(
      setConfigValue("databases.0.connectionString", "other.db", { config: arrConfigPath }),
    ).rejects.toThrow("is not an object");
  });

  it("validates config/db-mcp.keycloak.example.json with McpServerConfigSchema", () => {
    const examplePath = path.resolve(process.cwd(), "config", "db-mcp.keycloak.example.json");
    const parsed = JSON.parse(fs.readFileSync(examplePath, "utf-8")) as Record<string, unknown>;
    expect(McpServerConfigSchema.safeParse(parsed).success).toBe(true);
  });

  it("refuses setConfigValue against package.json (explicit and auto-discovered) and non-JSON/YAML files", async () => {
    const pkgDir = path.join(tempDir, "pkg-proj");
    fs.mkdirSync(pkgDir, { recursive: true });
    const pkgJsonPath = path.join(pkgDir, "package.json");
    const originalPkg = JSON.stringify({ name: "sample-pkg", version: "1.0.0", "db-mcp": { port: 3000 } }, null, 2);
    fs.writeFileSync(pkgJsonPath, originalPkg, "utf-8");

    await expect(
      setConfigValue("port", "3001", { config: pkgJsonPath }),
    ).rejects.toThrow("Cannot modify configuration file");
    expect(fs.readFileSync(pkgJsonPath, "utf-8")).toBe(originalPkg);

    const jsConfigPath = path.join(pkgDir, "db-mcp.config.js");
    const originalJs = "export default { port: 3000 };";
    fs.writeFileSync(jsConfigPath, originalJs, "utf-8");
    await expect(
      setConfigValue("port", "3001", { config: jsConfigPath }),
    ).rejects.toThrow("Cannot modify configuration file");
    expect(fs.readFileSync(jsConfigPath, "utf-8")).toBe(originalJs);

    const origCwd = process.cwd();
    try {
      process.chdir(pkgDir);
      await expect(setConfigValue("port", "3001", {})).rejects.toThrow(
        "Cannot modify configuration file",
      );
      expect(fs.readFileSync(pkgJsonPath, "utf-8")).toBe(originalPkg);
    } finally {
      process.chdir(origCwd);
    }

    const brandNewPath = path.join(pkgDir, "brand-new.config.json");
    const created = await setConfigValue("port", "3123", { config: brandNewPath });
    expect(JSON.parse(fs.readFileSync(created.filepath, "utf-8"))).toEqual({ port: 3123 });
  });

  it("refuses loadConfigFile on .js/.ts files (explicit and auto-discovered)", () => {
    const jsDir = path.join(tempDir, "unsafe-js-loader");
    fs.mkdirSync(jsDir, { recursive: true });
    const jsPath = path.join(jsDir, "db-mcp.config.js");
    fs.writeFileSync(jsPath, "throw new Error('RCE_EXECUTED');", "utf-8");

    expect(() => loadConfigFile(jsPath)).toThrow("Only .json, .yaml, and .yml");

    const origCwd = process.cwd();
    try {
      process.chdir(jsDir);
      expect(loadConfigFile()).toBeNull();
    } finally {
      process.chdir(origCwd);
    }
  });

  it("fails closed when --encryption-key or DB_ENCRYPTION_KEY is used without better-sqlite3", async () => {
    expect(() =>
      resolveServerConfig({ sqlite: [":memory:"], encryptionKey: "top-secret-key" }, {}, {}),
    ).toThrow("SQLCipher encryption is only supported with the native better-sqlite3 backend");

    expect(() =>
      resolveServerConfig({ encryptionKey: "top-secret-key" }, {}, {}),
    ).toThrow("SQLCipher encryption requires a native better-sqlite3 database");

    const prevKey = process.env["DB_ENCRYPTION_KEY"];
    process.env["DB_ENCRYPTION_KEY"] = "env-secret-key";
    try {
      await expect(
        bootstrapServer({
          name: "test",
          version: "1.0.0",
          transport: "stdio",
          databases: [{ type: "sqlite", connectionString: ":memory:" }],
        }),
      ).rejects.toThrow(
        "SQLCipher encryption is only supported with the native better-sqlite3 backend",
      );
    } finally {
      if (prevKey === undefined) delete process.env["DB_ENCRYPTION_KEY"];
      else process.env["DB_ENCRYPTION_KEY"] = prevKey;
    }
  });

  it("fails closed on multiple databases and non-object config files", async () => {
    const twoDbs = [
      { type: "sqlite" as const, connectionString: ":memory:" },
      { type: "sqlite" as const, connectionString: ":memory:" },
    ];
    expect(() =>
      McpServerConfigSchema.parse({
        name: "test",
        version: "1.0.0",
        transport: "stdio",
        databases: twoDbs,
      }),
    ).toThrow(/At most one database/i);

    await expect(
      bootstrapServer({
        name: "test",
        version: "1.0.0",
        transport: "stdio",
        databases: twoDbs,
      }),
    ).rejects.toThrow(/Multiple databases/i);

    const arrayPath = path.join(tempDir, "array-config.json");
    fs.writeFileSync(arrayPath, JSON.stringify([{ type: "sqlite" }]));
    expect(() => loadConfigFile(arrayPath)).toThrow(/JSON\/YAML object/i);
  });

  it("overrides file encryptionKey with CLI --encryption-key, normalizes stderr auditLog, and loads partial audit.backup (A-M1..A-M3)", () => {
    const resolvedEnc = resolveServerConfig(
      { encryptionKey: "cli-key" },
      {},
      {
        databases: [
          {
            type: "sqlite",
            connectionString: ":memory:",
            options: { backend: "better-sqlite3", encryptionKey: "file-key" },
          },
        ],
      },
    );
    expect(resolvedEnc.databases?.[0]?.options?.["encryptionKey"]).toBe("cli-key");

    const resolvedStderr = resolveServerConfig(
      { sqlite: [":memory:"], auditLog: "  STDERR  " },
      {},
      {},
    );
    expect(resolvedStderr.audit?.logPath).toBe("stderr");

    const partialAuditPath = path.join(tempDir, "partial-audit.json");
    fs.writeFileSync(
      partialAuditPath,
      JSON.stringify({
        audit: {
          logPath: path.join(tempDir, "audit.log"),
          backup: { enabled: true },
        },
      }),
    );
    const loaded = loadConfigFile(partialAuditPath);
    expect(loaded?.audit?.backup?.enabled).toBe(true);
    expect(loaded?.audit?.backup?.maxCount).toBeUndefined();
  });
});
