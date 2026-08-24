import { parseArgs as nodeParseArgs } from "node:util";
import { VERSION } from "../version.js";
import { parseAllowedIoRoots } from "../utils/security-utils.js";
import type { McpServerConfig, DatabaseConfig } from "../types/index.js";
import {
  DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES,
  DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES,
  DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS,
  DEFAULT_AUDIT_BACKUP_MAX_COUNT,
} from "../audit/types.js";

const CLI_OPTIONS = {
  transport: { type: "string", short: "t" },
  port: { type: "string", short: "p" },
  "server-host": { type: "string" },
  stateless: { type: "boolean" },
  "enable-hsts": { type: "boolean" },
  "no-auth-enforcement": { type: "boolean" },
  "oauth-enabled": { type: "boolean", short: "o" },
  "oauth-issuer": { type: "string" },
  "oauth-audience": { type: "string" },
  "oauth-jwks-uri": { type: "string" },
  "oauth-clock-tolerance": { type: "string" },
  sqlite: { type: "string", multiple: true },
  "sqlite-native": { type: "string", multiple: true },
  csv: { type: "boolean", multiple: true },
  spatialite: { type: "boolean", multiple: true },
  "encryption-key": { type: "string", multiple: true },
  "audit-log": { type: "string" },
  "audit-no-redact": { type: "boolean" },
  "audit-reads": { type: "boolean" },
  "audit-backup": { type: "boolean" },
  "audit-backup-data": { type: "boolean" },
  "metrics-export": { type: "string" },
  "allowed-io-roots": { type: "string" },
  config: { type: "string", short: "c" },
  "dump-config": { type: "boolean" },
  name: { type: "string" },
  version: { type: "string" },
  "tool-filter": { type: "string" },
  help: { type: "boolean", short: "h" },
  json: { type: "boolean" },
  "log-level": { type: "string" },
  debug: { type: "boolean" },
  verbose: { type: "boolean" },
  "audit-redact": { type: "boolean" },
  "rate-limit-max": { type: "string" },
} as const;

/**
 * Parse command line arguments
 */
export function parseArgs(): {
  cliConfig: Partial<McpServerConfig>;
  dumpConfig: boolean;
  configPath?: string;
  debug?: boolean;
  verbose?: boolean;
  logLevel?: string;
} {
  let parsed;
  try {
    parsed = nodeParseArgs({
      options: CLI_OPTIONS,
      strict: true,
      tokens: true,
    });
  } catch (error) {
    console.error(`Error parsing arguments: ${(error as Error).message}`);
    console.error("Run 'db-mcp --help' for usage information.");
    process.exit(4);
  }

  const { values, tokens } = parsed;

  if (values.help) {
    if (values.json) {
      process.stdout.write(JSON.stringify({ options: CLI_OPTIONS }, null, 2) + "\n");
    } else {
      printHelp();
    }
    process.exit(0);
  }

  const config: Partial<McpServerConfig> = {};
  const databases: DatabaseConfig[] = [];

  // Reconstruct databases array in order using tokens
  for (const token of tokens) {
    if (token.kind !== "option") continue;

    if (token.name === "sqlite") {
      databases.push({
        type: "sqlite",
        connectionString: token.value,
      });
    } else if (token.name === "sqlite-native") {
      databases.push({
        type: "sqlite",
        connectionString: token.value,
        options: {
          backend: "better-sqlite3",
        },
      });
    } else if (token.name === "csv") {
      const lastDb = databases[databases.length - 1];
      if (lastDb?.options && "backend" in lastDb.options) {
        lastDb.options["csv"] = true;
      }
    } else if (token.name === "spatialite") {
      const lastDb = databases[databases.length - 1];
      if (lastDb?.options && "backend" in lastDb.options) {
        lastDb.options["spatialite"] = true;
      }
    } else if (token.name === "encryption-key") {
      const lastDb = databases[databases.length - 1];
      if (lastDb?.options && "backend" in lastDb.options) {
        lastDb.options["encryptionKey"] = token.value;
      } else {
        console.error(
          "Error: --encryption-key must be specified after --sqlite-native"
        );
        process.exit(1);
      }
    }
  }

  if (values.transport === "stdio" || values.transport === "http" || values.transport === "sse") {
    config.transport = values.transport;
  }
  if (values.port) config.port = parseInt(values.port, 10);
  if (values["server-host"]) config.host = values["server-host"];
  if (values.stateless) config.statelessHttp = true;
  if (values["enable-hsts"]) config.enableHSTS = true;
  if (values["no-auth-enforcement"]) config.noAuthEnforcement = true;

  if (values["oauth-enabled"] || values["oauth-issuer"] || values["oauth-audience"] || values["oauth-jwks-uri"] || values["oauth-clock-tolerance"]) {
    config.oauth = { enabled: true };
    if (values["oauth-issuer"]) {
      config.oauth.authorizationServerUrl = values["oauth-issuer"];
      config.oauth.issuer = values["oauth-issuer"];
    }
    if (values["oauth-audience"]) config.oauth.audience = values["oauth-audience"];
    if (values["oauth-jwks-uri"]) config.oauth.jwksUri = values["oauth-jwks-uri"];
    if (values["oauth-clock-tolerance"]) config.oauth.clockTolerance = parseInt(values["oauth-clock-tolerance"], 10);
  }

  if (values.name) config.name = values.name;
  if (values.version) config.version = values.version;
  if (values["tool-filter"]) config.toolFilter = values["tool-filter"];

  if (databases.length > 0) config.databases = databases;

  if (values["metrics-export"] === "prometheus") {
    config.metricsExport = "prometheus";
  }

  if (values["allowed-io-roots"]) {
    config.allowedIoRoots = parseAllowedIoRoots(values["allowed-io-roots"]);
  }

  if (values["audit-log"]) {
    const auditBackup = values["audit-backup"] === true;
    config.audit = {
      enabled: true,
      logPath: values["audit-log"],
      redact: values["audit-no-redact"] !== true,
      auditReads: values["audit-reads"] === true,
      maxSizeBytes: DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES,
      ...(auditBackup && {
        backup: {
          enabled: true,
          includeData: values["audit-backup-data"] === true,
          maxAgeDays: DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS,
          maxCount: DEFAULT_AUDIT_BACKUP_MAX_COUNT,
          maxDataSizeBytes: DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES,
        },
      }),
    };
  }

  return {
    cliConfig: config,
    dumpConfig: values["dump-config"] === true,
    ...(values.config !== undefined ? { configPath: values.config } : {}),
    ...(values.debug !== undefined ? { debug: values.debug } : {}),
    ...(values.verbose !== undefined ? { verbose: values.verbose } : {}),
    ...(values["log-level"] !== undefined ? { logLevel: values["log-level"] } : {}),
  };
}

