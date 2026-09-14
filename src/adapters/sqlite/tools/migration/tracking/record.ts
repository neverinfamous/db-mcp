import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { write } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import {
  MigrationRecordSchema,
  MigrationRecordValidationSchema,
  MigrationRecordOutputSchema,
} from "../../../schemas/migration.js";
import {
  MIGRATIONS_TABLE,
  hashMigration,
  isMigrationTableInitialized,
  toMigrationRecord,
  validateMigrationSql,
} from "../helpers.js";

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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = MigrationRecordValidationSchema.parse(params);

        if (!(await isMigrationTableInitialized(adapter))) {
          return {
            success: false,
            error:
              "Migration tracking not initialized. Run sqlite_migration_init first.",
            code: "MIGRATION_NOT_INITIALIZED",
            category: "domain",
            recoverable: false,
          };
        }

        const actualSql = input.migrationSql ?? input.sql ?? "";
        validateMigrationSql(actualSql);
        if (input.rollbackSql) {
          validateMigrationSql(input.rollbackSql);
        }
        const hash = hashMigration(actualSql);

        const dupCheck = await adapter.executeReadQuery(
          `SELECT id, version FROM "${MIGRATIONS_TABLE}" WHERE migration_hash = ?`,
          [hash],
        );
        if ((dupCheck.rows?.length ?? 0) > 0) {
          const existing = dupCheck.rows?.[0];
          return {
            success: false,
            error: `Duplicate migration: SQL matches existing migration #${String(existing?.["id"])} (version: ${String(existing?.["version"])})`,
            code: "DUPLICATE_MIGRATION",
            category: "domain",
            recoverable: false,
          };
        }

        // Block duplicate version names to prevent rollback ambiguity
        const versionCheck = await adapter.executeReadQuery(
          `SELECT id, status FROM "${MIGRATIONS_TABLE}" WHERE version = ?`,
          [input.version],
        );
        if ((versionCheck.rows?.length ?? 0) > 0) {
          const existing = versionCheck.rows?.[0];
          return {
            success: false,
            error: `Duplicate version: '${input.version}' already exists (id=${String(existing?.["id"])}, status=${String(existing?.["status"])}). Use a unique version identifier.`,
            code: "DUPLICATE_VERSION",
            category: "domain",
            recoverable: false,
          };
        }

        const formattedAppliedAt = input.appliedAt ? new Date(input.appliedAt).toISOString() : undefined;
        try {
          await adapter.executeQuery(
            `INSERT INTO "${MIGRATIONS_TABLE}" (version, description, migration_sql, rollback_sql, migration_hash, source_system, applied_by, status${formattedAppliedAt ? ", applied_at" : ""})
             VALUES (?, ?, ?, ?, ?, ?, ?, 'recorded'${formattedAppliedAt ? ", datetime(?)" : ""})`,
            [
              input.version,
              input.description ?? null,
              actualSql,
              input.rollbackSql ?? null,
              hash,
              input.sourceSystem ?? "manual",
              input.appliedBy ?? null,
              ...(formattedAppliedAt ? [formattedAppliedAt] : []),
            ],
          );
        } catch (err: unknown) {
          const insertError = err as Error;
          const errMsg = typeof insertError?.message === 'string' ? insertError.message : "";
          if (errMsg.includes("UNIQUE constraint failed")) {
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
          throw err;
        }

        const result = await adapter.executeReadQuery(
          `SELECT id, version, description, applied_at, applied_by, migration_hash, source_system, status, rolled_back_at
           FROM "${MIGRATIONS_TABLE}" WHERE version = ?`,
          [input.version],
        );
        const record = result.rows?.[0];

        return {
          success: true,
          record: record ? toMigrationRecord(record) : undefined,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
