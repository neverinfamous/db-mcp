import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { write } from "../../../../../utils/annotations.js";
import {
  formatHandlerError,
  type ErrorCategory,
} from "../../../../../utils/errors/index.js";
import {
  MigrationRecordSchema,
  MigrationRecordValidationSchema,
  MigrationRecordCodeModeValidationSchema,
  MigrationRecordOutputSchema,
  type MigrationRecordValidationInput,
} from "../../../schemas/migration.js";
import {
  MIGRATIONS_TABLE,
  hashMigration,
  isMigrationTableInitialized,
  normalizeMigrationRowStatus,
  toMigrationRecord,
  validateMigrationSql,
  migrationMutex,
} from "../helpers.js";
import { rowNumber, rowString } from "../../../../../utils/row-accessors.js";

interface RecordDomainError {
  success: false;
  error: string;
  code: string;
  category: ErrorCategory;
  recoverable: false;
}

function recordDomainError(code: string, error: string): RecordDomainError {
  return {
    success: false,
    error,
    code,
    category: code === "MIGRATION_NOT_INITIALIZED" ? "resource" : "conflict",
    recoverable: false,
  };
}

async function checkRecordConflicts(
  adapter: SqliteAdapter,
  input: MigrationRecordValidationInput,
  hash: string,
): Promise<{ existingId: number | undefined } | { error: RecordDomainError }> {
  const dupCheck = await adapter.executeReadQuery(
    `SELECT id, version, status FROM "main"."${MIGRATIONS_TABLE}" WHERE migration_hash = ?`,
    [hash],
  );
  if ((dupCheck.rows?.length ?? 0) > 0) {
    const existing = dupCheck.rows?.[0];
    if (existing && rowString(existing, "version") !== input.version) {
      return {
        error: recordDomainError(
          "DUPLICATE_MIGRATION",
          `Duplicate migration: SQL matches existing migration #${String(existing["id"])} (version: ${rowString(existing, "version")}). Use the existing version identifier.`,
        ),
      };
    }

    const existingStatus = normalizeMigrationRowStatus(existing);
    if (existingStatus === "applied" || existingStatus === "recorded") {
      return {
        error: recordDomainError(
          "DUPLICATE_MIGRATION",
          `Duplicate migration: SQL matches existing ${existingStatus} migration #${String(existing?.["id"])} (version: ${existing !== undefined ? rowString(existing, "version") : "unknown"})`,
        ),
      };
    }
  }

  // Block duplicate version names, unless it's 'failed' or 'rolled_back'
  const versionCheck = await adapter.executeReadQuery(
    `SELECT id, status FROM "main"."${MIGRATIONS_TABLE}" WHERE version = ?`,
    [input.version],
  );
  if ((versionCheck.rows?.length ?? 0) > 0) {
    const existing = versionCheck.rows?.[0];
    const existingStatus = normalizeMigrationRowStatus(existing);
    if (existingStatus === "applied" || existingStatus === "recorded") {
      return {
        error: recordDomainError(
          "DUPLICATE_VERSION",
          `Duplicate version: '${input.version}' already exists (id=${String(existing?.["id"])}, status=${existing !== undefined ? rowString(existing, "status") : "unknown"}). Use a unique version identifier.`,
        ),
      };
    }
    return { existingId: existing !== undefined ? rowNumber(existing, "id", 0) : undefined };
  }

  return { existingId: undefined };
}

function mapRecordUniqueConstraintError(
  err: unknown,
  version: string,
): RecordDomainError | undefined {
  const errMsg = err instanceof Error ? err.message : String(err);
  if (!errMsg.includes("UNIQUE constraint failed") || !errMsg.includes(MIGRATIONS_TABLE)) {
    return undefined;
  }
  if (errMsg.includes("migration_hash")) {
    return recordDomainError("DUPLICATE_MIGRATION", `Duplicate migration: SQL matches existing migration.`);
  }
  if (errMsg.includes("version")) {
    return recordDomainError(
      "DUPLICATE_VERSION",
      `Duplicate version: '${version}' already exists. Use a unique version identifier.`,
    );
  }
  return undefined;
}

