/**
 * JSON Query & Validate Path Tools
 *
 * Query JSON data with path-based filters/projections and validate JSON path syntax.
 */

import {
  buildWhereClause,
  getWhereClause,
  type WhereCondition,
} from "../../../../utils/where-clause.js";
import { getUniqueColumnNames } from "./helpers.js";
import { parseJsonValue, isJsonbSupported } from "../../json-utils.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonQueryCodeModeValidationSchema,
  JsonQuerySchema,
  JsonQueryValidationSchema,
  JsonValidatePathCodeModeValidationSchema,
  JsonValidatePathSchema,
  JsonValidatePathValidationSchema,
  JsonQueryOutputSchema,
  JsonValidatePathOutputSchema,
  unwrapCleanJsonTupleOrMap,
  type JsonQueryValidationInput,
  type JsonValidatePathInput,
} from "../../schemas/json.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import { preprocessJsonQueryInput } from "../../schemas/json/select-query-preprocess.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  validateJsonPath,
} from "../../../../utils/index.js";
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
import { Buffer } from "node:buffer";
import {
  resolveDottedTableColumnParam,
  resolveNormalizedConditions,
  unwrapJsonTupleOrMapParams,
} from "../json-operations/helpers.js";
import {
  validateJsonReadPath,
  setOwnRowProperty,
  appendFilterPathCondition,
} from "./read-filters.js";

interface QueryProjection {
  selectClause: string;
  valAliases: string[];
  typeAliases: string[];
  fullColAlias: string;
}

async function parseJsonQueryParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonQueryValidationInput> {
  if (!isCodeMode) {
    return JsonQueryValidationSchema.parse(params);
  }
  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return JsonQueryCodeModeValidationSchema.parse(INVALID_JSON_CORE_INPUT);
  }
  const unwrapped = unwrapCleanJsonTupleOrMap(
    params,
    "query",
    unwrapJsonTupleOrMapParams,
  );
  if (typeof unwrapped === "symbol") {
    return JsonQueryCodeModeValidationSchema.parse(INVALID_JSON_CORE_INPUT);
  }
  const pre = preprocessJsonQueryInput(unwrapped, true);
  if (typeof pre === "symbol") {
    return JsonQueryCodeModeValidationSchema.parse(INVALID_JSON_CORE_INPUT);
  }
  const canResolveDotted =
    (pre["table"] === undefined || typeof pre["table"] === "string") &&
    (pre["column"] === undefined || typeof pre["column"] === "string") &&
    (pre["schema"] === undefined || typeof pre["schema"] === "string");
  const resolvedParams = canResolveDotted
    ? await resolveDottedTableColumnParam(adapter, pre, "selectPaths")
    : pre;
  return JsonQueryCodeModeValidationSchema.parse(resolvedParams);
}

function buildJsonQueryProjection(
  selectPaths: string[] | undefined,
  safeColumn: string,
  resolvedMainCol: string,
  isValidExpr: string,
  queryParams: unknown[],
): QueryProjection {
  const fullColAlias =
    resolvedMainCol === "__proto__" ? "__val_full" : resolvedMainCol;
  if (!selectPaths || selectPaths.length === 0) {
    const safeFullAlias = quoteSingleIdentifier(fullColAlias);
    return {
      selectClause: `CASE WHEN ${isValidExpr} THEN json(${safeColumn}) WHEN typeof(${safeColumn}) = 'blob' THEN NULL ELSE ${safeColumn} END as ${safeFullAlias}`,
      valAliases: [],
      typeAliases: [],
      fullColAlias,
    };
  }

  const columnNames = getUniqueColumnNames(selectPaths);
  const valAliases = columnNames.map((col, i) => {
    if (col !== "__proto__") return col;
    let alias = `__val_${i}`;
    while (columnNames.includes(alias)) {
      alias += "_v";
    }
    return alias;
  });
  const typeAliases = selectPaths.map((_, i) => {
    let alias = `__type_${i}`;
    while (columnNames.includes(alias) || valAliases.includes(alias)) {
      alias += "_t";
    }
    return alias;
  });
  const extracts = selectPaths.map((path, i) => {
    validateJsonReadPath(path, "json_query");
    queryParams.push(path, path, path, path, path, path, path, path);
    const quotedColAlias = quoteSingleIdentifier(valAliases[i] ?? "value");
    const quotedTypeAlias = quoteSingleIdentifier(
      typeAliases[i] ?? `__type_${i}`,
    );
    return `CASE WHEN ${isValidExpr} THEN (CASE WHEN typeof(json_extract(${safeColumn}, ?)) = 'blob' THEN json(json_extract(${safeColumn}, ?)) WHEN json_type(${safeColumn}, ?) = 'integer' AND (json_extract(${safeColumn}, ?) > 9007199254740991 OR json_extract(${safeColumn}, ?) < -9007199254740991) THEN (${safeColumn} -> ?) ELSE json_extract(${safeColumn}, ?) END) ELSE NULL END as ${quotedColAlias}, CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) ELSE NULL END as ${quotedTypeAlias}`;
  });
  return {
    selectClause: extracts.join(", "),
    valAliases,
    typeAliases,
    fullColAlias,
  };
}

