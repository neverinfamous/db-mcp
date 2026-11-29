import { describe, it, expect } from "vitest";
import { resolveServerConfig } from "../start.js";

describe("CLI Start Command Logic", () => {
  describe("resolveServerConfig", () => {
    it("should merge default config with empty options", () => {
      const config = resolveServerConfig({}, {}, {});
      expect(config.databases).toEqual([]);
      // Default config should exist
      expect(config).toBeDefined();
    });

    it("should prioritize CLI options over env and file configs", () => {
      const rawOptions = { port: "8080", serverName: "my-server", serverVersion: "2.0.0" };
      const fileConfig = { port: 4000, name: "file-server", version: "1.0.0" };
      const envConfig = { port: 5000, name: "env-server", version: "1.5.0" };
      
      const config = resolveServerConfig(rawOptions, fileConfig, envConfig);
      expect(config.port).toBe(8080);
      expect(config.name).toBe("my-server");
      expect(config.version).toBe("2.0.0");
    });

    it("should map a single sqlite argument and fail closed on multiple databases", () => {
      const config = resolveServerConfig({ sqlite: ["/data/db1.sqlite"] }, {}, {});
      expect(config.databases).toBeDefined();
      expect(config.databases?.length).toBe(1);
      expect(config.databases?.[0]?.connectionString).toBe("/data/db1.sqlite");

      expect(() =>
        resolveServerConfig(
          { sqlite: ["/data/db1.sqlite", "/data/db2.sqlite"] },
          {},
          {},
        ),
      ).toThrow(/At most one database/i);

      const overridden = resolveServerConfig(
        { sqlite: ["/cli/db.sqlite"] },
        { databases: [{ type: "sqlite", connectionString: "/file/db.sqlite" }] },
        { databases: [{ type: "sqlite", connectionString: "/env/db.sqlite" }] },
      );
      expect(overridden.databases).toHaveLength(1);
      expect(overridden.databases?.[0]?.connectionString).toBe("/cli/db.sqlite");
    });

    it("should map sqliteNative arguments with extensions", () => {
      const rawOptions = { 
        sqliteNative: ["/data/db1.sqlite"],
        csv: true,
        spatialite: true,
        encryptionKey: "secret"
      };
      
      const config = resolveServerConfig(rawOptions, {}, {});
      expect(config.databases).toBeDefined();
      expect(config.databases?.length).toBe(1);
      
      const db = config.databases?.[0];
      expect(db?.type).toBe("sqlite");
      expect(db?.connectionString).toBe("/data/db1.sqlite");
      expect(db?.options?.backend).toBe("better-sqlite3");
      expect(db?.options?.csv).toBe(true);
      expect(db?.options?.spatialite).toBe(true);
      expect(db?.options?.encryptionKey).toBe("secret");
    });

    it("should throw a Zod error on invalid config", () => {
      const rawOptions = { port: "not_a_number" };
      // Depending on how Zod is configured, it may fail to parse options or config
      expect(() => resolveServerConfig(rawOptions, {}, {})).toThrow();
    });

    it("should reject unsupported sse transport", () => {
      expect(() => resolveServerConfig({ transport: "sse" }, {}, {})).toThrow();
    });

    it("should deep merge oauth configuration", () => {
      const fileConfig = { oauth: { enabled: true, audience: "my-api", jwksUri: "http://jwks" } };
      const envConfig = { oauth: { issuer: "https://auth" } };
      const rawOptions = { oauthClockTolerance: "120" };

      const config = resolveServerConfig(rawOptions, fileConfig, envConfig);
      
      expect(config.oauth).toBeDefined();
      expect(config.oauth?.enabled).toBe(true);
      expect(config.oauth?.audience).toBe("my-api");
      expect(config.oauth?.jwksUri).toBe("http://jwks");
      expect(config.oauth?.issuer).toBe("https://auth");
      expect(config.oauth?.clockTolerance).toBe(120);
    });

    it("should preserve fileConfig oauth.enabled=true when OAUTH env sets audience without OAUTH_ENABLED", async () => {
      const { loadEnvConfig } = await import("../../env.js");
      const prevAudience = process.env["OAUTH_AUDIENCE"];
      const prevEnabled = process.env["OAUTH_ENABLED"];
      try {
        process.env["OAUTH_AUDIENCE"] = "env-api";
        delete process.env["OAUTH_ENABLED"];

        const fileConfig = { oauth: { enabled: true, issuer: "https://auth.example.com" } };
        const config = resolveServerConfig({}, fileConfig, loadEnvConfig());
        expect(config.oauth?.enabled).toBe(true);
        expect(config.oauth?.audience).toBe("env-api");

        process.env["OAUTH_ENABLED"] = "false";
        const disabledConfig = resolveServerConfig({}, fileConfig, loadEnvConfig());
        expect(disabledConfig.oauth?.enabled).toBe(false);
      } finally {
        if (prevAudience === undefined) delete process.env["OAUTH_AUDIENCE"];
        else process.env["OAUTH_AUDIENCE"] = prevAudience;
        if (prevEnabled === undefined) delete process.env["OAUTH_ENABLED"];
        else process.env["OAUTH_ENABLED"] = prevEnabled;
      }
    });

    it("should deep merge audit configuration", () => {
      const fileConfig = { audit: { enabled: true, logPath: "./audit.json", auditReads: true, maxSizeBytes: 1024, backup: { enabled: true, maxAgeDays: 10, maxCount: 5, maxDataSizeBytes: 100, includeData: false } } };
      const envConfig = { audit: { redact: false, backup: { includeData: true } } };
      const rawOptions = { auditBackupData: true }; // CLI overrides backup includeData

      const config = resolveServerConfig(rawOptions, fileConfig, envConfig);
      
      expect(config.audit).toBeDefined();
      expect(config.audit?.enabled).toBe(true);
      expect(config.audit?.logPath).toBe("./audit.json");
      expect(config.audit?.auditReads).toBe(true);
      expect(config.audit?.redact).toBe(false);
      expect(config.audit?.backup?.maxAgeDays).toBe(10);
      expect(config.audit?.backup?.includeData).toBe(true);
    });

    it("should merge CLI sub-flags properly if base config is valid", () => {
      // Must include all required fields for AuditConfig to pass final validation
      const fileConfig = { audit: { enabled: true, logPath: "./file.jsonl", redact: true, auditReads: false, maxSizeBytes: 1024 } };
      const rawOptions = { auditNoRedact: true };

      const config = resolveServerConfig(rawOptions, fileConfig, {});
      
      expect(config.audit).toBeDefined();
      expect(config.audit?.logPath).toBe("./file.jsonl");
      expect(config.audit?.redact).toBe(false); // Overridden by CLI
    });

    it("should trigger audit config creation from CLI sub-flags without auditLog, but fail final validation if logPath is missing globally", () => {
      const fileConfig = { audit: { redact: true } as any }; // Bad file config
      const rawOptions = { auditNoRedact: true };

      expect(() => resolveServerConfig(rawOptions, fileConfig, {})).toThrow();
    });
    it("should preserve fileConfig.audit.redact/auditReads/maxSizeBytes when AUDIT_LOG env is set", () => {
      const fileConfig = {
        audit: {
          enabled: true,
          logPath: "/file/audit.db",
          redact: false,
          auditReads: true,
          maxSizeBytes: 20971520,
          backup: { enabled: true, includeData: true },
        },
      };
      const envConfig = {
        audit: {
          enabled: true,
          logPath: "/env/audit.db",
          backup: { enabled: false, includeData: false },
        },
      };
      const config = resolveServerConfig({}, fileConfig, envConfig);
      expect(config.audit?.logPath).toBe("/env/audit.db");
      expect(config.audit?.redact).toBe(false);
      expect(config.audit?.auditReads).toBe(true);
      expect(config.audit?.maxSizeBytes).toBe(20971520);
      expect(config.audit?.backup?.enabled).toBe(false);
      expect(config.audit?.backup?.includeData).toBe(false);
    });

    it("should thread --csv and --spatialite into config/env native databases and reject WASM (M2)", () => {
      const merged = resolveServerConfig(
        { csv: true, spatialite: true },
        {
          databases: [
            {
              type: "sqlite",
              connectionString: "/data/native.db",
              options: { backend: "better-sqlite3" },
            },
          ],
        },
        {},
      );
      expect(merged.databases[0]?.options?.["csv"]).toBe(true);
      expect(merged.databases[0]?.options?.["spatialite"]).toBe(true);

      expect(() =>
        resolveServerConfig(
          { csv: true },
          { databases: [{ type: "sqlite", connectionString: "/data/wasm.db" }] },
          {},
        ),
      ).toThrow(/native better-sqlite3 backend/i);
    });

    it("should reject --audit-backup when --audit-log is stderr (M4)", () => {
      expect(() =>
        resolveServerConfig({ auditLog: "stderr", auditBackup: true }, {}, {}),
      ).toThrow(/--audit-backup requires a file-backed --audit-log/i);
    });

    it("should reject blank CLI path flags and non-canonical integer flags (A-M1..M3)", () => {
      for (const badOpts of [
        { auditLog: "   " },
        { config: "" },
        { toolFilter: "  " },
        { allowedIoRoots: "\t" },
        { sqlite: ["   "] },
        { port: "080" },
        { port: "80.5" },
        { port: "99999" },
        { oauthClockTolerance: "-1" },
      ]) {
        expect(() => resolveServerConfig(badOpts, {}, {})).toThrow();
      }
    });
  });
});
