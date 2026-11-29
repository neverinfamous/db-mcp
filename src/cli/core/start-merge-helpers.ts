import type { AuditConfigLayer, DatabaseConfig } from "../../types/index.js";
import {
  DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES,
  DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES,
  DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS,
  DEFAULT_AUDIT_BACKUP_MAX_COUNT,
} from "../../audit/types.js";

export interface CliDatabaseOverrides {
  encryptionKey?: string | undefined;
  csv?: boolean | undefined;
  spatialite?: boolean | undefined;
}

/**
 * Resolve database layer precedence (CLI > env > file) and apply native SQLite CLI overrides.
 */
export function mergeDatabasesWithCliOptions(
  fileDatabases: DatabaseConfig[] | undefined,
  envDatabases: DatabaseConfig[] | undefined,
  cliDatabases: DatabaseConfig[] | undefined,
  overrides: CliDatabaseOverrides,
): DatabaseConfig[] {
  const precedenceDatabases =
    cliDatabases && cliDatabases.length > 0
      ? cliDatabases
      : envDatabases && envDatabases.length > 0
        ? envDatabases
        : (fileDatabases ?? []);
  const merged = precedenceDatabases.map((db) => ({
    ...db,
    ...(db.options ? { options: { ...db.options } } : {}),
  }));

  const wantsNativeOnly =
    overrides.encryptionKey !== undefined ||
    overrides.csv === true ||
    overrides.spatialite === true;
  if (!wantsNativeOnly) return merged;

  let hasNativeSqlite = false;
  for (const db of merged) {
    if (db.type !== "sqlite") continue;
    if (db.options?.["backend"] !== "better-sqlite3") {
      throw new Error(
        overrides.encryptionKey !== undefined
          ? "FATAL: SQLCipher encryption is only supported with the native better-sqlite3 backend. Use --sqlite-native or specify backend: 'better-sqlite3' in config."
          : "FATAL: --csv and --spatialite are only supported with the native better-sqlite3 backend. Use --sqlite-native or specify backend: 'better-sqlite3' in config.",
      );
    }
    hasNativeSqlite = true;
    db.options = {
      ...db.options,
      ...(overrides.encryptionKey !== undefined && {
        encryptionKey: overrides.encryptionKey ?? db.options["encryptionKey"],
      }),
      ...(overrides.csv === true && { csv: true }),
      ...(overrides.spatialite === true && { spatialite: true }),
    };
  }
  if (!hasNativeSqlite) {
    throw new Error(
      overrides.encryptionKey !== undefined
        ? "FATAL: SQLCipher encryption requires a native better-sqlite3 database. Use --sqlite-native or specify backend: 'better-sqlite3' in config."
        : "FATAL: --csv and --spatialite require a native better-sqlite3 database. Use --sqlite-native or specify backend: 'better-sqlite3' in config.",
    );
  }
  return merged;
}

/**
 * Merge file, env, and CLI audit configuration layers and validate stderr/backup compatibility.
 */
export function mergeAuditConfig(
  fileAudit: AuditConfigLayer | undefined,
  envAudit: AuditConfigLayer | undefined,
  cliAudit: AuditConfigLayer | undefined,
): Record<string, unknown> | undefined {
  const mergedAuditBackup =
    fileAudit?.backup || envAudit?.backup || cliAudit?.backup
      ? {
          enabled: false,
          includeData: false,
          maxAgeDays: DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS,
          maxCount: DEFAULT_AUDIT_BACKUP_MAX_COUNT,
          maxDataSizeBytes: DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES,
          ...(fileAudit?.backup ?? {}),
          ...(envAudit?.backup ?? {}),
          ...(cliAudit?.backup ?? {}),
        }
      : undefined;

  const mergedAudit =
    fileAudit || envAudit || cliAudit
      ? {
          redact: true,
          auditReads: false,
          maxSizeBytes: DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES,
          ...(fileAudit ?? {}),
          ...(envAudit ?? {}),
          ...(cliAudit ?? {}),
          ...(mergedAuditBackup ? { backup: mergedAuditBackup } : {}),
        }
      : undefined;

  const normalizedLogPath =
    typeof mergedAudit?.logPath === "string" &&
    mergedAudit.logPath.trim().toLowerCase() === "stderr"
      ? "stderr"
      : undefined;
  if (normalizedLogPath !== undefined && mergedAudit) {
    mergedAudit.logPath = normalizedLogPath;
  }
  if (
    mergedAudit?.backup?.enabled === true &&
    normalizedLogPath === "stderr"
  ) {
    throw new Error(
      "FATAL: --audit-backup requires a file-backed --audit-log path and cannot be used with 'stderr'.",
    );
  }
  return mergedAudit;
}
