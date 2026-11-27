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
import { createReadonlyViolationResponse } from "../../../../../codemode/readonly-context.js";
import {
  MigrationRollbackSchema,
  MigrationRollbackValidationSchema,
  MigrationRollbackCodeModeValidationSchema,
  MigrationRollbackOutputSchema,
} from "../../../schemas/migration.js";
import {
  MIGRATIONS_TABLE,
  isMigrationTableInitialized,
  normalizeMigrationStatus,
  toMigrationRecord,
  validateMigrationSql,
  migrationMutex,
} from "../helpers.js";
import { quoteSingleIdentifier } from "../../../../../utils/identifiers.js";
import { rowString, rowStringOrNull } from "../../../../../utils/row-accessors.js";

interface RollbackInputShape {
  id?: number | string | undefined;
  version?: string | undefined;
  dryRun?: boolean | undefined;
}

interface RollbackDomainError {
  success: false;
  error: string;
  code: string;
  category: ErrorCategory;
  recoverable: false;
  rollbackSql?: string | null;
}

function getRollbackErrorCategory(code: string): ErrorCategory {
  if (code === "MIGRATION_NOT_FOUND" || code === "MIGRATION_NOT_INITIALIZED") {
    return "resource";
  }
  if (code === "ROLLBACK_EXECUTION_FAILED") return "query";
  if (code === "ROLLBACK_SQL_MISSING" || code === "ROLLBACK_SQL_INVALID") {
    return "validation";
  }
  return "conflict";
}

function rollbackDomainError(
  code: string,
  error: string,
  rollbackSql?: string | null,
): RollbackDomainError {
  const payload: RollbackDomainError = {
    success: false,
    error,
    code,
    category: getRollbackErrorCategory(code),
    recoverable: false,
  };
  if (rollbackSql !== undefined) {
    payload.rollbackSql = rollbackSql;
  }
  return payload;
}

async function findMigrationForRollback(
  adapter: SqliteAdapter,
  input: RollbackInputShape,
): Promise<{ migration: Record<string, unknown> } | { error: RollbackDomainError }> {
  const query =
    input.id !== undefined
      ? `SELECT * FROM "main"."${MIGRATIONS_TABLE}" WHERE id = ?`
      : `SELECT * FROM "main"."${MIGRATIONS_TABLE}" WHERE version = ? ORDER BY id DESC LIMIT 1`;
  const queryParams = input.id !== undefined ? [input.id] : [input.version];

  const result = await adapter.executeReadQuery(query, queryParams);
  if ((result.rows?.length ?? 0) === 0) {
    return {
      error: rollbackDomainError(
        "MIGRATION_NOT_FOUND",
        `Migration not found: ${input.id !== undefined ? `id=${String(input.id)}` : `version=${String(input.version)}`}`,
      ),
    };
  }

  const migration = result.rows?.[0];
  if (!migration) {
    return {
      error: rollbackDomainError("MIGRATION_NOT_FOUND", "Migration record not found"),
    };
  }

  if (
    input.id !== undefined &&
    input.version !== undefined &&
    rowString(migration, "version") !== input.version
  ) {
    return {
      error: rollbackDomainError(
        "MIGRATION_MISMATCH",
        `Migration mismatch: record with id=${String(input.id)} has version '${rowString(migration, "version")}', but requested version was '${input.version}'`,
      ),
    };
  }

  return { migration };
}

async function markNonExecutedMigrationRolledBack(
  adapter: SqliteAdapter,
  migration: Record<string, unknown>,
  currentStatus: string,
  dryRun: boolean | undefined,
): Promise<Record<string, unknown>> {
  if (dryRun) {
    return {
      success: true,
      dryRun: true,
      rollbackSql: null,
      warning: `Migration was ${currentStatus} — would be marked as rolled_back without executing rollback SQL`,
    };
  }

  const updateResult = await adapter.executeQuery(
    `UPDATE "main"."${MIGRATIONS_TABLE}" SET status = 'rolled_back', rolled_back_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? RETURNING id, version, description, applied_at, applied_by, migration_hash, source_system, status, rolled_back_at`,
    [migration["id"]],
  );
  const record = updateResult.rows?.[0];

  return {
    success: true,
    dryRun: false,
    rollbackSql: null,
    warning: `Migration was ${currentStatus} — marked as rolled_back without executing rollback SQL`,
    record: record ? toMigrationRecord(record) : undefined,
  };
}

