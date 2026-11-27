import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { loadEnvConfig } from "../env.js";

describe("CLI Env Config Loader", () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = process.env;
    process.env = {};
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("should parse basic host configuration", () => {
    process.env["MCP_HOST"] = "0.0.0.0";
    const config = loadEnvConfig();
    expect(config.host).toBe("0.0.0.0");
  });

  it("should parse fallback host configuration", () => {
    process.env["HOST"] = "192.168.1.1";
    const config = loadEnvConfig();
    expect(config.host).toBe("192.168.1.1");
  });

  it("should load auth token", () => {
    process.env["MCP_AUTH_TOKEN"] = "super-secret-token";
    const config = loadEnvConfig();
    expect(config.authToken).toBe("super-secret-token");
  });

  it("should disable auth enforcement if NO_AUTH_ENFORCEMENT=true", () => {
    process.env["NO_AUTH_ENFORCEMENT"] = "true";
    const config = loadEnvConfig();
    expect(config.noAuthEnforcement).toBe(true);
  });

  it("should parse OAuth configuration", () => {
    process.env["OAUTH_ENABLED"] = "true";
    process.env["OAUTH_ISSUER"] = "https://auth.example.com";
    process.env["OAUTH_AUDIENCE"] = "api";
    process.env["OAUTH_JWKS_URI"] = "https://auth.example.com/.well-known/jwks.json";
    process.env["OAUTH_CLOCK_TOLERANCE"] = "60";
    
    const config = loadEnvConfig();
    
    expect(config.oauth).toBeDefined();
    expect(config.oauth?.enabled).toBe(true);
    expect(config.oauth?.issuer).toBe("https://auth.example.com");
    expect(config.oauth?.audience).toBe("api");
    expect(config.oauth?.jwksUri).toBe("https://auth.example.com/.well-known/jwks.json");
    expect(config.oauth?.clockTolerance).toBe(60);
  });

  it("should accept OAUTH_CLOCK_TOLERANCE=0 and reject out-of-range or non-canonical values", () => {
    process.env["OAUTH_CLOCK_TOLERANCE"] = "0";
    expect(loadEnvConfig().oauth?.clockTolerance).toBe(0);

    for (const invalid of ["-1", "86401", "00", "abc"]) {
      process.env["OAUTH_CLOCK_TOLERANCE"] = invalid;
      expect(loadEnvConfig().oauth?.clockTolerance).toBeUndefined();
    }
  });

  it("should load single database from env", () => {
    process.env["SQLITE_DATABASE"] = "/tmp/test.db";
    const config = loadEnvConfig();
    
    expect(config.databases).toBeDefined();
    expect(config.databases?.length).toBe(1);
    expect(config.databases?.[0].connectionString).toBe("/tmp/test.db");
  });

  it("should trigger oauth config when only OAUTH_ISSUER is provided without clobbering enabled", () => {
    process.env["OAUTH_ISSUER"] = "https://auth.example.com";
    const config = loadEnvConfig();

    expect(config.oauth).toBeDefined();
    expect(config.oauth?.issuer).toBe("https://auth.example.com");
    expect(config.oauth?.enabled).toBeUndefined();

    process.env["OAUTH_ENABLED"] = "false";
    expect(loadEnvConfig().oauth?.enabled).toBe(false);
  });

  it("should trigger audit config when only AUDIT_REDACT is provided", () => {
    process.env["AUDIT_REDACT"] = "false";
    const config = loadEnvConfig();
    
    expect(config.audit).toBeDefined();
    expect(config.audit?.redact).toBe(false);
    expect(config.audit?.logPath).toBeUndefined();
  });

  it("should ignore whitespace-only host, token, filter, database, and IO root env vars", () => {
    process.env["MCP_HOST"] = "   ";
    process.env["MCP_AUTH_TOKEN"] = "\t  ";
    process.env["DB_MCP_TOOL_FILTER"] = "  ";
    process.env["SQLITE_DATABASE"] = "   ";
    process.env["ALLOWED_IO_ROOTS"] = "  ";
    const config = loadEnvConfig();
    expect(config.host).toBeUndefined();
    expect(config.authToken).toBeUndefined();
    expect(config.toolFilter).toBeUndefined();
    expect(config.databases).toBeUndefined();
    expect(config.allowedIoRoots).toBeUndefined();
  });

  it("should ignore whitespace-only OAuth and audit log env vars", () => {
    process.env["OAUTH_ISSUER"] = "   ";
    process.env["OAUTH_AUDIENCE"] = "\t";
    process.env["OAUTH_JWKS_URI"] = "  ";
    process.env["OAUTH_CLOCK_TOLERANCE"] = "  ";
    process.env["AUDIT_LOG"] = "   ";
    const config = loadEnvConfig();
    expect(config.oauth).toBeUndefined();
    expect(config.audit).toBeUndefined();
  });

  it("should preserve fileConfig.audit defaults when AUDIT_LOG is set alone and allow AUDIT_BACKUP=false overrides", () => {
    process.env["AUDIT_LOG"] = "/env/audit.db";
    process.env["AUDIT_BACKUP"] = "false";
    process.env["AUDIT_BACKUP_DATA"] = "false";
    const config = loadEnvConfig();
    expect(config.audit?.enabled).toBe(true);
    expect(config.audit?.logPath).toBe("/env/audit.db");
    expect(config.audit?.redact).toBeUndefined();
    expect(config.audit?.auditReads).toBeUndefined();
    expect(config.audit?.maxSizeBytes).toBeUndefined();
    expect(config.audit?.backup?.enabled).toBe(false);
    expect(config.audit?.backup?.includeData).toBe(false);
  });

  it("should ignore blank/non-boolean AUDIT_REDACT/AUDIT_READS and fall back on blank primary env vars", () => {
    process.env["AUDIT_REDACT"] = "";
    process.env["AUDIT_READS"] = "   ";
    process.env["MCP_HOST"] = "";
    process.env["HOST"] = "127.0.0.1";
    process.env["DB_MCP_TOOL_FILTER"] = "  ";
    process.env["TOOL_FILTER"] = "starter";
    process.env["SQLITE_DATABASE"] = "";
    process.env["SQLITE_PATH"] = "/tmp/fallback.db";

    const config = loadEnvConfig();
    expect(config.audit).toBeUndefined();
    expect(config.host).toBe("127.0.0.1");
    expect(config.toolFilter).toBe("starter");
    expect(config.databases?.[0]?.connectionString).toBe("/tmp/fallback.db");
  });
});
