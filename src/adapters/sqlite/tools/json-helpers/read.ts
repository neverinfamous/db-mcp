/**
 * JSON Read Tools
 *
 * Read-only JSON operations: select, query, validate path, analyze schema.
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
  JsonSelectCodeModeValidationSchema,
  JsonSelectOutputSchema,
  JsonSelectSchema,
  JsonSelectValidationSchema,
  unwrapCleanJsonTupleOrMap,
  type JsonSelectValidationInput,
} from "../../schemas/json.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import { preprocessJsonSelectInput } from "../../schemas/json/select-query-preprocess.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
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
} from "./read-filters.js";

export {
  validateJsonReadPath,
  escapeJsonKeyForPath,
  setOwnRowProperty,
  appendFilterPathCondition,
  collectNestedObjects,
} from "./read-filters.js";
export {
  createJsonQueryTool,
  createJsonValidatePathTool,
} from "./query.js";
export {
  inferStringFormat,
  createAnalyzeJsonSchemaTool,
} from "./analyze-schema.js";

interface SelectProjection {
  selectClause: string;
  valAliases: string[];
  typeAliases: string[];
  fullColAlias: string;
}

async function parseJsonSelectParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonSelectValidationInput> {
  if (!isCodeMode) {
    return JsonSelectValidationSchema.parse(params);
  }
  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return JsonSelectCodeModeValidationSchema.parse(INVALID_JSON_CORE_INPUT);
  }
  const unwrapped = unwrapCleanJsonTupleOrMap(
    params,
    "select",
    unwrapJsonTupleOrMapParams,
  );
  if (typeof unwrapped === "symbol") {
    return JsonSelectCodeModeValidationSchema.parse(INVALID_JSON_CORE_INPUT);
  }
  const pre = preprocessJsonSelectInput(unwrapped, true);
  if (typeof pre === "symbol") {
    return JsonSelectCodeModeValidationSchema.parse(INVALID_JSON_CORE_INPUT);
  }
  const canResolveDotted =
    (pre["table"] === undefined || typeof pre["table"] === "string") &&
    (pre["column"] === undefined || typeof pre["column"] === "string") &&
    (pre["schema"] === undefined || typeof pre["schema"] === "string");
  const resolvedParams = canResolveDotted
    ? await resolveDottedTableColumnParam(adapter, pre, "paths")
    : pre;
  return JsonSelectCodeModeValidationSchema.parse(resolvedParams);
}

function buildJsonSelectProjection(
  paths: string[] | undefined,
  safeColumn: string,
  resolvedMainCol: string,
  isValidExpr: string,
  queryParams: unknown[],
): SelectProjection {
  const fullColAlias =
    resolvedMainCol === "__proto__" ? "__val_full" : resolvedMainCol;
  if (!paths || paths.length === 0) {
    // Wrap with json() to ensure JSONB binary data is returned as readable text
    // This handles both text JSON (no-op) and JSONB (converts to text)
    // Protected against malformed JSON and corrupt/non-JSONB blobs
    const safeFullAlias = quoteSingleIdentifier(fullColAlias);
    return {
      selectClause: `CASE WHEN ${isValidExpr} THEN json(${safeColumn}) WHEN typeof(${safeColumn}) = 'blob' THEN NULL ELSE ${safeColumn} END as ${safeFullAlias}`,
      valAliases: [],
      typeAliases: [],
      fullColAlias,
    };
  }

  const columnNames = getUniqueColumnNames(paths);
  const valAliases = columnNames.map((col, i) => {
    if (col !== "__proto__") return col;
    let alias = `__val_${i}`;
    while (columnNames.includes(alias)) {
      alias += "_v";
    }
    return alias;
  });
  const typeAliases = paths.map((_, i) => {
    let alias = `__type_${i}`;
    while (columnNames.includes(alias) || valAliases.includes(alias)) {
      alias += "_t";
    }
    return alias;
  });
  const extracts = paths.map((path, i) => {
    validateJsonReadPath(path, "json_select");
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

function parseJsonSelectRowPaths(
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

function parseJsonSelectRows(
  rows: Record<string, unknown>[] | undefined,
  paths: string[] | undefined,
  projection: SelectProjection,
  resolvedMainCol: string,
): Record<string, unknown>[] {
  if (!rows) return [];
  if (paths && paths.length > 0) {
    const columnNames = getUniqueColumnNames(paths);
    return rows.map((row) =>
      parseJsonSelectRowPaths(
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

async function executeJsonSelectStatement(
  adapter: SqliteAdapter,
  input: JsonSelectValidationInput,
  resolvedTarget: Awaited<ReturnType<typeof resolveConvenienceTableTarget>>,
  resolvedMainCol: string,
  normalizedConditions: WhereCondition[] | undefined,
): Promise<Record<string, unknown>> {
  const queryParams: unknown[] = [];
  const safeColumn = quoteSingleIdentifier(resolvedMainCol);
  const isValidExpr = isJsonbSupported()
    ? `json_error_position(${safeColumn}) = 0`
    : `json_valid(${safeColumn}) = 1`;

  const projection = buildJsonSelectProjection(
    input.paths,
    safeColumn,
    resolvedMainCol,
    isValidExpr,
    queryParams,
  );

  let sql = `SELECT ${projection.selectClause} FROM ${resolvedTarget.safeTable}`;
  if (normalizedConditions || input.whereClause) {
    const { sql: whereSql, params: whereParams } = buildWhereClause(
      normalizedConditions,
      getWhereClause(input),
    );
    if (whereSql !== "") {
      sql += ` WHERE ${whereSql}`;
      queryParams.push(...whereParams);
    }
  }
  sql += ` LIMIT ${input.limit ?? 100} OFFSET ${input.offset ?? 0}`;

  const result = await adapter.executeReadQuery(sql, queryParams);
  const parsedRows = parseJsonSelectRows(
    result.rows,
    input.paths,
    projection,
    resolvedMainCol,
  );
  return { success: true, rowCount: parsedRows.length, rows: parsedRows };
}

async function handleJsonSelect(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonSelectValidationInput;

  try {
    input = await parseJsonSelectParams(adapter, params, isCodeMode);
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
    return await executeJsonSelectStatement(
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
 * Select and extract JSON data
 */
export function createJsonSelectTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_select",
    description: "Select rows and optionally extract specific JSON paths.",
    group: "json",
    inputSchema: JsonSelectSchema,
    outputSchema: JsonSelectOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Select"),
    handler: (params: unknown, context: RequestContext) =>
      handleJsonSelect(adapter, params, context),
  };
}
