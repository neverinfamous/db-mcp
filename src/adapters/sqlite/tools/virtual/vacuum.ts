/**
 * Database Vacuum and Virtual Module Availability Helpers
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import { assertWriteAllowedInContext } from "../../../../codemode/readonly-context.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
  type ErrorResponse,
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

async function queryDbByteSize(
  adapter: SqliteAdapter,
  targetSchema: string,
): Promise<number | undefined> {
  try {
    const pageCountQuery = targetSchema
      ? `PRAGMA ${targetSchema}.page_count`
      : "PRAGMA page_count";
    const pageSizeQuery = targetSchema
      ? `PRAGMA ${targetSchema}.page_size`
      : "PRAGMA page_size";
    const [pageCountRes, pageSizeRes] = await Promise.all([
      adapter.executeReadQuery(pageCountQuery),
      adapter.executeReadQuery(pageSizeQuery),
    ]);
    const pc = Number(pageCountRes?.rows?.[0]?.["page_count"]);
    const ps = Number(pageSizeRes?.rows?.[0]?.["page_size"]);
    return !isNaN(pc) && !isNaN(ps) ? pc * ps : undefined;
  } catch {
    return undefined;
  }
}

async function runWriteOrQuery(
  adapter: SqliteAdapter,
  sql: string,
): Promise<void> {
  if (typeof adapter.executeWriteQuery === "function") {
    await adapter.executeWriteQuery(sql);
  } else {
    await adapter.executeQuery(sql);
  }
}

function parseVacuumInput(
  params: unknown,
  isCodeMode: boolean,
): { input: VacuumInput; normalizedSchema: string | undefined } {
  // [INVARIANT] Gate Code Mode container/coercion/blank-override heuristics
  // behind context.isCodeMode === true so direct MCP calls validate literally.
  const input = isCodeMode
    ? VacuumCodeModeValidationSchema.parse(params)
    : VacuumValidationSchema.parse(params);
  const normalizedSchema =
    input.schema !== undefined
      ? validateAdminSchemaIdentifier(input.schema)
      : undefined;
  return { input, normalizedSchema };
}

function formatVacuumErrorResponse(
  error: unknown,
  normalizedSchema: string | undefined,
): ErrorResponse {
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

async function handleVacuum(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: VacuumInput;
  let normalizedSchema: string | undefined;
  try {
    ({ input, normalizedSchema } = parseVacuumInput(params, isCodeMode));
    assertWriteAllowedInContext("sqlite_vacuum", context.readonly);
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

  await sendProgress(progress, 1, 2, "Starting vacuum operation...");

  const targetSchema =
    normalizedSchema !== undefined
      ? quoteSingleIdentifier(normalizedSchema)
      : "";
  const sql = targetSchema ? `VACUUM ${targetSchema}` : "VACUUM";

  try {
    const start = Date.now();
    const before = await queryDbByteSize(adapter, targetSchema);
    await runWriteOrQuery(adapter, sql);

    if (input.analyze) {
      const targetForAnalyze = targetSchema || '"main"';
      await runWriteOrQuery(adapter, `ANALYZE ${targetForAnalyze}`);
    }

    const duration = Date.now() - start;
    const after =
      before !== undefined
        ? await queryDbByteSize(adapter, targetSchema)
        : undefined;
    const saved =
      before !== undefined && after !== undefined ? before - after : undefined;

    await sendProgress(progress, 2, 2, "Vacuum complete");

    return {
      success: true,
      message: input.analyze
        ? "Database vacuumed and analyzed"
        : "Database vacuumed",
      durationMs: duration,
      ...(before !== undefined && after !== undefined && saved !== undefined
        ? { sizeChange: { before, after, saved } }
        : {}),
    };
  } catch (error: unknown) {
    return formatVacuumErrorResponse(error, normalizedSchema);
  }
}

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
    handler: (params: unknown, context: RequestContext) =>
      handleVacuum(adapter, params, context),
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
      "SELECT name FROM pragma_module_list WHERE name = ?",
      [moduleName],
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