function resolveExecutableRollbackSql(
  migration: Record<string, unknown>,
): { rollbackSql: string } | { error: RollbackDomainError } {
  const rollbackSql = rowStringOrNull(migration, "rollback_sql");
  if (!rollbackSql) {
    return {
      error: rollbackDomainError(
        "ROLLBACK_SQL_MISSING",
        `No rollback SQL recorded for migration '${rowString(migration, "version")}' (id=${String(migration["id"])})`,
        null,
      ),
    };
  }

  // Check if rollback SQL contains executable statements (not just comments/whitespace/semicolons)
  const strippedSql = rollbackSql
    .replace(
      /('(?:[^']|'')*')|("(?:[^"]|"")*")|(`(?:[^`]|``)*`)|(\[[^\]]*\])|(\/\*[\s\S]*?\*\/|--.*$)/gm,
      (
        match: string,
        s1: string | undefined,
        s2: string | undefined,
        s3: string | undefined,
        s4: string | undefined,
        comment: string | undefined,
      ) => {
        if (comment !== undefined) return " ";
        if (s1 !== undefined || s2 !== undefined || s3 !== undefined || s4 !== undefined) return "";
        return match;
      },
    )
    .replace(/;/g, "")
    .trim();

  if (!strippedSql) {
    return {
      error: rollbackDomainError(
        "ROLLBACK_SQL_INVALID",
        `Rollback SQL contains only comments — no executable statements. SQL: "${rollbackSql}"`,
        rollbackSql,
      ),
    };
  }

  validateMigrationSql(rollbackSql);
  return { rollbackSql };
}

async function executeRollbackWithSavepoint(
  adapter: SqliteAdapter,
  migration: Record<string, unknown>,
  rollbackSql: string,
): Promise<Record<string, unknown> | RollbackDomainError> {
  const rawHash = rowString(migration, "migration_hash") || Date.now().toString();
  const safeHash =
    rawHash.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 64) || Date.now().toString();
  const savepointName = quoteSingleIdentifier(`mcp_rollback_${safeHash}`);
  try {
    await adapter.executeScript(`SAVEPOINT ${savepointName};`);
    try {
      await adapter.executeScript(rollbackSql);
      const updateResult = await adapter.executeQuery(
        `UPDATE "main"."${MIGRATIONS_TABLE}" SET status = 'rolled_back', rolled_back_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? RETURNING id, version, description, applied_at, applied_by, migration_hash, source_system, status, rolled_back_at`,
        [migration["id"]],
      );
      const record = updateResult.rows?.[0];
      await adapter.executeScript(`RELEASE SAVEPOINT ${savepointName};`);
      return {
        success: true,
        dryRun: false,
        rollbackSql,
        record: record ? toMigrationRecord(record) : undefined,
      };
    } catch (err) {
      try {
        await adapter.executeScript(`ROLLBACK TO SAVEPOINT ${savepointName};`);
        await adapter.executeScript(`RELEASE SAVEPOINT ${savepointName};`);
      } catch {
        // Savepoint may already be destroyed if statement triggered transaction-level rollback
      }
      throw err;
    }
  } catch (execError) {
    const structured = formatHandlerError(execError);
    return rollbackDomainError(
      "ROLLBACK_EXECUTION_FAILED",
      `Rollback execution failed: ${structured.error}`,
    );
  }
}

async function handleMigrationRollback(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const releaseLock = await migrationMutex.acquire();
  try {
    // [INVARIANT] Gate Code Mode alias/container/string-number/string-boolean coercions
    // behind context.isCodeMode === true so Direct MCP validates literal inputs strictly.
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? MigrationRollbackCodeModeValidationSchema.parse(params)
      : MigrationRollbackValidationSchema.parse(params);

    if (context.readonly === true && input.dryRun !== true) {
      return createReadonlyViolationResponse("migrationRollback");
    }

    if (!(await isMigrationTableInitialized(adapter))) {
      return rollbackDomainError(
        "MIGRATION_NOT_INITIALIZED",
        "Migration tracking not initialized. Run sqlite_migration_init (or sqlite.migration.migrationInit) first.",
      );
    }

    const found = await findMigrationForRollback(adapter, input);
    if ("error" in found) {
      return found.error;
    }
    const { migration } = found;

    const currentStatus = normalizeMigrationStatus(rowString(migration, "status"));
    if (currentStatus === "rolled_back") {
      return rollbackDomainError(
        "ALREADY_ROLLED_BACK",
        `Migration '${rowString(migration, "version")}' (id=${String(migration["id"])}) is already rolled back`,
      );
    }

    // Recorded-only migrations were never executed, and failed migrations were rolled back automatically — skip rollback SQL execution
    if (currentStatus === "recorded" || currentStatus === "failed") {
      return await markNonExecutedMigrationRolledBack(
        adapter,
        migration,
        currentStatus,
        input.dryRun,
      );
    }

    const sqlRes = resolveExecutableRollbackSql(migration);
    if ("error" in sqlRes) {
      return sqlRes.error;
    }

    if (input.dryRun) {
      return {
        success: true,
        dryRun: true,
        rollbackSql: sqlRes.rollbackSql,
      };
    }

    return await executeRollbackWithSavepoint(adapter, migration, sqlRes.rollbackSql);
  } catch (error: unknown) {
    return formatHandlerError(error);
  } finally {
    releaseLock();
  }
}

export function createMigrationRollbackTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_migration_rollback",
    description:
      "Roll back a migration by ID or version. Requires that rollback SQL was recorded with the migration. Supports dry-run mode to preview the rollback SQL without executing.",
    group: "migration",
    inputSchema: MigrationRollbackSchema,
    outputSchema: MigrationRollbackOutputSchema,
    requiredScopes: ["admin"],
    annotations: write("Migration Rollback"),
    handler: (params: unknown, context: RequestContext) =>
      handleMigrationRollback(adapter, params, context),
  };
}