/**
 * [INTENT] Unwrap a single pair of literal surrounding double quotes around a
 * `$`-prefixed JSON path key when an MCP client bridge double-quotes special
 * object keys (e.g. `"\"$.type\""` -> `"$.type"`). Non-`$` keys remain untouched
 * so invalid paths still fail `validateJsonReadPath` with `INVALID_JSON_PATH`.
 */
function normalizeFilterPathKey(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith("$")) {
    return trimmed;
  }
  if (trimmed.length >= 3 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1).trim();
    if (inner.startsWith("$")) {
      return inner;
    }
  }
  return rawPath;
}

function appendJsonQueryFilterPaths(
  filterPaths: unknown,
  safeColumn: string,
  isValidExpr: string,
  conditions: string[],
  queryParams: unknown[],
): void {
  if (
    filterPaths === undefined ||
    filterPaths === null ||
    typeof filterPaths !== "object" ||
    Array.isArray(filterPaths)
  ) {
    return;
  }
  const filterEntries = Object.entries(filterPaths);
  if (filterEntries.length > 50) {
    throw new ValidationError(
      "filterPaths cannot have more than 50 keys to prevent exceeding database variable limits.",
      "VALIDATION_ERROR",
    );
  }
  for (const [path, value] of filterEntries) {
    if (value === undefined) continue;
    const normalizedFilterPath = normalizeFilterPathKey(path);
    validateJsonReadPath(normalizedFilterPath, "json_query");
    appendFilterPathCondition(
      normalizedFilterPath,
      value,
      safeColumn,
      isValidExpr,
      conditions,
      queryParams,
    );
  }
}

function parseJsonQueryRowPaths(
  row: Record<string, unknown>,
  columnNames: string[],
  valAliases: string[],
  typeAliases: string[],
): Record<string, unknown> {
  const parsedRow: Record<string, unknown> = {};
  for (let i = 0; i < columnNames.length; i++) {
    const colName = columnNames[i];
    const valAlias = valAliases[i];
    const typeAlias = typeAliases[i];
    if (!colName || !valAlias || !typeAlias) continue;
    const typeVal = row[typeAlias];
    let val: unknown = row[valAlias];

    if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
      val = Buffer.isBuffer(val)
        ? val.toString("utf8")
        : Buffer.from(val).toString("utf8");
    }

    if (typeVal === "true") {
      val = true;
    } else if (typeVal === "false") {
      val = false;
    } else if (typeVal !== "text") {
      val = parseJsonValue(val);
    }
    setOwnRowProperty(parsedRow, colName, val);
  }
  return parsedRow;
}

function parseJsonQueryRows(
  rows: Record<string, unknown>[] | undefined,
  selectPaths: string[] | undefined,
  projection: QueryProjection,
  resolvedMainCol: string,
): Record<string, unknown>[] {
  if (!rows) return [];
  if (selectPaths && selectPaths.length > 0) {
    const columnNames = getUniqueColumnNames(selectPaths);
    return rows.map((row) =>
      parseJsonQueryRowPaths(
        row,
        columnNames,
        projection.valAliases,
        projection.typeAliases,
      ),
    );
  }
  return rows.map((row) => {
    const parsedRow: Record<string, unknown> = {};
    for (const key in row) {
      if (!Object.hasOwn(row, key)) continue;
      const cellVal = row[key];
      const outKey =
        key === projection.fullColAlias ? resolvedMainCol : key;
      setOwnRowProperty(
        parsedRow,
        outKey,
        Buffer.isBuffer(cellVal) || cellVal instanceof Uint8Array
          ? null
          : parseJsonValue(cellVal),
      );
    }
    return parsedRow;
  });
}

