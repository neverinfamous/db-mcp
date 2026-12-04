/**
 * Analyze JSON Schema Tool
 *
 * Analyze JSON data in a column to infer its schema (types, nullability, counts).
 */

import { isJsonbSupported } from "../../json-utils.js";
import {
  AnalyzeJsonSchemaCodeModeValidationSchema,
  AnalyzeJsonSchemaOutputSchema,
  AnalyzeJsonSchemaSchema,
  AnalyzeJsonSchemaValidationSchema,
  INVALID_JSON_CORE_INPUT,
  preprocessAnalyzeJsonSchemaInput,
  type AnalyzeJsonSchemaInput,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { quoteTableColumn } from "../core/convenience.js";
import { validateColumnExists } from "../column-validation.js";
import { resolveDottedTableColumnParam } from "../json-operations/helpers.js";
import {
  analyzeSchemaRowsInBatches,
  inferStringFormat,
  markNullableProperties,
  resolveAnalyzeSchemaSwappedArgs,
  type PropertyType,
  type SchemaAnalysisState,
} from "./analyze-schema-helpers.js";

export { inferStringFormat };

async function parseAnalyzeSchemaParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<AnalyzeJsonSchemaInput> {
  if (!isCodeMode) {
    return AnalyzeJsonSchemaValidationSchema.parse(params);
  }
  let aliasedParams: unknown = preprocessAnalyzeJsonSchemaInput(params, true);
  if (aliasedParams === INVALID_JSON_CORE_INPUT) {
    return AnalyzeJsonSchemaCodeModeValidationSchema.parse(aliasedParams);
  }
  // [INVARIANT]: Only perform positional/attached-DB argument-swapping recovery
  // in Code Mode; direct MCP calls validate literal table/column parameters strictly.
  aliasedParams = await resolveAnalyzeSchemaSwappedArgs(adapter, aliasedParams);
  aliasedParams = await resolveDottedTableColumnParam(
    adapter,
    aliasedParams,
    "sampleSize",
  );
  return AnalyzeJsonSchemaCodeModeValidationSchema.parse(aliasedParams);
}

async function handleAnalyzeJsonSchema(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: AnalyzeJsonSchemaInput;
  try {
    input = await parseAnalyzeSchemaParams(adapter, params, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    const tableError = await validateConvenienceTableExists(
      adapter,
      input.table,
      isCodeMode,
    );
    if (tableError) return tableError;

    const resolvedTarget = await resolveConvenienceTableTarget(
      adapter,
      input.table,
      isCodeMode,
    );
    quoteTableColumn(input.column, resolvedTarget.table, resolvedTarget.schema);
    const resolvedMainCol = await validateColumnExists(
      adapter,
      input.table,
      input.column,
      isCodeMode,
    );
    const safeColumn = quoteSingleIdentifier(resolvedMainCol);

    const isValidExpr = isJsonbSupported()
      ? `json_valid(${safeColumn}, 9) = 1`
      : `json_valid(${safeColumn}) = 1`;

    const sql = `SELECT CASE WHEN ${isValidExpr} THEN json(${safeColumn}) ELSE NULL END as json_data, ${isValidExpr} as is_valid FROM ${resolvedTarget.safeTable} LIMIT ${input.sampleSize}`;
    const result = await adapter.executeReadQuery(sql, []);

    const properties: Record<string, PropertyType> = {};
    const objectCounts = new WeakMap<Record<string, PropertyType>, number>();
    objectCounts.set(properties, 0);
    const state: SchemaAnalysisState = {
      properties,
      objectCounts,
      nullCount: 0,
      errorCount: 0,
      rootType: "unknown",
      rootItemType: undefined,
    };

    const rows = result.rows ?? [];
    await analyzeSchemaRowsInBatches(rows, state);

    const sampleSize = rows.length;
    const validJsonCount = sampleSize - state.nullCount - state.errorCount;
    if (sampleSize > 0 && validJsonCount === 0 && state.errorCount > 0) {
      throw new ValidationError(
        `Column '${input.column}' does not contain any valid JSON in the sampled rows`,
        "MALFORMED_JSON",
        { suggestion: "Verify that the column contains valid JSON data." },
      );
    }

    markNullableProperties(
      state.properties,
      state.objectCounts.get(state.properties) ?? validJsonCount,
      state.objectCounts,
    );

    return {
      success: true,
      schema: {
        type: state.rootType === "unknown" ? "object" : state.rootType,
        itemType: state.rootItemType,
        properties: state.properties,
        sampleSize,
        nullCount: state.nullCount,
        errorCount: state.errorCount,
      },
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Analyze JSON schema from column data
 */
export function createAnalyzeJsonSchemaTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_analyze_schema",
    description:
      "Analyze JSON data in a column to infer its schema (types, nullability, counts).",
    group: "json",
    inputSchema: AnalyzeJsonSchemaSchema,
    outputSchema: AnalyzeJsonSchemaOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Analyze JSON Schema"),
    handler: (params: unknown, context: RequestContext) =>
      handleAnalyzeJsonSchema(adapter, params, context),
  };
}
