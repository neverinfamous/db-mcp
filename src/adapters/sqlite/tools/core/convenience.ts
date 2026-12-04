/**
 * SQLite Core Tools - Convenience Operations
 *
 * Implements simplified wrappers for common operations:
 * upsert, batch_insert, count, exists, truncate.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly, destructive } from "../../../../utils/annotations.js";
import { assertWriteAllowedInContext } from "../../../../codemode/readonly-context.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { ConflictError, ValidationError } from "../../../../utils/errors/classes.js";

import {
  COUNT_ALIAS_MAP,
  CountCodeModeValidationSchema,
  CountSchema,
  CountValidationSchema,
  EXISTS_ALIAS_MAP,
  ExistsCodeModeValidationSchema,
  ExistsSchema,
  ExistsValidationSchema,
  TRUNCATE_ALIAS_MAP,
  TruncateCodeModeValidationSchema,
  TruncateSchema,
  TruncateValidationSchema,
  WriteQueryOutputSchema,
  CountOutputSchema,
  ExistsOutputSchema,
  type TruncateDirectPostPreprocessSchema,
} from "../../schemas/core.js";
import type { z } from "zod";
import { resolveSwappedTableSchemaPair } from "../../schemas/core/upsert-and-batch-preprocess.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import { getDatabaseSchemas, isSpatialiteSystemTable } from "../schema/system-filters.js";
import { assertNotShadowTableTarget } from "../table-validation.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import {
  buildConvenienceWhereFilter,
  recoverDottedCountTarget,
} from "./convenience-columns.js";
import {
  isProtectedSystemTableRef,
  resolveCodeModeCountSchemaSwap,
  resolveCodeModeExistsSchemaSwap,
  resolveCountColumnExpr,
  type CountInput,
  type ExistsInput,
} from "./convenience-swap-helpers.js";

export * from "./convenience-columns.js";
export { createUpsertTool } from "./upsert.js";
export { createBatchInsertTool } from "./batch-insert.js";

type TruncateInput = z.infer<typeof TruncateDirectPostPreprocessSchema>;

async function handleCount(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  const queryParams: unknown[] = [];
  let input: CountInput;
  try {
    // [INVARIANT] Gate Code Mode container/swapped-schema/dotted-shorthand/scalar
    // coercions behind context.isCodeMode === true so Direct MCP validates literally.
    const candidateParams = isCodeMode
      ? await resolveSwappedTableSchemaPair(params, COUNT_ALIAS_MAP, () =>
          getDatabaseSchemas(adapter),
        )
      : params;
    input = isCodeMode
      ? CountCodeModeValidationSchema.parse(candidateParams)
      : CountValidationSchema.parse(candidateParams);
  } catch (error: unknown) {
    return { ...formatHandlerError(error) };
  }

  let validationError: ErrorResponse | null;
  try {
    validationError = await validateConvenienceTableExists(
      adapter,
      input.table,
      isCodeMode,
    );
    if (isCodeMode) {
      const swapRes = await resolveCodeModeCountSchemaSwap(
        adapter,
        input,
        validationError,
      );
      input = swapRes.input;
      validationError = swapRes.validationError;
    }
    if (isCodeMode && validationError?.code === "TABLE_NOT_FOUND") {
      const recoveredInput = await recoverDottedCountTarget(adapter, input);
      if (recoveredInput !== null) {
        input = recoveredInput;
        validationError = null;
      }
    }
  } catch (error: unknown) {
    return { ...formatHandlerError(error) };
  }
  if (validationError) return validationError;

  try {
    const target = await resolveConvenienceTableTarget(
      adapter,
      input.table,
      isCodeMode,
    );
    const column = await resolveCountColumnExpr(adapter, input, target, isCodeMode);
    if (input.distinct && (column === "*" || column === "1")) {
      throw new ValidationError(
        "A specific column must be provided when using distinct = true. COUNT(DISTINCT *) is not supported.",
      );
    }

    const distinctStr = input.distinct ? "DISTINCT " : "";
    let sql = `SELECT COUNT(${distinctStr}${column}) as count FROM ${target.safeTable}`;
    sql += await buildConvenienceWhereFilter(
      adapter,
      input.table,
      target,
      input.whereClause,
      input.conditions,
      queryParams,
      isCodeMode,
    );

    const result = await adapter.executeReadQuery(sql, queryParams);
    return {
      success: true,
      count: Number(result.rows?.[0]?.["count"] ?? 0),
      executionTimeMs: result.executionTimeMs,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Execute a count query
 */
export function createCountTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_count",
    description:
      "Count rows in a table, optionally filtered by a WHERE clause.",
    group: "core",
    inputSchema: CountSchema,
    outputSchema: CountOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Count Rows"),
    handler: (params: unknown, context: RequestContext) =>
      handleCount(adapter, params, context),
  };
}

