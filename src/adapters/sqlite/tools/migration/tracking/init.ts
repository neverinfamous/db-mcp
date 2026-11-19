import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { idempotent } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import {
  MigrationInitSchema,
  MigrationInitValidationSchema,
  MigrationInitCodeModeValidationSchema,
  MigrationInitOutputSchema,
} from "../../../schemas/migration.js";
import { MIGRATIONS_TABLE, isMigrationTableInitialized, migrationMutex } from "../helpers.js";

export function createMigrationInitTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_migration_init",
    description:
      "Initialize the migration tracking system by creating the _mcp_migrations table. Safe to call multiple times \u2014 idempotent.",
    group: "migration",
    inputSchema: MigrationInitSchema,
    outputSchema: MigrationInitOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("Migration Init"),
    handler: async (params: unknown, context: RequestContext) => {
      const releaseLock = await migrationMutex.acquire();
      try {
        // [INVARIANT] Gate Code Mode container unwrapping behind
        // context.isCodeMode === true so Direct MCP validates literal plain objects strictly.
        const isCodeMode = context.isCodeMode === true;
        if (isCodeMode) {
          MigrationInitCodeModeValidationSchema.parse(params);
        } else {
          MigrationInitValidationSchema.parse(params);
        }
        const exists = await isMigrationTableInitialized(adapter);

        if (!exists) {
          await adapter.executeQuery(
            `CREATE TABLE IF NOT EXISTS "main"."${MIGRATIONS_TABLE}" (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              version TEXT NOT NULL UNIQUE,
              description TEXT,
              migration_sql TEXT NOT NULL,
              rollback_sql TEXT,
              migration_hash TEXT NOT NULL UNIQUE,
              source_system TEXT DEFAULT 'manual',
              applied_by TEXT,
              applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
              status TEXT NOT NULL DEFAULT 'applied',
              rolled_back_at TEXT
            ) STRICT`,
          );

          return {
            success: true,
            tableCreated: true,
            tableName: MIGRATIONS_TABLE,
            existingRecords: 0,
          };
        }

        const countResult = await adapter.executeReadQuery(
          `SELECT COUNT(*) as cnt FROM "main"."${MIGRATIONS_TABLE}"`,
        );
        const count = countResult.rows?.[0]?.["cnt"] != null 
          ? Number(countResult.rows[0]["cnt"]) 
          : 0;

        return {
          success: true,
          tableCreated: false,
          tableName: MIGRATIONS_TABLE,
          existingRecords: count,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      } finally {
        releaseLock();
      }
    },
  };
}
