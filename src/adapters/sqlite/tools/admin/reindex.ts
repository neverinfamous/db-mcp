/**
 * REINDEX Tool
 *
 * Rebuild indexes to fix corruption or update after collation changes.
 * Supports targeting specific indexes, tables, or the entire database.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import { assertWriteAllowedInContext } from "../../../../codemode/readonly-context.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  ReindexCodeModeValidationSchema,
  ReindexOutputSchema,
  ReindexSchema,
  ReindexValidationSchema,
} from "../../schemas/admin.js";
import {
  enrichAdminResourceError,
  resolveAdminTarget,
  validateAdminSchemaIdentifier,
} from "./helpers.js";

async function resolveReindexTargetSql(
  adapter: SqliteAdapter,
  target: string | undefined,
  schema: string | undefined,
  isCodeMode: boolean,
): Promise<{
  sql: string;
  displayTarget: string | undefined;
  resolvedTargetInput: string | undefined;
}> {
  if (schema !== undefined && !target) {
    try {
      validateAdminSchemaIdentifier(schema);
    } catch (e: unknown) {
      throw new ValidationError(
        e instanceof Error ? e.message : String(e),
        "VALIDATION_ERROR",
        { suggestion: "Specify a valid schema name" },
      );
    }
    throw new ValidationError(
      "Target table or index name is required when 'schema' is specified. Omit both 'target' and 'schema' to reindex all databases.",
      "VALIDATION_ERROR",
      {
        suggestion:
          "Specify a target table or index name, or call sqlite_reindex({}) to reindex everything.",
      },
    );
  }

  if (!target) {
    return { sql: "REINDEX", displayTarget: target, resolvedTargetInput: target };
  }

  let targetSchema: string | undefined;
  let actualTarget: string;
  let displayTarget: string;
  let resolvedTargetInput: string;
  try {
    const resolved = await resolveAdminTarget(adapter, target, schema, isCodeMode);
    targetSchema = resolved.targetSchema;
    actualTarget = resolved.actualTarget;
    displayTarget = resolved.displayTarget;
    resolvedTargetInput = resolved.resolvedTargetInput;
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new ValidationError(msg, "VALIDATION_ERROR", {
      suggestion: msg.toLowerCase().includes("schema")
        ? "Specify a valid schema name"
        : "Specify a valid table or index name",
    });
  }

  const quotedTarget = targetSchema
    ? `${quoteSingleIdentifier(targetSchema)}.${quoteSingleIdentifier(actualTarget)}`
    : quoteSingleIdentifier(actualTarget);
  return { sql: `REINDEX ${quotedTarget}`, displayTarget, resolvedTargetInput };
}

async function handleReindex(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let resolvedTargetInput: string | undefined;
  try {
    // [INVARIANT] Gate Code Mode container/swapping/snake_case/blank-canonical
    // heuristics behind context.isCodeMode === true so direct MCP calls
    // validate literally.
    const input = isCodeMode
      ? ReindexCodeModeValidationSchema.parse(params)
      : ReindexValidationSchema.parse(params);
    assertWriteAllowedInContext("sqlite_reindex", context.readonly);
    resolvedTargetInput = input.target;
    const start = Date.now();

    const resolved = await resolveReindexTargetSql(
      adapter,
      input.target,
      input.schema,
      isCodeMode,
    );
    resolvedTargetInput = resolved.resolvedTargetInput;

    await adapter.executeQuery(resolved.sql);
    const durationMs = Date.now() - start;

    return {
      success: true,
      message: resolved.displayTarget
        ? `Reindexed '${resolved.displayTarget}' successfully`
        : "Reindexed entire database successfully",
      sql: resolved.sql,
      durationMs,
    };
  } catch (error: unknown) {
    const response = formatHandlerError(error);
    enrichAdminResourceError(response, params, resolvedTargetInput);
    return { ...response, sql: "" };
  }
}

export function createReindexTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_reindex",
    description:
      "Rebuild indexes to fix corruption or update after collation changes. Targets a specific index, all indexes on a table, or all indexes in the database. Use after sqlite_integrity_check reports index issues.",
    group: "admin",
    inputSchema: ReindexSchema,
    outputSchema: ReindexOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("Reindex"),
    handler: (params: unknown, context: RequestContext): Promise<unknown> =>
      handleReindex(adapter, params, context),
  };
}
