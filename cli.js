#!/usr/bin/env node
import { DEFAULT_CONFIG, createServer } from './chunk-R22USWS5.js';
import { checkDatabaseAccessibility, parseAllowedIoRoots } from './chunk-BZF23RCJ.js';
import './chunk-5YRWFHGR.js';
import { logger, VERSION } from './chunk-H3BKD52P.js';
import './chunk-NBD3T4PY.js';
import './chunk-WOAI55WN.js';
import { Command } from 'commander';
import { z, ZodError } from 'zod';
import pc4 from 'picocolors';
import { parseArgs } from 'util';
import { cosmiconfigSync } from 'cosmiconfig';
import path from 'path';
import * as p from '@clack/prompts';
import crypto from 'crypto';
import fs from 'fs/promises';
import yaml from 'yaml';

// src/server/bootstrap.ts
async function bootstrapServer(config) {
  if (process.env["NODE_ENV"] === "production" && config.transport === "http" && !config.oauth?.enabled && !config.authToken && !config.noAuthEnforcement) {
    throw new Error(
      "FATAL SECURITY ERROR: HTTP transport in production requires authentication (--oauth-enabled or --auth-token). If you intend to run without authentication, you must explicitly pass --no-auth-enforcement."
    );
  }
  const server = createServer(config);
  const globalEncryptionKey = process.env["DB_ENCRYPTION_KEY"];
  for (const dbConfig of config.databases) {
    if (dbConfig.type === "sqlite") {
      const dbOpts = dbConfig.options ?? {};
      if (globalEncryptionKey && !dbOpts.encryptionKey && dbOpts.backend === "better-sqlite3") {
        dbOpts.encryptionKey = globalEncryptionKey;
      }
      dbConfig.options = dbOpts;
      if (dbOpts.encryptionKey && dbOpts.backend !== "better-sqlite3") {
        throw new Error(
          "FATAL: SQLCipher encryption is only supported with the native better-sqlite3 backend. Use --sqlite-native or specify backend: 'better-sqlite3' in config."
        );
      }
      if (dbOpts.backend === "better-sqlite3") {
        const { NativeSqliteAdapter } = await import('./sqlite-native-LJP2LQVH.js');
        await server.registerAdapter(new NativeSqliteAdapter(), dbConfig);
      } else {
        const { SqliteAdapter } = await import('./sqlite-N53MV3D2.js');
        await server.registerAdapter(new SqliteAdapter(), dbConfig);
      }
    }
  }
  if (config.databases.length === 0) {
    logger.warning("Warning: No databases configured. Use --sqlite or --sqlite-native, or set SQLITE_DATABASE");
  }
  return server;
}

// src/cli/constants.ts
var ExitCode = {
  SUCCESS: 0,
  ERROR: 1,
  AUTH_REQUIRED: 2,
  NOT_FOUND: 3,
  VALIDATION: 4
};
function getEnvironmentState(command, localOptions = {}) {
  const allOpts = command.optsWithGlobals();
  const isJson = localOptions.json ?? allOpts["json"] === true;
  const isQuiet = allOpts["quiet"] === true;
  const isCi = process.env["CI"] !== void 0 || process.env["NONINTERACTIVE"] !== void 0;
  const isTty = (process.stdout.isTTY ?? false) && (process.stdin.isTTY ?? false);
  const isInteractive = !isJson && !isQuiet && isTty && !isCi && localOptions.yes !== true;
  return {
    isJson,
    isQuiet,
    isCi,
    isTty,
    isInteractive,
    isNonInteractive: !isInteractive
  };
}
function outputJson(payload) {
  process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
}
function getGlobalCliFlags() {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        json: { type: "boolean" },
        debug: { type: "boolean" },
        verbose: { type: "boolean" }
      },
      strict: false
    });
    return {
      isJson: values.json === true,
      isDebug: values.debug === true,
      isVerbose: values.verbose === true
    };
  } catch {
    return {
      isJson: process.argv.includes("--json"),
      isDebug: process.argv.includes("--debug"),
      isVerbose: process.argv.includes("--verbose")
    };
  }
}
function handleCliError(err, isJson, exitCode) {
  let errors;
  let finalExitCode = exitCode ?? ExitCode.ERROR;
  if (err instanceof ZodError) {
    errors = err.issues.map((issue) => {
      const path4 = issue.path.length > 0 ? issue.path.join(".") : "root";
      return `Invalid configuration at '${path4}': ${issue.message}`;
    });
    if (exitCode === void 0) finalExitCode = ExitCode.VALIDATION;
  } else {
    errors = [err instanceof Error ? err.message : String(err)];
  }
  if (isJson) {
    outputJson({ valid: false, errors });
  } else {
    const rootError = err instanceof Error ? err : new Error(String(err));
    for (const msg of errors) {
      console.error(pc4.red(`\u2716 Error: ${msg}`));
    }
    const flags = getGlobalCliFlags();
    if (flags.isDebug || flags.isVerbose) {
      logger.error("Detailed error context:", { module: "CLI", error: rootError });
    }
  }
  process.exit(finalExitCode);
}

// src/audit/types.ts
var DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES = 10 * 1024 * 1024;
var DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES = 50 * 1024 * 1024;
var DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS = 30;
var DEFAULT_AUDIT_BACKUP_MAX_COUNT = 1e3;

