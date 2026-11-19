import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { write } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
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
import { rowString, rowStringOrNull } from "../../../../../utils/row-accessors.js";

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
    handler: async (params: unknown, context: RequestContext) => {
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
          return {
            success: false,
            error:
              "Migration tracking not initialized. Run sqlite_migration_init (or sqlite.migration.migrationInit) first.",
            code: "MIGRATION_NOT_INITIALIZED",
          category: "domain",
          recoverable: false,
          };
        }

        let query: string;
        let queryParams: unknown[];
        if (input.id !== undefined) {
          query = `SELECT * FROM "main"."${MIGRATIONS_TABLE}" WHERE id = ?`;
          queryParams = [input.id];
        } else {
          query = `SELECT * FROM "main"."${MIGRATIONS_TABLE}" WHERE version = ? ORDER BY id DESC LIMIT 1`;
          queryParams = [input.version];
        }

        const result = await adapter.executeReadQuery(query, queryParams);
        if ((result.rows?.length ?? 0) === 0) {
          return {
            success: false,
            error: `Migration not found: ${input.id !== undefined ? `id=${input.id}` : `version=${input.version}`}`,
            code: "MIGRATION_NOT_FOUND",
          category: "domain",
          recoverable: false,
          };
        }

        const migration = result.rows?.[0];
        if (!migration) {
          return {
            success: false,
            error: "Migration record not found",
            code: "MIGRATION_NOT_FOUND",
          category: "domain",
          recoverable: false,
          };
        }

        if (input.id !== undefined && input.version !== undefined) {
          if (rowString(migration, "version") !== input.version) {
            return {
              success: false,
              error: `Migration mismatch: record with id=${input.id} has version '${rowString(migration, "version")}', but requested version was '${input.version}'`,
              code: "MIGRATION_MISMATCH",
              category: "domain",
              recoverable: false,
            };
          }
        }

        const currentStatus = normalizeMigrationStatus(
          rowString(migration, "status"),
        );
        if (currentStatus === "rolled_back") {
          return {
            success: false,
            error: `Migration '${rowString(migration, "version")}' (id=${String(migration["id"])}) is already rolled back`,
            code: "ALREADY_ROLLED_BACK",
          category: "domain",
          recoverable: false,
          };
        }

        // Recorded-only migrations were never executed, and failed migrations were rolled back automatically — skip rollback SQL execution
        if (currentStatus === "recorded" || currentStatus === "failed") {
          if (input.dryRun) {
            return {
              success: true,
              dryRun: true,
              rollbackSql: null,
              warning:
                `Migration was ${currentStatus} — would be marked as rolled_back without executing rollback SQL`,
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
            warning:
              `Migration was ${currentStatus} — marked as rolled_back without executing rollback SQL`,
            record: record ? toMigrationRecord(record) : undefined,
          };
        }

        const rollbackSql = rowStringOrNull(migration, "rollback_sql");

        if (!rollbackSql) {
          return {
            success: false,
            rollbackSql: null,
            error: `No rollback SQL recorded for migration '${rowString(migration, "version")}' (id=${String(migration["id"])})`,
            code: "ROLLBACK_SQL_MISSING",
          category: "domain",
          recoverable: false,
          };
        }

        // Check if rollback SQL contains executable statements (not just comments/whitespace/semicolons)
        const strippedSql = rollbackSql.replace(
          /('(?:[^']|'')*')|("(?:[^"]|"")*")|(`(?:[^`]|``)*`)|(\[[^\]]*\])|(\/\*[\s\S]*?\*\/|--.*$)/gm,
          (match, s1, s2, s3, s4, comment) => {
            if (comment !== undefined) return " ";
            if (s1 !== undefined || s2 !== undefined || s3 !== undefined || s4 !== undefined) return "";
            return match;
          }
        ).replace(/;/g, "").trim();

        if (!strippedSql) {
          return {
            success: false,
            rollbackSql,
            error: `Rollback SQL contains only comments — no executable statements. SQL: "${rollbackSql}"`,
            code: "ROLLBACK_SQL_INVALID",
          category: "domain",
          recoverable: false,
          };
        }

        validateMigrationSql(rollbackSql);

        if (input.dryRun) {
          return {
            success: true,
            dryRun: true,
            rollbackSql,
          };
        }

        const hash = rowString(migration, "migration_hash") || Date.now().toString();
        let record;
        try {
          await adapter.executeScript(`SAVEPOINT "mcp_rollback_${hash}";`);
          try {
            await adapter.executeScript(rollbackSql);
            
            const updateResult = await adapter.executeQuery(
              `UPDATE "main"."${MIGRATIONS_TABLE}" SET status = 'rolled_back', rolled_back_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? RETURNING id, version, description, applied_at, applied_by, migration_hash, source_system, status, rolled_back_at`,
              [migration["id"]],
            );
            record = updateResult.rows?.[0];
            
            await adapter.executeScript(`RELEASE SAVEPOINT "mcp_rollback_${hash}";`);
          } catch (err) {
            try {
              await adapter.executeScript(`ROLLBACK TO SAVEPOINT "mcp_rollback_${hash}";`);
              await adapter.executeScript(`RELEASE SAVEPOINT "mcp_rollback_${hash}";`);
            } catch {
              // Savepoint may already be destroyed if statement triggered transaction-level rollback
            }
            throw err;
          }
        } catch (execError) {
          const structured = formatHandlerError(execError);
          return {
            success: false,
            error: `Rollback execution failed: ${structured.error}`,
            code: "ROLLBACK_EXECUTION_FAILED",
            category: "domain",
            recoverable: false,
          };
        }

        return {
          success: true,
          dryRun: false,
          rollbackSql,
          record: record ? toMigrationRecord(record) : undefined,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      } finally {
        releaseLock();
      }
    },
  };
}
