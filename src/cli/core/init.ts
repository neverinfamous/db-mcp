import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import type { McpServerConfig, DatabaseConfig } from "../../types/index.js";
import { McpServerConfigSchema } from "../schema.js";

export interface InitWizardState {
  transport?: "stdio" | "http";
  port?: number;
  databases?: { type: "wasm" | "native"; path: string }[];
  authToken?: string;
  oauthIssuer?: string;
  oauthAudience?: string;
  toolFilter?: string;
  auditLogPath?: string;
  enableMetrics?: boolean;
}

export function generateInitConfig(state: InitWizardState = {}): Partial<McpServerConfig> {
  const config: Partial<McpServerConfig> = { databases: [] };
  
  if (state.transport) {
    config.transport = state.transport;
    if (state.transport === "http") {
      config.port = state.port ?? 3000;
    }
  } else {
    config.transport = "stdio";
  }

  if (state.databases && state.databases.length > 0) {
    for (const db of state.databases) {
      const dbObj: DatabaseConfig = {
        type: "sqlite",
        connectionString: db.path,
      };
      if (db.type === "native") {
        dbObj.options = { backend: "better-sqlite3" };
      }
      config.databases?.push(dbObj);
    }
  } else {
    config.databases?.push({
      type: "sqlite",
      connectionString: ":memory:",
    });
  }

  if (state.authToken) config.authToken = state.authToken;
  if (state.oauthIssuer) {
    config.oauth = {
      enabled: true,
      issuer: state.oauthIssuer,
      authorizationServerUrl: state.oauthIssuer,
      ...(state.oauthAudience ? { audience: state.oauthAudience } : {}),
    };
  }
  if (state.toolFilter) config.toolFilter = state.toolFilter;
  if (state.auditLogPath) config.audit = { enabled: true, logPath: state.auditLogPath, redact: true, auditReads: false, maxSizeBytes: 10485760 };
  if (state.enableMetrics) config.metricsExport = "prometheus";

  return config;
}

export async function checkConfigExists(fullPath: string, fsModule = fs): Promise<boolean> {
  try {
    await fsModule.access(fullPath);
    return true;
  } catch {
    return false;
  }
}

export async function writeInitConfig(config: Partial<McpServerConfig>, fullPath: string, fsModule = fs): Promise<void> {
  McpServerConfigSchema.partial().strict().parse(config);
  const existingLstat = fsSync.lstatSync(fullPath, { throwIfNoEntry: false });
  if (existingLstat?.isSymbolicLink()) {
    throw new Error(`Refusing to write configuration through symbolic link '${fullPath}'`);
  }
  const serialized = JSON.stringify(config, null, 2);
  if (fsModule === fs) {
    const resolved = path.resolve(fullPath);
    const parentReal = fsSync.realpathSync(path.dirname(resolved));
    const safeTarget = path.join(parentReal, path.basename(resolved));
    const tmpPath = `${safeTarget}.tmp.${String(process.pid)}.${String(Date.now())}.${randomBytes(6).toString("hex")}`;
    await fs.writeFile(tmpPath, serialized, { encoding: "utf-8", flag: "wx", mode: 0o600 });
    try {
      await fs.chmod(tmpPath, 0o600);
      await fs.rename(tmpPath, safeTarget);
    } catch (error: unknown) {
      await fs.unlink(tmpPath).catch(() => undefined);
      throw error;
    }
    return;
  }
  if (existingLstat !== undefined && "chmod" in fsModule && typeof fsModule.chmod === "function") {
    await fsModule.chmod(fullPath, 0o600);
  }
  await fsModule.writeFile(fullPath, serialized, { encoding: "utf-8", mode: 0o600 });
  if ("chmod" in fsModule && typeof fsModule.chmod === "function") {
    await fsModule.chmod(fullPath, 0o600);
  }
}
