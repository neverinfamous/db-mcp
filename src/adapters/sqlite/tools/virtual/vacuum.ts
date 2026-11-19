/**
 * Database Vacuum and Virtual Module Availability Helpers
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  buildProgressContext,
  sendProgress,
} from "../../../../utils/progress-utils.js";
import {
  VacuumCodeModeValidationSchema,
  VacuumOutputSchema,
  VacuumSchema,
  VacuumValidationSchema,
  type VacuumInput,
} from "../../schemas/admin.js";
import { validateAdminSchemaIdentifier } from "../admin/helpers.js";

/**
 * Vacuum database
 */
export function createVacuumTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vacuum",
    description:
      "Rebuild the database to reclaim space and optimize structure.",
    group: "admin",
    inputSchema: VacuumSchema,
    outputSchema: VacuumOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("Vacuum Database"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input: VacuumInput;
      let normalizedSchema: string | undefined;
      try {
        // [INVARIANT] Gate Code Mode container/coercion/blank-override heuristics
        // behind context.isCodeMode === true so direct MCP calls validate literally.
        input = isCodeMode
          ? VacuumCodeModeValidationSchema.parse(params)
          : VacuumValidationSchema.parse(params);
        if (input.schema !== undefined) {
          normalizedSchema = validateAdminSchemaIdentifier(input.schema);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
      const progress = buildProgressContext(context);

      if (normalizedSchema?.toLowerCase() === "temp") {
        return formatHandlerError(
          new ValidationError(
            "Cannot vacuum the temp database.",
            "VALIDATION_ERROR",
            {
              suggestion:
                "Vacuum the main database or an attached database instead.",
            },
          ),
        );
      }

      // Phase 1: Starting vacuum
      await sendProgress(progress, 1, 2, "Starting vacuum operation...");

      const targetSchema =
        normalizedSchema !== undefined
          ? quoteSingleIdentifier(normalizedSchema)
          : "";
      const sql = targetSchema ? `VACUUM ${targetSchema}` : "VACUUM";

      try {
        const start = Date.now();

        let before: number | undefined;
        let after: number | undefined;
        let saved: number | undefined;

        try {
          const pageCountQuery = targetSchema
            ? `PRAGMA ${targetSchema}.page_count`
            : "PRAGMA page_count";
          const pageSizeQuery = targetSchema
            ? `PRAGMA ${targetSchema}.page_size`
            : "PRAGMA page_size";
          const pageCountRes1 = await adapter.executeReadQuery(pageCountQuery);
          const pageSizeRes = await adapter.executeReadQuery(pageSizeQuery);
          const pc1 = Number(pageCountRes1?.rows?.[0]?.["page_count"]);
          const ps = Number(pageSizeRes?.rows?.[0]?.["page_size"]);
          if (!isNaN(pc1) && !isNaN(ps)) {
            before = pc1 * ps;
          }
        } catch {
          // Ignore
        }

        if (typeof adapter.executeWriteQuery === "function") {
          await adapter.executeWriteQuery(sql);
        } else {
          await adapter.executeQuery(sql);
        }

        if (input.analyze) {
          const targetForAnalyze = targetSchema || '"main"';
          const analyzeSql = `ANALYZE ${targetForAnalyze}`;
          if (typeof adapter.executeWriteQuery === "function") {
            await adapter.executeWriteQuery(analyzeSql);
          } else {
            await adapter.executeQuery(analyzeSql);
          }
        }

        const duration = Date.now() - start;

        try {
          if (before !== undefined) {
            const pageCountQuery2 = targetSchema
              ? `PRAGMA ${targetSchema}.page_count`
              : "PRAGMA page_count";
            const pageSizeQuery2 = targetSchema
              ? `PRAGMA ${targetSchema}.page_size`
              : "PRAGMA page_size";
            const pageCountRes2 =
              await adapter.executeReadQuery(pageCountQuery2);
            const pageSizeRes2 = await adapter.executeReadQuery(pageSizeQuery2);
            const pc2 = Number(pageCountRes2?.rows?.[0]?.["page_count"]);
            const ps2 = Number(pageSizeRes2?.rows?.[0]?.["page_size"]);
            if (!isNaN(pc2) && !isNaN(ps2)) {
              after = pc2 * ps2;
              saved = before - after;
            }
          }
        } catch {
          // Ignore
        }

        // Phase 2: Complete
        await sendProgress(progress, 2, 2, "Vacuum complete");

        return {
          success: true,
          message: input.analyze
            ? "Database vacuumed and analyzed"
            : "Database vacuumed",
          durationMs: duration,
          ...(before !== undefined && after !== undefined && saved !== undefined
            ? {
                sizeChange: {
                  before,
                  after,
                  saved,
                },
              }
            : {}),
        };
      } catch (error: unknown) {
        if (
          normalizedSchema !== undefined &&
          error instanceof Error &&
          /unknown database/i.test(error.message)
        ) {
          return formatHandlerError(
            new ResourceNotFoundError(error.message, "DATABASE_NOT_FOUND", {
              resourceType: "database",
              resourceName: normalizedSchema,
              suggestion:
                "Verify the attached database name exists using PRAGMA database_list.",
            }),
          );
        }
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Check if a module is available
 */
export async function isModuleAvailable(
  adapter: SqliteAdapter,
  moduleName: string,
): Promise<boolean> {
  try {
    const result = await adapter.executeQuery(
      `SELECT name FROM pragma_module_list WHERE name = '${moduleName}'`,
    );
    return (result.rows?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * Check if any CSV module is available (standard csv or sqlite-xsv variant)
 */
export async function isCsvModuleAvailable(
  adapter: SqliteAdapter,
): Promise<{ available: boolean; variant: "csv" | "xsv" | null }> {
  // Check for standard csv module
  if (await isModuleAvailable(adapter, "csv")) {
    return { available: true, variant: "csv" };
  }
  // Check for sqlite-xsv module (registers as xsv_reader)
  if (await isModuleAvailable(adapter, "xsv_reader")) {
    return { available: true, variant: "xsv" };
  }
  // Check for xsv (alternative name)
  if (await isModuleAvailable(adapter, "xsv")) {
    return { available: true, variant: "xsv" };
  }
  return { available: false, variant: null };
}
