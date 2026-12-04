/**
 * JSON Insert Tool
 *
 * Insert a new row with JSON data into a JSON column.
 */

import {
  JsonInsertCodeModeValidationSchema,
  JsonInsertOutputSchema,
  JsonInsertSchema,
  JsonInsertValidationSchema,
  preprocessJsonInsertInput,
  type JsonInsertInput,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
} from "../core/convenience-schemas.js";
import { quoteTableColumn } from "../core/convenience.js";
import { serializeJson } from "./helpers.js";
import {
  findInvalidJsonJsValue,
  resolveDottedTableColumnParam,
  unwrapSingleStringFields,
} from "../json-operations/helpers.js";
import { validateColumnExists } from "../column-validation.js";
import { validateNoNullByteKeys } from "./merge.js";
import {
  INSERT_ALIAS_MAP,
  inspectInsertTableMetadata,
  resolveInsertOtherColumns,
  resolveInsertTableTargetInput,
} from "./insert-helpers.js";

async function parseJsonInsertParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonInsertInput> {
  if (!isCodeMode) {
    return JsonInsertValidationSchema.parse(params);
  }
  const pre = preprocessJsonInsertInput(params, true);
  if (typeof pre === "symbol") {
    return JsonInsertCodeModeValidationSchema.parse(pre);
  }
  let aliasedParams = unwrapSingleStringFields(
    preprocessTableParams(resolveAliases(pre, INSERT_ALIAS_MAP)),
    ["table", "column"],
  );
  aliasedParams = await resolveDottedTableColumnParam(adapter, aliasedParams);
  return JsonInsertCodeModeValidationSchema.parse(aliasedParams);
}

async function executeInsertWithJsonbFallback(
  adapter: SqliteAdapter,
  sql: string,
  sqlTextFallback: string,
  queryParams: unknown[],
  useJsonb: boolean,
  isStrictBlobMainCol: boolean,
): Promise<ReturnType<SqliteAdapter["executeWriteQuery"]>> {
  try {
    return await adapter.executeWriteQuery(sql, queryParams);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    // [INVARIANT]: STRICT BLOB columns cannot accept json() TEXT values, so retrying
    // sqlTextFallback on a CHECK constraint violation would mask CONSTRAINT_VIOLATION
    // behind a spurious DATATYPE_MISMATCH error.
    if (
      useJsonb &&
      !isStrictBlobMainCol &&
      /cannot store BLOB value in TEXT column|CHECK constraint failed/i.test(msg)
    ) {
      return await adapter.executeWriteQuery(sqlTextFallback, queryParams);
    }
    throw err;
  }
}

function buildInsertResponse(
  table: string,
  column: string,
  result: Awaited<ReturnType<SqliteAdapter["executeWriteQuery"]>>,
  isWithoutRowid: boolean,
): Record<string, unknown> {
  const response: Record<string, unknown> = {
    success: true,
    message: `Inserted new row into ${table}.${column}`,
    rowsAffected: result.rowsAffected,
  };
  // [INVARIANT]: SQLite does not update sqlite3_last_insert_rowid() for WITHOUT ROWID
  // inserts, so reading lastInsertId would leak a stale rowid from an unrelated table.
  if (isWithoutRowid) return response;

  if (result.lastInsertId !== undefined) {
    response["lastInsertRowid"] = Number(result.lastInsertId);
  } else if ("lastInsertRowid" in result) {
    const res: Record<string, unknown> =
      typeof result === "object" && result !== null ? { ...result } : {};
    if (res["lastInsertRowid"] !== undefined) {
      response["lastInsertRowid"] = Number(res["lastInsertRowid"]);
    }
  }
  return response;
}

