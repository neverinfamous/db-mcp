import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { formatHandlerError, ConfigurationError } from "../../../../../utils/errors/index.js";
import {
  MigrationHistorySchema,
  MigrationHistoryValidationSchema,
  MigrationHistoryCodeModeValidationSchema,
  MigrationHistoryOutputSchema,
  type MigrationHistoryValidationInput,
} from "../../../schemas/migration.js";
import {
  MIGRATIONS_TABLE,
  isMigrationTableInitialized,
  toMigrationRecord,
} from "../helpers.js";

function buildHistoryWhereClause(input: MigrationHistoryValidationInput): {
  baseWhere: string;
  queryParams: unknown[];
} {
  const queryParams: unknown[] = [];
  const conditions: string[] = [];

  if (input.status !== undefined) {
    if (input.status === "rolled_back") {
      conditions.push(
        "lower(trim(status, ' ' || char(9) || char(10) || char(13))) IN ('rolled_back', 'rolledback', 'rolled-back', 'rolled back')",
      );
    } else {
      conditions.push(
        "lower(trim(status, ' ' || char(9) || char(10) || char(13))) = ?",
      );
      queryParams.push(input.status);
    }
  }
  if (input.sourceSystem !== undefined) {
    conditions.push(
      "trim(source_system, ' ' || char(9) || char(10) || char(13)) = ?",
    );
    queryParams.push(input.sourceSystem.trim());
  }

  return {
    baseWhere: conditions.length > 0 ? ` WHERE ${conditions.join(" AND ")}` : "",
    queryParams,
  };
}

function formatHistoryRecords(
  rows: Record<string, unknown>[],
  compact: boolean,
): unknown[] {
  const outputRecords: unknown[] = [];
  for (const row of rows) {
    const rec = toMigrationRecord(row);
    if (compact) {
      // Compact mode omits migrationHash and sourceSystem
      outputRecords.push({
        id: rec.id,
        version: rec.version,
        description: rec.description,
        appliedAt: rec.appliedAt,
        appliedBy: rec.appliedBy,
        status: rec.status,
        rolledBackAt: rec.rolledBackAt,
      });
    } else {
      outputRecords.push(rec);
    }
  }
  return outputRecords;
}

async function handleMigrationHistory(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  try {
    // [INVARIANT] Gate Code Mode alias/container/string/BigInt coercions behind
    // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? MigrationHistoryCodeModeValidationSchema.parse(params)
      : MigrationHistoryValidationSchema.parse(params);
    if (!(await isMigrationTableInitialized(adapter))) {
      return formatHandlerError(
        new ConfigurationError(
          "Migration tracking not initialized. Run sqlite_migration_init (or sqlite.migration.migrationInit) first.",
          "MIGRATION_NOT_INITIALIZED",
          {
            suggestion:
              "Run sqlite_migration_init (or sqlite.migration.migrationInit) first.",
          },
        ),
      );
    }

    const limit = input.limit ?? 50;
    const offset = input.offset ?? 0;
    const { baseWhere, queryParams } = buildHistoryWhereClause(input);

    const countQuery = `SELECT COUNT(*) as cnt FROM "main"."${MIGRATIONS_TABLE}"${baseWhere}`;
    const query = `SELECT id, version, description, applied_at, applied_by, migration_hash, source_system, status, rolled_back_at FROM "main"."${MIGRATIONS_TABLE}"${baseWhere} ORDER BY id DESC LIMIT ? OFFSET ?`;
    const [countResult, result] = await Promise.all([
      adapter.executeReadQuery(countQuery, queryParams),
      adapter.executeReadQuery(query, [...queryParams, limit, offset]),
    ]);
    const rawCount = countResult.rows?.[0]?.["cnt"];
    const total =
      rawCount !== undefined && rawCount !== null ? Number(rawCount) : 0;

    return {
      success: true,
      records: formatHistoryRecords(result.rows ?? [], input.compact === true),
      total,
      limit,
      offset,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createMigrationHistoryTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_migration_history",
    description:
      "Query migration history with optional filters by status and source system. Supports pagination.",
    group: "migration",
    inputSchema: MigrationHistorySchema,
    outputSchema: MigrationHistoryOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Migration History"),
    handler: (params: unknown, context: RequestContext) =>
      handleMigrationHistory(adapter, params, context),
  };
}