async function persistRecordedMigration(
  adapter: SqliteAdapter,
  input: MigrationRecordValidationInput,
  actualSql: string,
  hash: string,
  existingId: number | undefined,
): Promise<{ record: Record<string, unknown> | undefined } | { error: RecordDomainError }> {
  const formattedAppliedAt =
    input.appliedAt !== undefined && input.appliedAt !== null
      ? new Date(input.appliedAt.trim()).toISOString()
      : undefined;
  const trimmedSource =
    input.sourceSystem !== undefined && input.sourceSystem !== null
      ? input.sourceSystem.trim()
      : "";
  const normalizedSourceSystem = trimmedSource !== "" ? trimmedSource : undefined;

  try {
    if (existingId !== undefined) {
      const updateResult = await adapter.executeQuery(
        `UPDATE "main"."${MIGRATIONS_TABLE}" 
         SET description = CASE WHEN ? THEN ? ELSE description END, 
             migration_sql = ?, 
             rollback_sql = CASE WHEN ? THEN ? ELSE rollback_sql END, 
             migration_hash = ?, 
             source_system = COALESCE(?, source_system), 
             applied_by = CASE WHEN ? THEN ? ELSE applied_by END, 
             status = 'recorded',
             applied_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
             rolled_back_at = NULL
         WHERE id = ?
         RETURNING id, version, description, applied_at, applied_by, migration_hash, source_system, status, rolled_back_at`,
        [
          input.description !== undefined ? 1 : 0,
          input.description ?? null,
          actualSql,
          input.rollbackSql !== undefined ? 1 : 0,
          input.rollbackSql ?? null,
          hash,
          normalizedSourceSystem ?? null, // use null instead of manual so COALESCE works
          input.appliedBy !== undefined ? 1 : 0,
          input.appliedBy ?? null,
          formattedAppliedAt ?? null,
          existingId,
        ],
      );
      return { record: updateResult.rows?.[0] };
    }

    const insertResult = await adapter.executeQuery(
      `INSERT INTO "main"."${MIGRATIONS_TABLE}" (version, description, migration_sql, rollback_sql, migration_hash, source_system, applied_by, status${formattedAppliedAt ? ", applied_at" : ""})
       VALUES (?, ?, ?, ?, ?, ?, ?, 'recorded'${formattedAppliedAt ? ", ?" : ""})
       RETURNING id, version, description, applied_at, applied_by, migration_hash, source_system, status, rolled_back_at`,
      [
        input.version,
        input.description ?? null,
        actualSql,
        input.rollbackSql ?? null,
        hash,
        normalizedSourceSystem ?? "manual",
        input.appliedBy ?? null,
        ...(formattedAppliedAt ? [formattedAppliedAt] : []),
      ],
    );
    return { record: insertResult.rows?.[0] };
  } catch (err: unknown) {
    const mapped = mapRecordUniqueConstraintError(err, input.version);
    if (mapped !== undefined) {
      return { error: mapped };
    }
    throw err;
  }
}

async function handleMigrationRecord(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const releaseLock = await migrationMutex.acquire();
  try {
    // [INVARIANT] Gate Code Mode alias/container/Date/null-sql coercions behind
    // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? MigrationRecordCodeModeValidationSchema.parse(params)
      : MigrationRecordValidationSchema.parse(params);

    if (!(await isMigrationTableInitialized(adapter))) {
      return recordDomainError(
        "MIGRATION_NOT_INITIALIZED",
        "Migration tracking not initialized. Run sqlite_migration_init (or sqlite.migration.migrationInit) first.",
      );
    }

    const actualSql =
      (input.migrationSql?.trim() ? input.migrationSql : input.sql) ??
      input.migrationSql ??
      "";
    validateMigrationSql(actualSql);
    if (input.rollbackSql !== undefined && input.rollbackSql !== null) {
      validateMigrationSql(input.rollbackSql);
    }
    const hash = hashMigration(actualSql);

    const conflict = await checkRecordConflicts(adapter, input, hash);
    if ("error" in conflict) {
      return conflict.error;
    }

    const persisted = await persistRecordedMigration(
      adapter,
      input,
      actualSql,
      hash,
      conflict.existingId,
    );
    if ("error" in persisted) {
      return persisted.error;
    }

    return {
      success: true,
      record: persisted.record ? toMigrationRecord(persisted.record) : undefined,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  } finally {
    releaseLock();
  }
}

export function createMigrationRecordTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_migration_record",
    description:
      "Record a migration that was applied externally (not executed by this tool). Uses SHA-256 hashing for dedup \u2014 duplicate SQL blocks are rejected.",
    group: "migration",
    inputSchema: MigrationRecordSchema,
    outputSchema: MigrationRecordOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Migration Record"),
    handler: (params: unknown, context: RequestContext) =>
      handleMigrationRecord(adapter, params, context),
  };
}