// src/cli/env.ts
var EnvSchema = z.object({
  MCP_HOST: z.string().optional(),
  HOST: z.string().optional(),
  MCP_AUTH_TOKEN: z.string().optional(),
  NO_AUTH_ENFORCEMENT: z.string().optional(),
  OAUTH_ENABLED: z.string().optional(),
  OAUTH_ISSUER: z.string().optional(),
  OAUTH_AUDIENCE: z.string().optional(),
  OAUTH_JWKS_URI: z.string().optional(),
  OAUTH_CLOCK_TOLERANCE: z.string().optional(),
  DB_MCP_TOOL_FILTER: z.string().optional(),
  TOOL_FILTER: z.string().optional(),
  AUDIT_LOG: z.string().optional(),
  AUDIT_REDACT: z.string().optional(),
  AUDIT_READS: z.string().optional(),
  AUDIT_BACKUP: z.string().optional(),
  AUDIT_BACKUP_DATA: z.string().optional(),
  SQLITE_DATABASE: z.string().optional(),
  SQLITE_PATH: z.string().optional(),
  METRICS_EXPORT: z.string().optional(),
  ALLOWED_IO_ROOTS: z.string().optional()
}).loose();
function loadEnvConfig() {
  const parsedEnv = EnvSchema.safeParse(process.env);
  if (!parsedEnv.success) {
    logger.warning("Failed to parse environment variables", { error: parsedEnv.error });
    return {};
  }
  const env = parsedEnv.data;
  const config = {};
  const databases = [];
  const host = env.MCP_HOST ?? env.HOST;
  if (host) {
    config.host = host;
  }
  const authToken = env.MCP_AUTH_TOKEN;
  if (authToken) {
    if (authToken.length < 32) {
      logger.warning(
        "MCP_AUTH_TOKEN is too short (< 32 chars). Use a cryptographically random token."
      );
    }
    config.authToken = authToken;
  }
  if (env.NO_AUTH_ENFORCEMENT === "true") {
    logger.warning(
      "Auth enforcement explicitly disabled via NO_AUTH_ENFORCEMENT. Ensure this is not running in production."
    );
    config.noAuthEnforcement = true;
  }
  const oauthEnabled = env.OAUTH_ENABLED === "true";
  const issuer = env.OAUTH_ISSUER;
  const audience = env.OAUTH_AUDIENCE;
  const jwksUri = env.OAUTH_JWKS_URI;
  const clockTolerance = env.OAUTH_CLOCK_TOLERANCE;
  if (oauthEnabled || issuer || audience || jwksUri || clockTolerance) {
    const oauth = { enabled: oauthEnabled || false };
    if (issuer) {
      oauth.authorizationServerUrl = issuer;
      oauth.issuer = issuer;
    }
    if (audience) oauth.audience = audience;
    if (jwksUri) oauth.jwksUri = jwksUri;
    if (clockTolerance) {
      const parsedTolerance = parseInt(clockTolerance, 10);
      if (!Number.isNaN(parsedTolerance)) {
        oauth.clockTolerance = parsedTolerance;
      } else {
        logger.warning(`Invalid OAUTH_CLOCK_TOLERANCE value: '${clockTolerance}'. Expected an integer.`);
      }
    }
    config.oauth = oauth;
  }
  const toolFilter = env.DB_MCP_TOOL_FILTER ?? env.TOOL_FILTER;
  if (toolFilter) {
    config.toolFilter = toolFilter;
  }
  const auditLog = env.AUDIT_LOG;
  const auditRedact = env.AUDIT_REDACT;
  const auditReads = env.AUDIT_READS;
  const auditBackup = env.AUDIT_BACKUP;
  const auditBackupData = env.AUDIT_BACKUP_DATA;
  let auditConfig;
  if (auditLog || auditRedact || auditReads || auditBackup || auditBackupData) {
    auditConfig = {
      ...auditLog ? {
        enabled: true,
        logPath: auditLog,
        redact: true,
        auditReads: false,
        maxSizeBytes: DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES
      } : {},
      ...auditRedact !== void 0 ? { redact: auditRedact !== "false" } : {},
      ...auditReads !== void 0 ? { auditReads: auditReads === "true" } : {},
      ...auditBackup === "true" && {
        backup: {
          enabled: true,
          includeData: auditBackupData === "true",
          maxAgeDays: DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS,
          maxCount: DEFAULT_AUDIT_BACKUP_MAX_COUNT,
          maxDataSizeBytes: DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES
        }
      }
    };
    config.audit = auditConfig;
  }
  const sqliteUri = env.SQLITE_DATABASE ?? env.SQLITE_PATH;
  if (sqliteUri) {
    databases.push({ type: "sqlite", connectionString: sqliteUri });
  }
  const metricsExport = env.METRICS_EXPORT;
  if (metricsExport) {
    config.metricsExport = metricsExport;
  }
  const allowedIoRoots = env.ALLOWED_IO_ROOTS;
  if (allowedIoRoots) {
    config.allowedIoRoots = parseAllowedIoRoots(allowedIoRoots);
  }
  if (databases.length > 0) {
    config.databases = databases;
  }
  return config;
}
function loadConfigFile(configPath) {
  try {
    const explorer = cosmiconfigSync("db-mcp");
    const result = configPath ? explorer.load(configPath) : explorer.search();
    if (result && !result.isEmpty) {
      if (typeof result.config === "object" && result.config !== null && !Array.isArray(result.config)) {
        const config = result.config;
        if (config.databases && Array.isArray(config.databases)) {
          const configDir = path.dirname(result.filepath);
          config.databases = config.databases.map((db) => {
            if (db.connectionString && db.connectionString !== ":memory:" && !path.isAbsolute(db.connectionString)) {
              return {
                ...db,
                connectionString: path.resolve(configDir, db.connectionString)
              };
            }
            return db;
          });
        }
        return config;
      }
    }
    return null;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to load config file${configPath ? `: ${configPath}` : ""}. Details: ${msg}`, { cause: error });
  }
}
var DatabaseConfigSchema = z.object({
  type: z.literal("sqlite"),
  connectionString: z.string().optional(),
  options: z.record(z.string(), z.unknown()).optional()
});
var OAuthConfigSchema = z.object({
  enabled: z.boolean(),
  authorizationServerUrl: z.string().optional(),
  tokenEndpoint: z.string().optional(),
  jwksUri: z.string().optional(),
  audience: z.string().optional(),
  issuer: z.string().optional(),
  clockTolerance: z.number().optional(),
  jwksCacheTtl: z.number().optional(),
  publicPaths: z.array(z.string()).optional()
});
var BackupConfigSchema = z.object({
  enabled: z.boolean(),
  includeData: z.boolean(),
  maxAgeDays: z.number(),
  maxCount: z.number(),
  maxDataSizeBytes: z.number()
});
var AuditConfigSchema = z.object({
  enabled: z.boolean(),
  logPath: z.string(),
  redact: z.boolean(),
  auditReads: z.boolean(),
  maxSizeBytes: z.number(),
  backup: BackupConfigSchema.optional()
});
var McpServerConfigSchema = z.object({
  name: z.string(),
  version: z.string(),
  transport: z.enum(["stdio", "http", "sse"]),
  port: z.number().optional(),
  host: z.string().optional(),
  databases: z.array(DatabaseConfigSchema),
  oauth: OAuthConfigSchema.optional(),
  authToken: z.string().optional(),
  toolFilter: z.string().optional(),
  statelessHttp: z.boolean().optional(),
  enableHSTS: z.boolean().optional(),
  audit: AuditConfigSchema.optional(),
  noAuthEnforcement: z.boolean().optional(),
  metricsExport: z.literal("prometheus").optional(),
  allowedIoRoots: z.array(z.string()).optional()
});

// src/cli/core/start.ts
var StartOptionsSchema = z.object({
  transport: z.enum(["stdio", "http", "sse"]).optional(),
  port: z.coerce.number().int().positive().max(65535).optional(),
  serverHost: z.string().optional(),
  stateless: z.boolean().optional(),
  enableHsts: z.boolean().optional(),
  authEnforcement: z.boolean().optional(),
  oauthEnabled: z.boolean().optional(),
  oauthIssuer: z.string().optional(),
  oauthAudience: z.string().optional(),
  oauthJwksUri: z.string().optional(),
  oauthClockTolerance: z.coerce.number().int().positive().optional(),
  auditLog: z.string().optional(),
  auditRedact: z.boolean().optional(),
  auditNoRedact: z.boolean().optional(),
  auditReads: z.boolean().optional(),
  auditBackup: z.boolean().optional(),
  auditBackupData: z.boolean().optional(),
  config: z.string().optional(),
  serverName: z.string().optional(),
  serverVersion: z.string().optional(),
  metricsExport: z.literal("prometheus").optional(),
  toolFilter: z.string().optional(),
  allowedIoRoots: z.string().optional(),
  sqlite: z.array(z.string()).optional(),
  sqliteNative: z.array(z.string()).optional(),
  csv: z.boolean().optional(),
  spatialite: z.boolean().optional(),
  encryptionKey: z.string().optional(),
  dryRun: z.boolean().optional()
});
function resolveServerConfig(rawOptions, fileConfig, envConfig) {
  const options = StartOptionsSchema.parse(rawOptions);
  const config = {};
  const databases = [];
  if (options.sqlite) {
    for (const path4 of options.sqlite) {
      databases.push({ type: "sqlite", connectionString: path4 });
    }
  }
  if (options.sqliteNative) {
    for (const path4 of options.sqliteNative) {
      const dbOpts = { backend: "better-sqlite3" };
      if (options.csv) dbOpts["csv"] = true;
      if (options.spatialite) dbOpts["spatialite"] = true;
      if (options.encryptionKey) dbOpts["encryptionKey"] = options.encryptionKey;
      databases.push({
        type: "sqlite",
        connectionString: path4,
        options: dbOpts
      });
    }
  }
  if (options.transport !== void 0) {
    config.transport = options.transport;
  }
  if (options.port !== void 0) config.port = options.port;
  if (options.serverHost !== void 0) config.host = options.serverHost;
  if (options.stateless === true) config.statelessHttp = true;
  if (options.enableHsts === true) config.enableHSTS = true;
  if (options.authEnforcement === false) config.noAuthEnforcement = true;
  if (options.oauthEnabled === true || options.oauthIssuer !== void 0 || options.oauthAudience !== void 0 || options.oauthJwksUri !== void 0 || options.oauthClockTolerance !== void 0) {
    config.oauth = { enabled: true };
    if (options.oauthIssuer !== void 0) {
      config.oauth.authorizationServerUrl = options.oauthIssuer;
      config.oauth.issuer = options.oauthIssuer;
    }
    if (options.oauthAudience !== void 0) config.oauth.audience = options.oauthAudience;
    if (options.oauthJwksUri !== void 0) config.oauth.jwksUri = options.oauthJwksUri;
    if (options.oauthClockTolerance !== void 0) config.oauth.clockTolerance = options.oauthClockTolerance;
  }
  if (options.serverName !== void 0) config.name = options.serverName;
  if (options.serverVersion !== void 0) config.version = options.serverVersion;
  if (options.toolFilter !== void 0) config.toolFilter = options.toolFilter;
  if (databases.length > 0) config.databases = databases;
  if (options.metricsExport !== void 0) config.metricsExport = options.metricsExport;
  if (options.allowedIoRoots !== void 0) config.allowedIoRoots = parseAllowedIoRoots(options.allowedIoRoots);
  let auditConfig;
  if (options.auditLog !== void 0 || options.auditNoRedact !== void 0 || options.auditRedact !== void 0 || options.auditReads !== void 0 || options.auditBackup !== void 0 || options.auditBackupData !== void 0) {
    const auditBackup = Boolean(options.auditBackup);
    auditConfig = {
      ...options.auditLog !== void 0 ? {
        enabled: true,
        logPath: options.auditLog
      } : {},
      ...options.auditNoRedact !== void 0 ? { redact: !options.auditNoRedact } : {},
      ...options.auditRedact !== void 0 ? { redact: options.auditRedact } : {},
      ...options.auditReads !== void 0 ? { auditReads: options.auditReads } : {},
      ...auditBackup && {
        backup: {
          enabled: true,
          includeData: Boolean(options.auditBackupData),
          maxAgeDays: DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS,
          maxCount: DEFAULT_AUDIT_BACKUP_MAX_COUNT,
          maxDataSizeBytes: DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES
        }
      }
    };
  }
  const mergedOauth = fileConfig.oauth || envConfig.oauth || config.oauth ? {
    ...fileConfig.oauth ?? {},
    ...envConfig.oauth ?? {},
    ...config.oauth ?? {}
  } : void 0;
  const mergedAuditBackup = fileConfig.audit?.backup || envConfig.audit?.backup || auditConfig?.backup ? {
    ...fileConfig.audit?.backup ?? {},
    ...envConfig.audit?.backup ?? {},
    ...auditConfig?.backup ?? {}
  } : void 0;
  const mergedAudit = fileConfig.audit || envConfig.audit || auditConfig ? {
    redact: true,
    auditReads: false,
    maxSizeBytes: DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES,
    ...fileConfig.audit ?? {},
    ...envConfig.audit ?? {},
    ...auditConfig ?? {},
    ...mergedAuditBackup ? { backup: mergedAuditBackup } : {}
  } : void 0;
  const merged = {
    ...DEFAULT_CONFIG,
    ...fileConfig,
    ...envConfig,
    ...config,
    ...mergedOauth ? { oauth: mergedOauth } : {},
    ...mergedAudit ? { audit: mergedAudit } : {},
    databases: [
      ...fileConfig.databases ?? [],
      ...envConfig.databases ?? [],
      ...config.databases ?? []
    ]
  };
  return McpServerConfigSchema.parse(merged);
}
function getSafeConfig(config) {
  const safeConfig = structuredClone(config);
  if (typeof safeConfig.authToken === "string") {
    safeConfig.authToken = "***REDACTED***";
  }
  if (safeConfig.oauth && typeof safeConfig.oauth.jwksUri === "string") {
    safeConfig.oauth.jwksUri = "***REDACTED***";
  }
  if (Array.isArray(safeConfig.databases)) {
    for (const db of safeConfig.databases) {
      if (db.options && typeof db.options["encryptionKey"] === "string") {
        db.options["encryptionKey"] = "***REDACTED***";
      }
    }
  }
  return safeConfig;
}

// src/cli/commands/start.ts
function registerStartCommand(program) {
  program.command("start", { isDefault: true }).alias("../old-adamic/adamic_tests/start").description("Start the db-mcp server (default command)").option("-t, --transport <type>", "Transport type: stdio (default), http, sse").option("-p, --port <port>", "HTTP port (default: 3000)").option("--server-host <host>", "Host/IP to bind to (default: 127.0.0.1)").option("--stateless", "Use stateless HTTP mode").option("--enable-hsts", "Enable HSTS header").option("--no-auth-enforcement", "Explicitly bypass auth enforcement for HTTP").option("-o, --oauth-enabled", "Enable OAuth 2.1 authentication").option("--oauth-issuer <url>", "Authorization server URL (issuer)").option("--oauth-audience <aud>", "Expected token audience").option("--oauth-jwks-uri <url>", "JWKS URI").option("--oauth-clock-tolerance <seconds>", "Clock tolerance in seconds").option("--sqlite <path>", "Add SQLite database (WASM/sql.js)", (v, prev) => prev.concat([v]), []).option("--sqlite-native <path>", "Add SQLite database (native/better-sqlite3)", (v, prev) => prev.concat([v]), []).option("--csv", "Load CSV extension for CSV virtual tables").option("--spatialite", "Load SpatiaLite extension for GIS capabilities").option("--encryption-key <key>", "Set SQLCipher encryption key for the database").option("--audit-log <path>", 'Enable audit logging (JSONL file path, or "stderr")').option("--audit-redact", "Redact tool arguments in audit entries (default)").option("--audit-no-redact", "Include tool arguments in audit entries").option("--audit-reads", "Also log read-scoped tool invocations").option("--audit-backup", "Enable pre-mutation DDL snapshots").option("--audit-backup-data", "Include sample data rows in snapshots").option("--allowed-io-roots <paths>", "Allowlisted filesystem roots for IO operations").option("-c, --config <path>", "Load configuration from YAML/JSON file").option("--server-name <name>", "Server name").option("--server-version <version>", "Server version").option("--metrics-export <type>", "Export metrics at HTTP /metrics").option("--tool-filter <filter>", "Tool filter string").option("--dry-run", "Preview resolved configuration without starting").action(async (rawOptions, command) => {
    const { isJson } = getEnvironmentState(command);
    try {
      const parsedOptions = StartOptionsSchema.parse(rawOptions);
      const fileConfig = loadConfigFile(parsedOptions.config) ?? {};
      const envConfig = loadEnvConfig();
      const parsedConfig = resolveServerConfig(rawOptions, fileConfig, envConfig);
      if (parsedOptions.dryRun) {
        const safeConfig = getSafeConfig(parsedConfig);
        if (isJson) {
          outputJson({ success: true, dryRun: true, config: safeConfig });
        } else {
          process.stdout.write(JSON.stringify(safeConfig, null, 2) + "\n");
        }
        process.exit(ExitCode.SUCCESS);
      }
      const server = await bootstrapServer(parsedConfig);
      process.on("SIGINT", () => {
        void server.shutdown().then(() => {
          process.exit(ExitCode.SUCCESS);
        });
      });
      process.on("SIGTERM", () => {
        void server.shutdown().then(() => {
          process.exit(ExitCode.SUCCESS);
        });
      });
      await server.start();
      if (isJson && parsedConfig.transport !== "stdio") {
        outputJson({
          success: true,
          status: "started",
          transport: parsedConfig.transport,
          port: parsedConfig.port
        });
      }
    } catch (error) {
      handleCliError(error, isJson);
    }
  });
}
var AuthStatusOptionsSchema = z.object({
  config: z.string().optional()
});
function generateSecureToken() {
  return crypto.randomBytes(32).toString("hex");
}
function generateInitConfig(state = {}) {
  const config = { databases: [] };
  if (state.transport) {
    config.transport = state.transport;
    if (state.transport === "http" || state.transport === "sse") {
      config.port = state.port ?? 3e3;
    }
  } else {
    config.transport = "stdio";
  }
  if (state.databases && state.databases.length > 0) {
    for (const db of state.databases) {
      const dbObj = {
        type: "sqlite",
        connectionString: db.path
      };
      if (db.type === "native") {
        dbObj.options = { backend: "better-sqlite3" };
      }
      config.databases?.push(dbObj);
    }
  } else {
    config.databases?.push({
      type: "sqlite",
      connectionString: ":memory:"
    });
  }
  if (state.authToken) config.authToken = state.authToken;
  if (state.oauthIssuer) config.oauth = { enabled: true, issuer: state.oauthIssuer, authorizationServerUrl: state.oauthIssuer };
  if (state.toolFilter) config.toolFilter = state.toolFilter;
  if (state.auditLogPath) config.audit = { enabled: true, logPath: state.auditLogPath, redact: true, auditReads: false, maxSizeBytes: 10485760 };
  if (state.enableMetrics) config.metricsExport = "prometheus";
  return config;
}
async function checkConfigExists(fullPath, fsModule = fs) {
  try {
    await fsModule.access(fullPath);
    return true;
  } catch {
    return false;
  }
}
async function writeInitConfig(config, fullPath, fsModule = fs) {
  await fsModule.writeFile(fullPath, JSON.stringify(config, null, 2), "utf-8");
}

// src/cli/commands/init.ts
var InitOptionsSchema = z.object({
  yes: z.boolean().optional(),
  force: z.boolean().optional(),
  dryRun: z.boolean().optional()
});
function registerInitCommand(program) {
  program.command("init").description("Interactive wizard to initialize db-mcp.config.json").option("-y, --yes", "Skip interactive prompts and use defaults").option("-f, --force", "Overwrite existing configuration file without prompting").option("--dry-run", "Preview the generated configuration without writing it to disk").action(async (rawOptions, command) => {
    const { isJson } = getEnvironmentState(command);
    let s;
    try {
      const options = InitOptionsSchema.parse(rawOptions);
      const envState = getEnvironmentState(command, { yes: options.yes });
      const { isQuiet, isInteractive, isNonInteractive } = envState;
      if (isNonInteractive && !options.yes) {
        handleCliError(
          new Error("Interactive prompts are unavailable in this environment. Please run with --yes to accept default configuration."),
          isJson,
          ExitCode.VALIDATION
        );
      }
      const state = {};
      if (isInteractive) {
        p.intro(pc4.bgCyan(pc4.black(" db-mcp configuration wizard ")));
        const transport = await p.select({
          message: "Which transport protocol will this server use?",
          options: [
            { value: "stdio", label: "stdio (Local integrations, Claude Desktop)" },
            { value: "http", label: "http (Networked, remote agents)" },
            { value: "sse", label: "sse (Server-sent events)" }
          ]
        });
        if (p.isCancel(transport)) {
          p.cancel("Wizard cancelled.");
          process.exit(ExitCode.SUCCESS);
        }
        state.transport = transport;
        if (state.transport === "http" || state.transport === "sse") {
          const port = await p.text({
            message: "What port should the server listen on?",
            defaultValue: "3000",
            validate: (val) => {
              if (!val) return;
              if (!/^\d+$/.test(val)) return "Please enter a valid numeric port";
              const num = parseInt(val, 10);
              if (num < 1 || num > 65535) return "Port must be between 1 and 65535";
              return;
            }
          });
          if (p.isCancel(port)) process.exit(ExitCode.SUCCESS);
          state.port = parseInt(port, 10);
        }
        state.databases = [];
        let addAnotherDb = true;
        let dbCount = 1;
        while (addAnotherDb) {
          const dbType = await p.select({
            message: `Which SQLite backend do you want to use for database #${dbCount}?`,
            options: [
              { value: "wasm", label: "WASM (sql.js) - Sandbox friendly, lightweight" },
              { value: "native", label: "Native (better-sqlite3) - Performant, extensions support" }
            ]
          });
          if (p.isCancel(dbType)) process.exit(ExitCode.SUCCESS);
          const dbPath = await p.text({
            message: `Path to your SQLite database #${dbCount} (e.g. ./data.db):`,
            placeholder: "./data.db",
            validate: (val) => {
              if (!val || val.trim() === "") return "Database path cannot be empty";
              return;
            }
          });
          if (p.isCancel(dbPath)) process.exit(ExitCode.SUCCESS);
          state.databases.push({ type: dbType, path: dbPath.trim() });
          const confirmAddAnother = await p.confirm({
            message: "Add another database?",
            initialValue: false
          });
          if (p.isCancel(confirmAddAnother)) process.exit(ExitCode.SUCCESS);
          addAnotherDb = confirmAddAnother;
          dbCount++;
        }
        const advanced = await p.confirm({
          message: "Configure advanced settings? (Auth, Audit, Metrics, Tool Filter)",
          initialValue: false
        });
        if (p.isCancel(advanced)) process.exit(ExitCode.SUCCESS);
        if (advanced) {
          const authMode = await p.select({
            message: "How should the server authenticate clients?",
            options: [
              { value: "none", label: "None (Open access)" },
              { value: "token", label: "Static Bearer Token" },
              { value: "oauth", label: "OAuth 2.1" }
            ]
          });
          if (p.isCancel(authMode)) process.exit(ExitCode.SUCCESS);
          if (authMode === "token") {
            const token = generateSecureToken();
            p.note(pc4.green("Generated secure token: ") + token + pc4.cyan("\nThis will be saved in your config."), "Auth");
            state.authToken = token;
          } else if (authMode === "oauth") {
            const issuer = await p.text({
              message: "OAuth Issuer URL (e.g., https://auth.example.com):"
            });
            if (p.isCancel(issuer)) process.exit(ExitCode.SUCCESS);
            state.oauthIssuer = issuer;
          }
          const toolFilter = await p.text({
            message: "Tool filter expression (leave blank for all tools):",
            placeholder: "-admin,+core"
          });
          if (p.isCancel(toolFilter)) process.exit(ExitCode.SUCCESS);
          if (toolFilter) state.toolFilter = toolFilter;
          const audit = await p.confirm({ message: "Enable audit logging?", initialValue: false });
          if (p.isCancel(audit)) process.exit(ExitCode.SUCCESS);
          if (audit) {
            const auditPath = await p.text({
              message: "Audit log path:",
              defaultValue: "./audit.jsonl"
            });
            if (p.isCancel(auditPath)) process.exit(ExitCode.SUCCESS);
            state.auditLogPath = auditPath;
          }
          const metrics = await p.confirm({ message: "Enable Prometheus metrics export?", initialValue: false });
          if (p.isCancel(metrics)) process.exit(ExitCode.SUCCESS);
          if (metrics) state.enableMetrics = true;
        }
      }
      const config = generateInitConfig(state);
      if (options.dryRun) {
        if (isJson) {
          outputJson({ success: true, dryRun: true, config });
        } else {
          process.stdout.write(JSON.stringify(config, null, 2) + "\n");
        }
        process.exit(ExitCode.SUCCESS);
      }
      const filename = "db-mcp.config.json";
      const fullPath = path.join(process.cwd(), filename);
      const exists = await checkConfigExists(fullPath);
      if (exists && !options.force) {
        if (isNonInteractive || isJson) {
          handleCliError(new Error(`Configuration file ${filename} already exists. Use --force to overwrite.`), isJson, ExitCode.VALIDATION);
        } else {
          const shouldOverwrite = await p.confirm({
            message: `Configuration file ${filename} already exists. Overwrite?`,
            initialValue: false
          });
          if (shouldOverwrite === false || p.isCancel(shouldOverwrite)) {
            p.cancel("Wizard cancelled.");
            process.exit(ExitCode.SUCCESS);
          }
        }
      }
      if (isInteractive) {
        s = p.spinner();
        s.start("Writing configuration file...");
      }
      await writeInitConfig(config, fullPath);
      if (isJson) {
        outputJson({ success: true, path: fullPath, config });
      } else if (s) {
        s.stop(`Successfully wrote configuration to ${filename}`);
        p.outro(`You can now run ${pc4.cyan("db-mcp start -c " + filename)}`);
      } else if (!isQuiet) {
        console.error(pc4.green(`Successfully wrote configuration to ${filename}`));
      }
      process.exit(ExitCode.SUCCESS);
    } catch (err) {
      if (s) s.stop();
      handleCliError(err, isJson);
    }
  });
}
var DoctorOptionsSchema = z.object({
  config: z.string().optional()
});
async function analyzeSetup(rawOptions, fileConfigResolver = loadConfigFile, envConfigResolver = loadEnvConfig, dbAccessibilityChecker = checkDatabaseAccessibility) {
  const options = DoctorOptionsSchema.parse(rawOptions);
  let hasErrors = false;
  let exitCode = ExitCode.SUCCESS;
  const report = {
    valid: false,
    exitCode: ExitCode.SUCCESS,
    warnings: [],
    errors: []
  };
  let fileConfig = {};
  try {
    const loaded = fileConfigResolver(options.config);
    if (loaded) {
      fileConfig = loaded;
    } else {
      report.warnings.push("No configuration file found, using defaults and environment variables");
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    report.errors.push(`Error loading configuration file: ${msg}`);
    hasErrors = true;
    exitCode = Math.max(exitCode, ExitCode.VALIDATION);
  }
  const envConfig = envConfigResolver();
  let parsedConfig;
  try {
    parsedConfig = resolveServerConfig({}, fileConfig, envConfig);
  } catch (error) {
    hasErrors = true;
    exitCode = Math.max(exitCode, ExitCode.VALIDATION);
    if (error instanceof ZodError) {
      error.issues.forEach((issue) => {
        const path4 = issue.path.join(".");
        const errMsg = `${path4 ? `'${path4}': ` : ""}${issue.message}`;
        report.errors.push(`schema: ${errMsg}`);
      });
    } else {
      report.errors.push(`config: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (parsedConfig) {
    const databases = parsedConfig.databases ?? [];
    if (databases.length === 0) {
      hasErrors = true;
      exitCode = Math.max(exitCode, ExitCode.VALIDATION);
      report.errors.push("No databases configured.");
    } else {
      const accessibilityErrors = await dbAccessibilityChecker(databases);
      if (accessibilityErrors.length > 0) {
        exitCode = Math.max(exitCode, ExitCode.NOT_FOUND);
        for (const errMsg of accessibilityErrors) {
          report.errors.push(`database: ${errMsg}`);
        }
        hasErrors = true;
      }
    }
  }
  report.valid = !hasErrors;
  report.exitCode = hasErrors ? exitCode > 0 ? exitCode : ExitCode.ERROR : ExitCode.SUCCESS;
  return report;
}

// src/cli/commands/doctor.ts
function registerDoctorCommand(program) {
  program.command("doctor").alias("check").description("Validate current configuration and environment").option("-c, --config <path>", "Path to config file to validate").action(async (rawOptions, command) => {
    const { isJson, isQuiet, isInteractive } = getEnvironmentState(command);
    let s;
    try {
      DoctorOptionsSchema.parse(rawOptions);
      if (isInteractive) p.intro(pc4.bgCyan(pc4.black(" db-mcp doctor ")));
      if (isInteractive) {
        s = p.spinner();
        s.start("Analyzing configuration and environment");
      }
      const report = await analyzeSetup(rawOptions);
      if (s) {
        if (report.valid) {
          s.stop(pc4.green("Analysis complete"));
        } else {
          s.stop(pc4.red("Analysis complete - Issues detected"));
        }
      }
      if (isJson) {
        outputJson({
          valid: report.valid,
          warnings: report.warnings,
          errors: report.errors
        });
        process.exit(report.exitCode);
      } else {
        if (!isQuiet) {
          if (isInteractive) {
            if (report.warnings.length > 0 || report.errors.length > 0) {
              p.log.step("Diagnostic Report");
            }
            for (const warning of report.warnings) {
              p.log.warn(warning);
            }
            for (const error of report.errors) {
              p.log.error(error);
            }
          } else {
            for (const warning of report.warnings) {
              console.error(pc4.yellow(`\u26A0 ${warning}`));
            }
            for (const error of report.errors) {
              console.error(pc4.red(`\u2716 ${error}`));
            }
          }
        }
        if (report.valid) {
          if (isInteractive) {
            p.outro(pc4.green("\u2714 Your db-mcp setup looks healthy!"));
          } else if (!isQuiet) {
            console.error(pc4.green("Your db-mcp setup looks healthy!"));
          }
        } else {
          if (isInteractive) {
            p.outro(pc4.red("\u2716 Please fix the issues above before starting the server."));
          } else if (!isQuiet) {
            console.error(pc4.red("Please fix the issues above before starting the server."));
          }
        }
        process.exit(report.exitCode);
      }
    } catch (error) {
      if (s) s.stop(pc4.red("Doctor check failed unexpectedly"));
      handleCliError(error, isJson);
    }
  });
}
function registerAuthCommand(program) {
  const auth = program.command("auth").description("Authentication utilities");
  auth.command("generate").alias("generate-token").description("Generate a cryptographically secure 32-byte hex token").action((_rawOptions, command) => {
    try {
      const { isJson, isInteractive } = getEnvironmentState(command);
      const token = generateSecureToken();
      if (isJson) {
        outputJson({ token });
      } else if (!isInteractive) {
        process.stdout.write(token + "\n");
      } else {
        p.intro(pc4.bgCyan(pc4.black(" db-mcp auth ")));
        p.note(
          pc4.green("\u2714 Generated secure bearer token:") + "\n\n" + pc4.cyan("Store this securely in your .env file as ") + pc4.bold("MCP_AUTH_TOKEN="),
          "Success"
        );
        process.stdout.write(token + "\n");
        p.outro("Token generated.");
      }
      process.exit(ExitCode.SUCCESS);
    } catch (err) {
      const { isJson } = getEnvironmentState(command);
      handleCliError(err, isJson, ExitCode.VALIDATION);
    }
  });
  auth.command("status").description("Check the authentication status based on current configuration").option("-c, --config <path>", "Path to config file to load").action((rawOptions, command) => {
    const { isJson, isInteractive, isQuiet } = getEnvironmentState(command);
    if (isInteractive) p.intro(pc4.bgCyan(pc4.black(" db-mcp auth status ")));
    try {
      const options = AuthStatusOptionsSchema.parse(rawOptions);
      const fileConfig = loadConfigFile(options.config) ?? {};
      const envConfig = loadEnvConfig();
      const parsedConfig = resolveServerConfig({}, fileConfig, envConfig);
      let authMode = "none";
      if (parsedConfig.authToken) {
        authMode = "token";
      } else if (parsedConfig.oauth) {
        authMode = "oauth";
      }
      if (isJson) {
        outputJson({ mode: authMode });
      } else if (isInteractive) {
        if (authMode === "token") {
          p.log.success("Authentication mode: " + pc4.green("Static Bearer Token"));
          p.note("A static token is configured and active.", "Status");
        } else if (authMode === "oauth") {
          p.log.success("Authentication mode: " + pc4.green("OAuth 2.1"));
          p.note(`Configured with issuer: ${parsedConfig.oauth?.issuer}`, "Status");
        } else {
          p.log.warn("Authentication mode: " + pc4.yellow("None (Open Access)"));
          p.note("The server is currently running with NO authentication.", "Status");
        }
        p.outro("Status check complete.");
      } else if (!isQuiet) {
        if (authMode === "none") {
          console.error(pc4.yellow("Warning: The server is currently configured for Open Access (No Authentication)."));
        } else {
          console.error(pc4.green(`Authentication mode: ${authMode}`));
        }
      }
      process.exit(ExitCode.SUCCESS);
    } catch (error) {
      handleCliError(error, isJson, ExitCode.VALIDATION);
    }
  });
}
var ConfigOptionsSchema = z.object({
  config: z.string().optional()
});
async function setConfigValue(key, value, options) {
  const explorer = cosmiconfigSync("db-mcp");
  const result = options.config ? explorer.load(options.config) : explorer.search();
  let filepath = result?.filepath;
  let configObj = {};
  if (result && !result.isEmpty && typeof result.config === "object" && result.config !== null) {
    configObj = result.config;
  } else {
    filepath = options.config || path.join(process.cwd(), "db-mcp.config.json");
  }
  let parsedValue = value;
  if (value === "true") parsedValue = true;
  else if (value === "false") parsedValue = false;
  else if (!isNaN(Number(value))) parsedValue = Number(value);
  const parts = key.split(".");
  let current = configObj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (part === void 0) continue;
    if (typeof current[part] !== "object" || current[part] === null) {
      current[part] = {};
    }
    current = current[part];
  }
  const lastPart = parts[parts.length - 1];
  if (lastPart !== void 0) {
    current[lastPart] = parsedValue;
  }
  const envConfig = loadEnvConfig();
  resolveServerConfig({}, configObj, envConfig);
  if (filepath) {
    if (filepath.endsWith(".yaml") || filepath.endsWith(".yml")) {
      await fs.writeFile(filepath, yaml.stringify(configObj), "utf-8");
    } else {
      await fs.writeFile(filepath, JSON.stringify(configObj, null, 2), "utf-8");
    }
  }
  return { key, value: parsedValue, filepath: filepath ?? "" };
}

// src/cli/commands/config.ts
function registerConfigCommand(program) {
  const configCmd = program.command("config").description("Configuration management utilities");
  configCmd.command("dump").description("Print the resolved configuration (merges file, env, and defaults)").option("-c, --config <path>", "Path to config file to load").action((rawOptions, command) => {
    const { isJson } = getEnvironmentState(command);
    try {
      const options = ConfigOptionsSchema.parse(rawOptions);
      const fileConfig = loadConfigFile(options.config) ?? {};
      const envConfig = loadEnvConfig();
      const parsedConfig = resolveServerConfig({}, fileConfig, envConfig);
      const safeConfig = getSafeConfig(parsedConfig);
      outputJson(safeConfig);
      process.exit(ExitCode.SUCCESS);
    } catch (error) {
      handleCliError(error, isJson, ExitCode.VALIDATION);
    }
  });
  configCmd.command("validate").description("Validate the configuration schema without checking infrastructure").option("-c, --config <path>", "Path to config file to validate").action((rawOptions, command) => {
    const { isJson, isInteractive, isQuiet } = getEnvironmentState(command);
    if (isInteractive) p.intro(pc4.bgCyan(pc4.black(" db-mcp config validate ")));
    let s;
    if (isInteractive) {
      s = p.spinner();
      s.start("Validating configuration schema");
    }
    try {
      const options = ConfigOptionsSchema.parse(rawOptions);
      const fileConfig = loadConfigFile(options.config) ?? {};
      const envConfig = loadEnvConfig();
      resolveServerConfig({}, fileConfig, envConfig);
      if (s) {
        s.stop(pc4.green("Configuration schema is valid"));
        p.outro(pc4.green("\u2714 Validation successful"));
      } else if (!isQuiet && !isJson) {
        console.error(pc4.green("\u2714 Configuration schema is valid"));
      }
      if (isJson) {
        outputJson({ valid: true, errors: [] });
      }
      process.exit(ExitCode.SUCCESS);
    } catch (error) {
      if (s) s.stop(pc4.red("Validation failed"));
      handleCliError(error, isJson, ExitCode.VALIDATION);
    }
  });
  configCmd.command("set <key> <value>").description("Set a configuration value (e.g. config set port 3001, config set audit.enabled true)").option("-c, --config <path>", "Path to config file to modify").action(async (key, value, rawOptions, command) => {
    const { isJson, isQuiet } = getEnvironmentState(command);
    try {
      const options = ConfigOptionsSchema.parse(rawOptions);
      const result = await setConfigValue(key, value, options);
      if (isJson) {
        outputJson({ success: true, key: result.key, value: result.value, filepath: result.filepath });
      } else if (!isQuiet) {
        console.error(pc4.green(`\u2714 Set ${result.key} to ${String(result.value)} in ${result.filepath}`));
      }
      process.exit(ExitCode.SUCCESS);
    } catch (error) {
      handleCliError(error, isJson, ExitCode.VALIDATION);
    }
  });
  registerInitCommand(configCmd);
}

// src/cli/index.ts
function createCli() {
  const program = new Command();
  program.configureOutput({
    writeOut: (str) => {
      const flags = getGlobalCliFlags();
      if (!flags.isJson) process.stdout.write(str);
    },
    writeErr: (str) => {
      const flags = getGlobalCliFlags();
      if (!flags.isJson) process.stderr.write(str);
    },
    getOutHelpWidth: () => process.stdout.isTTY && process.stdout.columns ? process.stdout.columns : 80,
    getErrHelpWidth: () => process.stderr.isTTY && process.stderr.columns ? process.stderr.columns : 80
  });
  program.exitOverride();
  program.name("db-mcp").description("SQLite MCP Server \u2014 Secure Database Administration & Observability").version(VERSION).option("--debug", "Enable debug logging").option("--verbose", "Enable verbose logging").option("-q, --quiet", "Suppress all non-error output").option("--log-level <level>", "Set exact log level").option("--json", "Output structured JSON on completion").hook("preAction", () => {
    const globalOpts = program.opts();
    if (globalOpts["quiet"] === true || globalOpts["json"] === true) {
      logger.setLevel("error");
    } else if (globalOpts["debug"] === true) {
      logger.setLevel("debug");
      logger.setIncludeStacks(true);
    } else if (globalOpts["verbose"] === true) {
      logger.setLevel("info");
      logger.setIncludeStacks(true);
    } else if (typeof globalOpts["logLevel"] === "string") {
      logger.setLevel(globalOpts["logLevel"]);
    }
  });
  registerStartCommand(program);
  registerInitCommand(program);
  registerDoctorCommand(program);
  registerAuthCommand(program);
  registerConfigCommand(program);
  return program;
}
async function main() {
  logger.setIncludeStacks(false);
  const program = createCli();
  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    const flags = getGlobalCliFlags();
    const isJson = program.opts()["json"] === true || flags.isJson;
    if (isJson) {
      const commanderErr = err;
      if (commanderErr.code === "commander.helpDisplayed") {
        outputJson({ success: true, help: program.helpInformation() });
        process.exit(commanderErr.exitCode ?? 0);
      }
      if (commanderErr.code === "commander.version") {
        outputJson({ success: true, version: commanderErr.message });
        process.exit(commanderErr.exitCode ?? 0);
      }
      const msg = err instanceof Error ? err.message : String(err);
      outputJson({ valid: false, errors: [msg] });
      const exitCode = err !== null && typeof err === "object" && "exitCode" in err && typeof err.exitCode === "number" ? err.exitCode : ExitCode.ERROR;
      process.exit(exitCode);
    }
    if (err instanceof Error) {
      const commanderErr = err;
      if (commanderErr.code?.startsWith("commander.")) {
        if (commanderErr.code !== "commander.helpDisplayed" && commanderErr.code !== "commander.version") {
          program.outputHelp({ error: true });
        }
        process.exit(commanderErr.exitCode ?? ExitCode.VALIDATION);
      } else {
        console.error(pc4.red(`\u2716 Unhandled fatal error: ${commanderErr.message}`));
        if (flags.isDebug || flags.isVerbose) {
          logger.error("Unhandled fatal error", { error: commanderErr });
        }
        process.exit(ExitCode.ERROR);
      }
    } else {
      console.error(pc4.red(`\u2716 Unhandled fatal error: ${String(err)}`));
      if (flags.isDebug || flags.isVerbose) {
        logger.error("Unhandled fatal error", { error: new Error(String(err)) });
      }
      process.exit(ExitCode.ERROR);
    }
  }
}
main().catch((error) => {
  const flags = getGlobalCliFlags();
  const isJson = flags.isJson;
  if (isJson) {
    const msg = error instanceof Error ? error.message : String(error);
    outputJson({ valid: false, errors: [msg] });
    process.exit(ExitCode.ERROR);
  }
  const rootError = error instanceof Error ? error : new Error(String(error));
  console.error(pc4.red(`\u2716 Unhandled fatal error: ${rootError.message}`));
  if (flags.isDebug || flags.isVerbose) {
    logger.error("Unhandled fatal error", { error: rootError });
  }
  process.exit(ExitCode.ERROR);
});