async function handleExists(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  const queryParams: unknown[] = [];
  let input: ExistsInput;
  try {
    // [INVARIANT] Gate Code Mode container/swapped-schema/where-as-table
    // heuristics behind context.isCodeMode === true so Direct MCP validates literally.
    const candidateParams = isCodeMode
      ? await resolveSwappedTableSchemaPair(params, EXISTS_ALIAS_MAP, () =>
          getDatabaseSchemas(adapter),
        )
      : params;
    input = isCodeMode
      ? ExistsCodeModeValidationSchema.parse(candidateParams)
      : ExistsValidationSchema.parse(candidateParams);
  } catch (error: unknown) {
    return { ...formatHandlerError(error) };
  }

  let validationError: ErrorResponse | null;
  try {
    validationError = await validateConvenienceTableExists(
      adapter,
      input.table,
      isCodeMode,
    );
    if (isCodeMode) {
      const swapRes = await resolveCodeModeExistsSchemaSwap(
        adapter,
        input,
        validationError,
      );
      input = swapRes.input;
      validationError = swapRes.validationError;
    }
  } catch (error: unknown) {
    return { ...formatHandlerError(error) };
  }
  if (validationError) return validationError;

  try {
    const target = await resolveConvenienceTableTarget(
      adapter,
      input.table,
      isCodeMode,
    );
    let sql = `SELECT 1 FROM ${target.safeTable}`;
    sql += await buildConvenienceWhereFilter(
      adapter,
      input.table,
      target,
      input.whereClause,
      input.conditions,
      queryParams,
      isCodeMode,
    );
    sql += " LIMIT 1";

    const result = await adapter.executeReadQuery(sql, queryParams);
    return {
      success: true,
      exists: (result.rows?.length ?? 0) > 0,
      executionTimeMs: result.executionTimeMs,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Execute an exists query
 */
export function createExistsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_exists",
    description:
      "Check whether rows exist in a table, optionally filtered by a WHERE clause.",
    group: "core",
    inputSchema: ExistsSchema,
    outputSchema: ExistsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Check Existence"),
    handler: (params: unknown, context: RequestContext) =>
      handleExists(adapter, params, context),
  };
}

async function executeTruncateTarget(
  adapter: SqliteAdapter,
  input: TruncateInput,
  isCodeMode: boolean,
): Promise<unknown> {
  const target = await resolveConvenienceTableTarget(
    adapter,
    input.table,
    isCodeMode,
  );
  if (
    isSpatialiteSystemTable(target.table) ||
    target.table.toLowerCase().startsWith("sqlite_")
  ) {
    return {
      ...formatHandlerError(
        new ValidationError(
          `Cannot truncate system table '${input.table}'`,
          "SYSTEM_TABLE_PROTECTED",
        ),
      ),
      rowsAffected: 0,
    };
  }
  await assertNotShadowTableTarget(
    adapter,
    target.schema,
    target.table,
    input.table,
    "truncate",
  );
  const versionCheck = await adapter.executeReadQuery(
    `SELECT 1 FROM pragma_table_xinfo(?, ?) WHERE hidden != 1 AND LOWER(name) = '_version' LIMIT 1`,
    [target.table, target.schema],
  );
  if ((versionCheck.rows?.length ?? 0) > 0) {
    return {
      ...formatHandlerError(
        new ConflictError(
          `Cannot truncate versioned table '${input.table}' without OCC validation. Use sqlite_write_query with expectedVersion instead.`,
          "CONFLICT_ERROR",
          {
            conflictType: "missing_expected_version",
            suggestion:
              "Use sqlite_write_query with expectedVersion on versioned tables.",
          },
        ),
      ),
      rowsAffected: 0,
    };
  }
  const result = await adapter.executeWriteQuery(
    `DELETE FROM ${target.safeTable}`,
    [],
  );
  if (input.restartIdentity) {
    await adapter
      .executeWriteQuery(
        `DELETE FROM ${quoteSingleIdentifier(target.schema)}.sqlite_sequence WHERE name = ? COLLATE NOCASE`,
        [target.table],
      )
      .catch(() => undefined);
  }
  return {
    success: true,
    rowsAffected: result.rowsAffected,
    executionTimeMs: result.executionTimeMs,
  };
}

async function handleTruncate(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: TruncateInput;
  try {
    // [INVARIANT] Gate Code Mode container/swapped-schema/scalar-boolean coercions
    // behind context.isCodeMode === true so Direct MCP validates literally.
    const candidateParams = isCodeMode
      ? await resolveSwappedTableSchemaPair(params, TRUNCATE_ALIAS_MAP, () =>
          getDatabaseSchemas(adapter),
        )
      : params;
    input = isCodeMode
      ? TruncateCodeModeValidationSchema.parse(candidateParams)
      : TruncateValidationSchema.parse(candidateParams);
    assertWriteAllowedInContext("sqlite_truncate", context.readonly);
  } catch (error: unknown) {
    return { ...formatHandlerError(error), rowsAffected: 0 };
  }

  let validationError: ErrorResponse | null;
  try {
    validationError = await validateConvenienceTableExists(
      adapter,
      input.table,
      isCodeMode,
    );
  } catch (error: unknown) {
    return { ...formatHandlerError(error), rowsAffected: 0 };
  }
  if (validationError && validationError.code !== "TABLE_NOT_FOUND") {
    return { ...validationError, rowsAffected: 0 };
  }
  if (isProtectedSystemTableRef(input.table)) {
    return {
      ...formatHandlerError(
        new ValidationError(
          `Cannot truncate system table '${input.table}'`,
          "SYSTEM_TABLE_PROTECTED",
        ),
      ),
      rowsAffected: 0,
    };
  }
  if (validationError) return { ...validationError, rowsAffected: 0 };

  try {
    return await executeTruncateTarget(adapter, input, isCodeMode);
  } catch (error: unknown) {
    return { ...formatHandlerError(error), rowsAffected: 0 };
  }
}

/**
 * Execute a truncate equivalent (DELETE FROM)
 */
export function createTruncateTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_truncate",
    description: "Truncate a table (executes DELETE FROM table).",
    group: "core",
    inputSchema: TruncateSchema,
    outputSchema: WriteQueryOutputSchema,
    requiredScopes: ["write"],
    annotations: destructive("Truncate Table"),
    handler: (params: unknown, context: RequestContext) =>
      handleTruncate(adapter, params, context),
  };
}
