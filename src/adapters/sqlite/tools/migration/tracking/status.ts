import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import {
  MigrationStatusSchema,
  MigrationStatusValidationSchema,
  MigrationStatusCodeModeValidationSchema,
  MigrationStatusOutputSchema,
} from "../../../schemas/migration.js";
import {
  MIGRATIONS_TABLE,
  isMigrationTableInitialized,
  normalizeMigrationStatus,
} from "../helpers.js";
import { rowString, rowStringOrNull } from "../../../../../utils/row-accessors.js";

export function createMigrationStatusTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_migration_status",
    description:
      "Get a summary of migration tracking state \u2014 latest version, counts by status, and unique source systems.",
    group: "migration",
    inputSchema: MigrationStatusSchema,
    outputSchema: MigrationStatusOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Migration Status"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        // [INVARIANT] Gate Code Mode container unwrapping behind
        // context.isCodeMode === true so Direct MCP validates literal plain objects strictly.
        const isCodeMode = context.isCodeMode === true;
        if (isCodeMode) {
          MigrationStatusCodeModeValidationSchema.parse(params);
        } else {
          MigrationStatusValidationSchema.parse(params);
        }
        const initialized = await isMigrationTableInitialized(adapter);

        if (!initialized) {
          return {
            success: true,
            initialized: false,
            latestVersion: null,
            latestAppliedAt: null,
            counts: {
              total: 0,
              applied: 0,
              recorded: 0,
              rolledBack: 0,
              failed: 0,
            },
            sourceSystems: [],
          };
        }

        const latestResult = await adapter.executeReadQuery(
          `SELECT version, applied_at FROM "main"."${MIGRATIONS_TABLE}" WHERE lower(trim(status, ' ' || char(9) || char(10) || char(13))) IN ('applied', 'recorded') ORDER BY COALESCE(julianday(applied_at), -1) DESC, applied_at DESC, id DESC LIMIT 1`,
        );
        const latest = latestResult.rows?.[0];

        const countsResult = await adapter.executeReadQuery(
          `SELECT status, COUNT(*) as cnt FROM "main"."${MIGRATIONS_TABLE}" GROUP BY status`,
        );
        const counts = {
          total: 0,
          applied: 0,
          recorded: 0,
          rolledBack: 0,
          failed: 0,
        };
        for (const row of countsResult.rows ?? []) {
          const status = normalizeMigrationStatus(rowString(row, "status"));
          const cnt = Number(row["cnt"]);
          counts.total += cnt;
          if (status === "applied") counts.applied += cnt;
          else if (status === "recorded") counts.recorded += cnt;
          else if (status === "rolled_back") {
            counts.rolledBack += cnt;
          } else if (status === "failed") counts.failed += cnt;
        }

        const systemsResult = await adapter.executeReadQuery(
          `SELECT DISTINCT trim(source_system, ' ' || char(9) || char(10) || char(13)) AS trimmed_source FROM "main"."${MIGRATIONS_TABLE}" WHERE source_system IS NOT NULL AND trim(source_system, ' ' || char(9) || char(10) || char(13)) != '' ORDER BY trimmed_source LIMIT 50`,
        );
        const sourceSystems = (systemsResult.rows ?? []).map(
          (r) => rowString(r, "trimmed_source"),
        );

        return {
          success: true,
          initialized: true,
          latestVersion: latest ? rowStringOrNull(latest, "version") : null,
          latestAppliedAt: latest ? rowStringOrNull(latest, "applied_at") : null,
          counts,
          sourceSystems,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
