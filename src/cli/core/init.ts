import fs from "node:fs/promises";
import fsSync from "node:fs";
import type { McpServerConfig, DatabaseConfig } from "../../types/index.js";

export interface InitWizardState {
  transport?: "stdio" | "http";
  port?: number;
  databases?: { type: "wasm" | "native"; path: string }[];
  authToken?: string;
  oauthIssuer?: string;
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
  if (state.oauthIssuer) config.oauth = { enabled: true, issuer: state.oauthIssuer, authorizationServerUrl: state.oauthIssuer };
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
  const existingLstat = fsSync.lstatSync(fullPath, { throwIfNoEntry: false });
  if (existingLstat?.isSymbolicLink()) {
    throw new Error(`Refusing to write configuration through symbolic link '${fullPath}'`);
  }
  await fsModule.writeFile(fullPath, JSON.stringify(config, null, 2), { encoding: "utf-8", mode: 0o600 });
  if ("chmod" in fsModule && typeof fsModule.chmod === "function") {
    await fsModule.chmod(fullPath, 0o600);
  }
}