async function executeJsonQueryStatement(
  adapter: SqliteAdapter,
  input: JsonQueryValidationInput,
  resolvedTarget: Awaited<ReturnType<typeof resolveConvenienceTableTarget>>,
  resolvedMainCol: string,
  normalizedConditions: WhereCondition[] | undefined,
): Promise<Record<string, unknown>> {
  const queryParams: unknown[] = [];
  const safeColumn = quoteSingleIdentifier(resolvedMainCol);
  const isValidExpr = isJsonbSupported()
    ? `json_error_position(${safeColumn}) = 0`
    : `json_valid(${safeColumn}) = 1`;

  const projection = buildJsonQueryProjection(
    input.selectPaths,
    safeColumn,
    resolvedMainCol,
    isValidExpr,
    queryParams,
  );

  const conditions: string[] = [];
  appendJsonQueryFilterPaths(
    input.filterPaths,
    safeColumn,
    isValidExpr,
    conditions,
    queryParams,
  );

  let sql = `SELECT ${projection.selectClause} FROM ${resolvedTarget.safeTable}`;
  if (normalizedConditions || input.whereClause) {
    const { sql: whereSql, params: whereParams } = buildWhereClause(
      normalizedConditions,
      getWhereClause(input),
    );
    if (whereSql !== "") {
      conditions.push(whereSql);
      queryParams.push(...whereParams);
    }
  }

  if (conditions.length > 0) {
    sql += ` WHERE (${conditions.join(") AND (")})`;
  }
  sql += ` LIMIT ${input.limit ?? 100} OFFSET ${input.offset ?? 0}`;

  const result = await adapter.executeReadQuery(sql, queryParams);
  const parsedRows = parseJsonQueryRows(
    result.rows,
    input.selectPaths,
    projection,
    resolvedMainCol,
  );
  return { success: true, rowCount: parsedRows.length, rows: parsedRows };
}

async function handleJsonQuery(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonQueryValidationInput;
  try {
    input = await parseJsonQueryParams(adapter, params, isCodeMode);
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
    quoteTableColumn(
      input.column,
      resolvedTarget.table,
      resolvedTarget.schema,
    );
    const resolvedMainCol = await validateColumnExists(
      adapter,
      input.table,
      input.column,
      isCodeMode,
    );
    const normalizedConditions = await resolveNormalizedConditions(
      adapter,
      input.table,
      resolvedTarget,
      input.conditions,
      isCodeMode,
    );
    return await executeJsonQueryStatement(
      adapter,
      input,
      resolvedTarget,
      resolvedMainCol,
      normalizedConditions,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Query JSON with path-based filtering
 */
export function createJsonQueryTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_query",
    description: "Query JSON data with path-based filters and projections.",
    group: "json",
    inputSchema: JsonQuerySchema,
    outputSchema: JsonQueryOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Query"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonQuery(adapter, params, context),
  };
}

/**
 * Validate a JSON path syntax
 */
export function createJsonValidatePathTool(): ToolDefinition {
  return {
    name: "sqlite_json_validate_path",
    description: "Validate a JSON path syntax without executing a query.",
    group: "json",
    inputSchema: JsonValidatePathSchema,
    outputSchema: JsonValidatePathOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Validate JSON Path"),
    handler: (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input: JsonValidatePathInput;
      try {
        input = isCodeMode
          ? JsonValidatePathCodeModeValidationSchema.parse(params)
          : JsonValidatePathValidationSchema.parse(params);
      } catch (error: unknown) {
        return Promise.resolve(formatHandlerError(error));
      }

      const path = input.path;
      const issues: string[] = [];

      // Check for valid path syntax using the shared utility
      try {
        validateJsonPath(path, "path");
      } catch (e: unknown) {
        if (e instanceof Error) {
          issues.push(e.message);
        } else {
          issues.push(String(e));
        }
      }

      const echoedPath =
        path.length > 500 ? `${path.slice(0, 500)}...` : path;

      return Promise.resolve({
        success: true,
        path: echoedPath,
        valid: issues.length === 0,
        issues: issues.length > 0 ? issues : undefined,
      });
    },
  };
}