/**
 * Print help message
 */
export function printHelp(): void {
  // Use stderr for all output - stdout is reserved for MCP protocol
  console.error(`
db-mcp - SQLite MCP Server

Usage: db-mcp [options]

Transport Options:
  --transport, -t <type>    Transport type: stdio (default), http, sse
  --port, -p <port>         HTTP port (default: 3000)
  --server-host <host>      Host/IP to bind to (default: 127.0.0.1)
                            Use 127.0.0.1 for local, 0.0.0.0 to allow external connections
  --stateless               Use stateless HTTP mode (no session management, no SSE)
                            Ideal for serverless deployments (Lambda, Workers)
  --enable-hsts             Enable HSTS header (use when behind HTTPS)

Authentication Options:
  --no-auth-enforcement     Explicitly bypass auth enforcement for HTTP
  --oauth-enabled, -o       Enable OAuth 2.1 authentication
  --oauth-issuer <url>      Authorization server URL (issuer)
  --oauth-audience <aud>    Expected token audience
  --oauth-jwks-uri <url>    JWKS URI (auto-discovered from issuer if not set)
  --oauth-clock-tolerance <seconds>  Clock tolerance in seconds (default: 30)

Database Options:
  --sqlite <path>           Add SQLite database (WASM/sql.js)
  --sqlite-native <path>    Add SQLite database (native/better-sqlite3)

Extension Options (Native only):
  --csv                     Load CSV extension for CSV virtual tables
  --spatialite              Load SpatiaLite extension for GIS capabilities
  --encryption-key <key>    Set SQLCipher encryption key for the database

Audit Options:
  --audit-log <path>        Enable audit logging (JSONL file path, or "stderr")
  --audit-no-redact          Include tool arguments in audit entries (default: redacted)
  --audit-reads             Also log read-scoped tool invocations
  --audit-backup            Enable pre-mutation DDL snapshots
  --audit-backup-data       Include sample data rows in snapshots

Security Options:
  --allowed-io-roots <paths> Allowlisted filesystem roots for IO operations (comma-separated or JSON array)

Server Options:
  --config, -c <path>       Load configuration from YAML/JSON file
  --dump-config             Print the resolved configuration and exit
  --name <name>             Server name (default: db-mcp)
  --version <version>       Server version (default: ${VERSION})
  --metrics-export <type>   Export metrics at HTTP /metrics (e.g., prometheus)
  --tool-filter <filter>    Tool filter string. Supports:
                              Shortcuts: starter, analytics, search, spatial, minimal, full
                              Groups: core, json, text, stats, vector, geo, ...
                              Mixed: core,json,-text (whitelist with exclusions)
                              Legacy: -vector,-geo (exclusion from all)
  --json                    Output command options schema as structured JSON (when used with --help)
  --debug                   Enable verbose debug logging
  --verbose                 Enable verbose logging

Environment Variables:
  MCP_HOST                  Host/IP to bind to (default: 127.0.0.1)
  MCP_AUTH_TOKEN             Simple bearer token
  OAUTH_ENABLED              Enable OAuth 2.1 (same as --oauth-enabled)
  OAUTH_ISSUER               Authorization server URL
  OAUTH_AUDIENCE             Expected token audience
  OAUTH_JWKS_URI             JWKS URI
  OAUTH_CLOCK_TOLERANCE      Clock tolerance in seconds
  MCP_ENABLE_HSTS            Enable HSTS header (same as --enable-hsts)
  DB_MCP_TOOL_FILTER        Tool filter string
  SQLITE_DATABASE           SQLite database path
  DB_ENCRYPTION_KEY         SQLCipher encryption key (Native only)
  CSV_EXTENSION_PATH        Custom path to CSV extension binary
  SPATIALITE_PATH           Custom path to SpatiaLite extension binary
  METRICS_EXPORT            Export metrics (e.g., prometheus)
  AUDIT_LOG                 Audit log file path (or "stderr")
  AUDIT_REDACT              Redact arguments (default: true, set false to include args)
  AUDIT_READS               Log reads (true/false)
  AUDIT_BACKUP              Enable backups (true/false)
  AUDIT_BACKUP_DATA         Include data (true/false)

Examples:
  db-mcp --sqlite-native ./data.db
  db-mcp --sqlite-native ./data.db --tool-filter "starter"
  MCP_AUTH_TOKEN=my-secret db-mcp --transport http --port 3000 --sqlite ./data.db
  db-mcp --transport http --oauth-enabled --oauth-issuer http://keycloak:8080/realms/mcp --oauth-audience db-mcp --sqlite ./data.db
  db-mcp --help --json      Output command options schema as JSON for agents

For more information, visit: https://github.com/neverinfamous/db-mcp
`);
}
