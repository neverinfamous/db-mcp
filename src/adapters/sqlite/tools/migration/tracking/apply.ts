import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { write } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import {
  MigrationApplySchema,
  MigrationApplyValidationSchema,
  MigrationApplyCodeModeValidationSchema,
  MigrationApplyOutputSchema,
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
import {
  sendProgress,
  buildProgressContext,
} from "../../../../../utils/progress-utils.js";

export function createMigrationApplyTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_migration_apply",
    description:
      "Execute migration SQL and record it atomically. If the SQL fails, partial changes are rolled back and a tracking record is created with status 'failed'. Uses SHA-256 hashing for dedup.",
    group: "migration",
    inputSchema: MigrationApplySchema,
    outputSchema: MigrationApplyOutputSchema,
    requiredScopes: ["admin"],
    annotations: write("Migration Apply"),
    handler: async (params: unknown, context: RequestContext) => {
      const releaseLock = await migrationMutex.acquire();
      try {
        // [INVARIANT] Gate Code Mode alias/container/Date/null-sql coercions behind
        // context.isCodeMode === true so Direct MCP validates literal inputs strictly.
        const isCodeMode = context.isCodeMode === true;
        const input = isCodeMode
          ? MigrationApplyCodeModeValidationSchema.parse(params)
          : MigrationApplyValidationSchema.parse(params);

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

        const actualSql =
          (input.migrationSql?.trim() ? input.migrationSql : input.sql) ??
          input.migrationSql ??
          "";
        validateMigrationSql(actualSql);
        if (input.rollbackSql !== undefined && input.rollbackSql !== null) {
          validateMigrationSql(input.rollbackSql);
        }
        const hash = hashMigration(actualSql);

        const dupCheck = await adapter.executeReadQuery(
          `SELECT id, version, status FROM "main"."${MIGRATIONS_TABLE}" WHERE migration_hash = ?`,
          [hash],
        );
        if ((dupCheck.rows?.length ?? 0) > 0) {
          const existing = dupCheck.rows?.[0];
          
          // Allow retrying the exact same version if it's failed, recorded, or rolled_back
          if (existing && rowString(existing, "version") !== input.version) {
             return {
               success: false,
               error: `Duplicate migration: SQL matches existing migration #${String(existing["id"])} (version: ${rowString(existing, "version")}, status: ${rowString(existing, "status")}). Use the existing version identifier.`,
               code: "DUPLICATE_MIGRATION",
               category: "domain",
               recoverable: false,
             };
          }
          
          if (normalizeMigrationRowStatus(existing) === "applied") {
             return {
               success: false,
               error: `Duplicate migration: SQL matches existing applied migration #${String(existing?.["id"])} (version: ${existing !== undefined ? rowString(existing, "version") : "unknown"})`,
               code: "DUPLICATE_MIGRATION",
               category: "domain",
               recoverable: false,
             };
          }
        }

        // Block duplicate version names to prevent rollback ambiguity, UNLESS it's just 'recorded', 'failed', or 'rolled_back'
        const versionCheck = await adapter.executeReadQuery(
          `SELECT id, status FROM "main"."${MIGRATIONS_TABLE}" WHERE version = ?`,
          [input.version],
        );
        let existingId: number | undefined = undefined;

        if ((versionCheck.rows?.length ?? 0) > 0) {
          const existing = versionCheck.rows?.[0];
          if (normalizeMigrationRowStatus(existing) === "applied") {
            return {
              success: false,
              error: `Duplicate version: '${input.version}' already exists (id=${String(existing?.["id"])}, status=${existing !== undefined ? rowString(existing, "status") : "unknown"}). Use a unique version identifier.`,
              code: "DUPLICATE_VERSION",
            category: "domain",
            recoverable: false,
            };
          }
          existingId = existing ? rowNumber(existing, "id", 0) : undefined;
        }

        const formattedAppliedAt =
          input.appliedAt !== undefined && input.appliedAt !== null
            ? new Date(input.appliedAt.trim()).toISOString()
            : undefined;
        const trimmedSource =
          input.sourceSystem !== undefined && input.sourceSystem !== null
            ? input.sourceSystem.trim()
            : "";
        const normalizedSourceSystem =
          trimmedSource !== "" ? trimmedSource : undefined;
        
        try {
          const progress = buildProgressContext(context);
          await sendProgress(
            progress,
            1,
            2,
            `Applying migration ${input.version}...`,
          );
          
          await adapter.executeScript(`SAVEPOINT "mcp_migration_${hash}";`);
          try {
            await adapter.executeScript(actualSql);
            
            if (existingId !== undefined) {
              await adapter.executeQuery(
                `UPDATE "main"."${MIGRATIONS_TABLE}" SET description = CASE WHEN ? THEN ? ELSE description END, migration_sql = ?, rollback_sql = CASE WHEN ? THEN ? ELSE rollback_sql END, migration_hash = ?, source_system = COALESCE(?, source_system), applied_by = CASE WHEN ? THEN ? ELSE applied_by END, status = 'applied', applied_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), rolled_back_at = NULL WHERE id = ?`,
                [
                  input.description !== undefined ? 1 : 0,
                  input.description ?? null,
                  actualSql,
                  input.rollbackSql !== undefined ? 1 : 0,
                  input.rollbackSql || null,
                  hash,
                  normalizedSourceSystem ?? null,
                  input.appliedBy !== undefined ? 1 : 0,
                  input.appliedBy ?? null,
                  formattedAppliedAt ?? null,
                  existingId,
                ],
              );
            } else {
              await adapter.executeQuery(
                `INSERT INTO "main"."${MIGRATIONS_TABLE}" (version, description, migration_sql, rollback_sql, migration_hash, source_system, applied_by, status${formattedAppliedAt ? ", applied_at" : ""})
                 VALUES (?, ?, ?, ?, ?, ?, ?, 'applied'${formattedAppliedAt ? ", ?" : ""})`,
                [
                  input.version,
                  input.description ?? null,
                  actualSql,
                  input.rollbackSql || null,
                  hash,
                  normalizedSourceSystem ?? "agent",
                  input.appliedBy ?? null,
                  ...(formattedAppliedAt ? [formattedAppliedAt] : []),
                ],
              );
            }
            
            await adapter.executeScript(`RELEASE SAVEPOINT "mcp_migration_${hash}";`);
          } catch (err) {
            try {
              await adapter.executeScript(`ROLLBACK TO SAVEPOINT "mcp_migration_${hash}";`);
              await adapter.executeScript(`RELEASE SAVEPOINT "mcp_migration_${hash}";`);
            } catch {
              // Savepoint may already be destroyed if statement triggered transaction-level rollback
            }
            throw err;
          }
          
          await sendProgress(progress, 2, 2, `Migration applied successfully`);
        } catch (execError: unknown) {
          if (existingId !== undefined) {
            await adapter.executeQuery(
              `UPDATE "main"."${MIGRATIONS_TABLE}" SET description = CASE WHEN ? THEN ? ELSE description END, migration_sql = ?, rollback_sql = CASE WHEN ? THEN ? ELSE rollback_sql END, migration_hash = ?, source_system = COALESCE(?, source_system), applied_by = CASE WHEN ? THEN ? ELSE applied_by END, status = 'failed', applied_at = COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), rolled_back_at = NULL WHERE id = ?`,
              [
                input.description !== undefined ? 1 : 0,
                input.description ?? null,
                actualSql,
                input.rollbackSql !== undefined ? 1 : 0,
                input.rollbackSql || null,
                hash,
                normalizedSourceSystem ?? null,
                input.appliedBy !== undefined ? 1 : 0,
                input.appliedBy ?? null,
                formattedAppliedAt ?? null,
                existingId,
              ],
            );
          } else {
            try {
              await adapter.executeQuery(
                `INSERT INTO "main"."${MIGRATIONS_TABLE}" (version, description, migration_sql, rollback_sql, migration_hash, source_system, applied_by, status${formattedAppliedAt ? ", applied_at" : ""})
                 VALUES (?, ?, ?, ?, ?, ?, ?, 'failed'${formattedAppliedAt ? ", ?" : ""})`,
                [
                  input.version,
                  input.description ?? null,
                  actualSql,
                  input.rollbackSql || null,
                  hash,
                  normalizedSourceSystem ?? "agent",
                  input.appliedBy ?? null,
                  ...(formattedAppliedAt ? [formattedAppliedAt] : []),
                ],
              );
            } catch (err: unknown) {
               const errMsg = err instanceof Error ? err.message : String(err);
               // Ignore unique constraint errors on failure path, it failed anyway
               if (!errMsg.includes("UNIQUE constraint failed")) {
                  throw err;
               }
            }
          }
          
          const errMsg = execError instanceof Error ? execError.message : String(execError);
          if (errMsg.includes("UNIQUE constraint failed") && errMsg.includes(MIGRATIONS_TABLE)) {
            if (errMsg.includes("migration_hash")) {
              return {
                success: false,
                error: `Duplicate migration: SQL matches existing migration.`,
                code: "DUPLICATE_MIGRATION",
                category: "domain",
                recoverable: false,
              };
            }
            if (errMsg.includes("version")) {
              return {
                success: false,
                error: `Duplicate version: '${input.version}' already exists. Use a unique version identifier.`,
                code: "DUPLICATE_VERSION",
                category: "domain",
                recoverable: false,
              };
            }
          }
          
          const structured = formatHandlerError(execError);
          return {
            success: false,
            error: `Migration execution failed: ${structured.error}`,
            code: "MIGRATION_EXECUTION_FAILED",
            category: "domain",
            recoverable: false,
          };
        }

        const result = await adapter.executeReadQuery(
          `SELECT id, version, description, applied_at, applied_by, migration_hash, source_system, status, rolled_back_at
           FROM "main"."${MIGRATIONS_TABLE}" WHERE version = ?`,
          [input.version],
        );
        const record = result.rows?.[0];

        return {
          success: true,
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
