/**
 * E2E In-Process Server Configuration Builder
 *
 * Parses CLI-style flags into a createServer() config object for Playwright specs.
 */

import os from "node:os";

export function buildServerConfig(
  port: number,
  args: string[],
): { config: Record<string, unknown>; rateLimitMax: string } {
  const dbConfig: Record<string, unknown> = {
    type: "sqlite",
    connectionString: ":memory:",
    options: { backend: "better-sqlite3" },
  };
  const config: Record<string, unknown> = {
    name: "db-mcp",
    version: "5.0.1",
    transport: "http",
    port,
    host: "127.0.0.1",
    databases: [dbConfig],
    toolFilter: "starter",
    allowedIoRoots: [process.cwd(), os.tmpdir()],
    statelessHttp: false,
    enableHSTS: false,
    noAuthEnforcement: true,
  };

  let rateLimitMax = "10000";
  let hasExplicitAuth = false;
  let oauthConfig: Record<string, unknown> | undefined;
  let auditConfig: Record<string, unknown> | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const next = args[i + 1];
    switch (arg) {
      case "--stateless":
        config["statelessHttp"] = true;
        break;
      case "--enable-hsts":
        config["enableHSTS"] = true;
        break;
      case "--no-auth-enforcement":
        config["noAuthEnforcement"] = true;
        hasExplicitAuth = true;
        break;
      case "--oauth-enabled":
      case "-o":
        oauthConfig ??= {
          enabled: true,
          authorizationServerUrl: "",
          audience: "db-mcp",
        };
        hasExplicitAuth = true;
        break;
      case "--oauth-issuer":
        oauthConfig ??= {
          enabled: true,
          authorizationServerUrl: "",
          audience: "db-mcp",
        };
        oauthConfig["issuer"] = next;
        oauthConfig["authorizationServerUrl"] = next;
        hasExplicitAuth = true;
        i++;
        break;
      case "--oauth-audience":
        oauthConfig ??= {
          enabled: true,
          authorizationServerUrl: "",
          audience: "db-mcp",
        };
        oauthConfig["audience"] = next;
        hasExplicitAuth = true;
        i++;
        break;
      case "--oauth-jwks-uri":
        oauthConfig ??= {
          enabled: true,
          authorizationServerUrl: "",
          audience: "db-mcp",
        };
        oauthConfig["jwksUri"] = next;
        hasExplicitAuth = true;
        i++;
        break;
      case "--oauth-clock-tolerance":
        oauthConfig ??= {
          enabled: true,
          authorizationServerUrl: "",
          audience: "db-mcp",
        };
        oauthConfig["clockTolerance"] = Number(next);
        i++;
        break;
      case "--audit-log":
        auditConfig ??= {
          enabled: true,
          redact: true,
          auditReads: false,
          maxSizeBytes: 10 * 1024 * 1024,
        };
        auditConfig["logPath"] = next;
        i++;
        break;
      case "--audit-redact":
        auditConfig ??= {
          enabled: true,
          redact: true,
          auditReads: false,
          maxSizeBytes: 10 * 1024 * 1024,
        };
        auditConfig["redact"] = true;
        break;
      case "--audit-no-redact":
        auditConfig ??= {
          enabled: true,
          redact: false,
          auditReads: false,
          maxSizeBytes: 10 * 1024 * 1024,
        };
        auditConfig["redact"] = false;
        break;
      case "--audit-reads":
        auditConfig ??= {
          enabled: true,
          redact: true,
          auditReads: true,
          maxSizeBytes: 10 * 1024 * 1024,
        };
        auditConfig["auditReads"] = true;
        break;
      case "--audit-backup":
        auditConfig ??= {
          enabled: true,
          redact: true,
          auditReads: false,
          maxSizeBytes: 10 * 1024 * 1024,
        };
        auditConfig["backup"] = {
          enabled: true,
          includeData: false,
          maxAgeDays: 30,
          maxCount: 100,
          maxDataSizeBytes: 1024 * 1024,
        };
        break;
      case "--tool-filter":
        config["toolFilter"] = next;
        i++;
        break;
      case "--sqlite-native":
        dbConfig["connectionString"] = next ?? ":memory:";
        i++;
        break;
      case "--rate-limit-max":
        if (next !== undefined) rateLimitMax = next;
        i++;
        break;
      default:
        break;
    }
  }

  if (oauthConfig !== undefined) {
    config["oauth"] = oauthConfig;
    config["noAuthEnforcement"] = false;
  } else if (!hasExplicitAuth) {
    config["noAuthEnforcement"] = true;
  }

  if (auditConfig !== undefined) {
    config["audit"] = auditConfig;
  }

  return { config, rateLimitMax };
}