async function resolveInsertTargetColumn(
  adapter: SqliteAdapter,
  input: JsonInsertInput,
  isCodeMode: boolean,
): Promise<{
  resolvedTarget: Awaited<ReturnType<typeof resolveConvenienceTableTarget>>;
  resolvedMainCol: string;
}> {
  const resolvedTarget = await resolveConvenienceTableTarget(
    adapter,
    input.table,
    isCodeMode,
  );
  const rawSafeMainCol = quoteTableColumn(
    input.column,
    resolvedTarget.table,
    resolvedTarget.schema,
  );
  if (unquoteIdentifier(rawSafeMainCol).toLowerCase() === "_version") {
    throw new ValidationError(
      "Cannot manually insert JSON into _version column. It is managed automatically by OCC triggers.",
      "VALIDATION_ERROR",
    );
  }
  const resolvedMainCol = await validateColumnExists(
    adapter,
    input.table,
    input.column,
    isCodeMode,
  );
  if (resolvedMainCol.toLowerCase() === "_version") {
    throw new ValidationError(
      "Cannot manually insert JSON into _version column. It is managed automatically by OCC triggers.",
      "VALIDATION_ERROR",
    );
  }
  return { resolvedTarget, resolvedMainCol };
}

async function executeJsonInsertOperation(
  adapter: SqliteAdapter,
  input: JsonInsertInput,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const { resolvedTarget, resolvedMainCol } = await resolveInsertTargetColumn(
    adapter,
    input,
    isCodeMode,
  );
  const safeColumn = quoteSingleIdentifier(resolvedMainCol);
  const normalizedMainCol = resolvedMainCol.toLowerCase();

  const {
    generatedCols,
    isWithoutRowid,
    isStrictTextMainCol,
    isStrictBlobMainCol,
  } = await inspectInsertTableMetadata(
    adapter,
    resolvedTarget.table,
    resolvedTarget.schema,
    resolvedMainCol,
  );

  if (input.data === undefined) {
    throw new ValidationError(
      "Missing required parameter: data",
      "VALIDATION_ERROR",
      { suggestion: "Provide JSON data to insert." },
    );
  }
  const invalidJsMsg = findInvalidJsonJsValue(input.data);
  if (invalidJsMsg !== null) {
    throw new ValidationError(invalidJsMsg, "VALIDATION_ERROR");
  }
  validateNoNullByteKeys(input.data);
  const valueJson = serializeJson(input.data);
  const useJsonb = isJsonbSupported() && !isStrictTextMainCol;
  const queryParams: unknown[] = [valueJson];

  const safeKeys = await resolveInsertOtherColumns(
    adapter,
    input,
    resolvedTarget,
    normalizedMainCol,
    generatedCols,
    queryParams,
    isCodeMode,
  );
  const sqlTextFallback =
    safeKeys.length > 0
      ? `INSERT INTO ${resolvedTarget.safeTable} (${[safeColumn, ...safeKeys].join(", ")}) VALUES (json(?), ${safeKeys.map(() => "?").join(", ")})`
      : `INSERT INTO ${resolvedTarget.safeTable} (${safeColumn}) VALUES (json(?))`;
  const sql = useJsonb
    ? safeKeys.length > 0
      ? `INSERT INTO ${resolvedTarget.safeTable} (${[safeColumn, ...safeKeys].join(", ")}) VALUES (jsonb(?), ${safeKeys.map(() => "?").join(", ")})`
      : `INSERT INTO ${resolvedTarget.safeTable} (${safeColumn}) VALUES (jsonb(?))`
    : sqlTextFallback;

  const result = await executeInsertWithJsonbFallback(
    adapter,
    sql,
    sqlTextFallback,
    queryParams,
    useJsonb,
    isStrictBlobMainCol,
  );
  return buildInsertResponse(input.table, input.column, result, isWithoutRowid);
}

async function handleJsonInsert(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let initialInput: JsonInsertInput;
  try {
    initialInput = await parseJsonInsertParams(adapter, params, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    const resolvedTable = await resolveInsertTableTargetInput(
      adapter,
      initialInput,
      params,
      isCodeMode,
    );
    if (resolvedTable.tableError) return resolvedTable.tableError;
    return await executeJsonInsertOperation(
      adapter,
      resolvedTable.input,
      isCodeMode,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Insert JSON data as a new row
 */
export function createJsonInsertTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_insert",
    description:
      "Insert a new row with JSON data into a JSON column. Note: This creates a new table row, rather than modifying an existing JSON object.",
    group: "json",
    inputSchema: JsonInsertSchema,
    outputSchema: JsonInsertOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSON Insert"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonInsert(adapter, params, context),
  };
}
