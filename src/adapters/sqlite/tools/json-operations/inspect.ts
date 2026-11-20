/**
 * JSON Inspect Tools
 *
 * Get JSON value type and JSON array length.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { validateJsonPath } from "../../../../utils/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../../schemas/core/queries-direct-preprocess.js";
import {
  JsonArrayLengthCodeModeValidationSchema,
  JsonArrayLengthOutputSchema,
  JsonArrayLengthSchema,
  JsonArrayLengthValidationSchema,
  JsonTypeCodeModeValidationSchema,
  JsonTypeOutputSchema,
  JsonTypeSchema,
  JsonTypeValidationSchema,
  preprocessJsonArrayLengthInput,
  preprocessJsonTypeInput,
  type JsonTypeInput,
} from "../../schemas/json.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
} from "./helpers.js";

export function validateJsonReadPath(path: string, toolName: string): void {
  validateJsonPath(path);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (unquotedPath.includes("[*]")) {
    throw new ValidationError(
      `SQLite ${toolName} does not support wildcard '[*]' paths. Use sqlite_json_each or specify an array index like $[0].`,
      "INVALID_JSON_PATH",
    );
  }
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      `SQLite ${toolName} does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.`,
      "INVALID_JSON_PATH",
    );
  }
  if (unquotedPath.includes("[#]")) {
    throw new ValidationError(
      `SQLite ${toolName} does not support '[#]' append paths. Use $[#-1] to reference the last element of an array.`,
      "INVALID_JSON_PATH",
    );
  }
}

function hasExtraIndexOrSymbolKeys(
  container: unknown,
  isArray: boolean,
): boolean {
  if (typeof container !== "object" || container === null) {
    return true;
  }
  if (
    hasForbiddenCoreOwnKeys(container) ||
    hasExtraContainerProperties(container, isArray)
  ) {
    return true;
  }
  if (!isArray) {
    return false;
  }
  const len = (container as unknown[]).length;
  for (const key of Object.keys(container)) {
    if (Number(key) >= len) {
      return true;
    }
  }
  return false;
}

function safeMapToRecord(
  mapVal: Map<unknown, unknown>,
): Record<string, unknown> | null {
  if (hasExtraIndexOrSymbolKeys(mapVal, false)) {
    return null;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of mapVal.entries()) {
    if (typeof k !== "string" || FORBIDDEN_CORE_OWN_KEYS.has(k)) {
      return null;
    }
    Object.defineProperty(out, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function unwrapInspectTupleParam(params: unknown): unknown {
  const isSetVal = (v: unknown): v is Iterable<unknown> =>
    v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
  const isMapVal = (v: unknown): v is Map<unknown, unknown> =>
    v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";
  let tupleArr: unknown[] | undefined;
  if (Array.isArray(params)) {
    tupleArr = params;
  } else if (isSetVal(params)) {
    tupleArr = Array.from(params);
  } else if (
    isPlainZeroArgObject(params) &&
    !hasForbiddenCoreOwnKeys(params) &&
    Object.keys(params).length === 1 &&
    Object.prototype.hasOwnProperty.call(params, "table")
  ) {
    const tblVal = params["table"];
    if (Array.isArray(tblVal)) {
      tupleArr = tblVal;
    } else if (isSetVal(tblVal)) {
      tupleArr = Array.from(tblVal);
    } else if (isMapVal(tblVal)) {
      return safeMapToRecord(tblVal) ?? params;
    }
  }
  if (tupleArr === undefined) return params;
  if (tupleArr.length === 0) return {};
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapVal(single)) {
      return safeMapToRecord(single) ?? single;
    }
    if (
      typeof single === "object" &&
      single !== null &&
      !Array.isArray(single) &&
      !isSetVal(single)
    ) {
      return single;
    }
    return { table: single };
  }
  const positionalKeys = [
    "table",
    "column",
    "path",
    "conditions",
    "limit",
    "offset",
  ] as const;
  const out: Record<string, unknown> = {};
  for (let i = 0; i < tupleArr.length && i < positionalKeys.length; i++) {
    const key = positionalKeys[i];
    if (key !== undefined) {
      out[key] = tupleArr[i];
    }
  }
  return out;
}

function getContainerSize(val: unknown): number | null {
  if (Array.isArray(val)) {
    return hasExtraIndexOrSymbolKeys(val, true) ? null : val.length;
  }
  const tag = Object.prototype.toString.call(val);
  if (val instanceof Set || tag === "[object Set]") {
    return hasExtraIndexOrSymbolKeys(val, false)
      ? null
      : (val as Set<unknown>).size;
  }
  if (val instanceof Map || tag === "[object Map]") {
    return hasExtraIndexOrSymbolKeys(val, false)
      ? null
      : (val as Map<unknown, unknown>).size;
  }
  return null;
}

function safeUnwrapInspectTupleParam(params: unknown): unknown {
  if (Array.isArray(params)) {
    const size = getContainerSize(params);
    return size !== null && size > 0 ? unwrapInspectTupleParam(params) : params;
  }
  const tag = Object.prototype.toString.call(params);
  if (params instanceof Set || tag === "[object Set]") {
    const size = getContainerSize(params);
    return size !== null && size > 0 ? unwrapInspectTupleParam(params) : params;
  }
  if (
    isPlainZeroArgObject(params) &&
    !hasForbiddenCoreOwnKeys(params) &&
    Object.keys(params).length === 1 &&
    Object.prototype.hasOwnProperty.call(params, "table")
  ) {
    const size = getContainerSize(params["table"]);
    if (size !== null && size >= 2) {
      return unwrapInspectTupleParam(params);
    }
  }
  return params;
}

async function parseJsonInspectParams(
  adapter: SqliteAdapter,
  params: unknown,
  preprocessFn: (rawVal: unknown, isCodeMode?: boolean) => unknown,
  validationSchema: typeof JsonTypeValidationSchema,
  codeModeValidationSchema: typeof JsonTypeCodeModeValidationSchema,
  isCodeMode: boolean,
): Promise<JsonTypeInput> {
  if (!isCodeMode) {
    return validationSchema.parse(params);
  }
  const tupleUnwrapped = safeUnwrapInspectTupleParam(params);
  const preprocessed = preprocessFn(tupleUnwrapped, true);
  if (typeof preprocessed === "symbol" || !isPlainZeroArgObject(preprocessed)) {
    return codeModeValidationSchema.parse(preprocessed);
  }
  let aliasedParams = await resolveAttachedSchemaPositionalShift(
    adapter,
    preprocessed,
    "path",
  );
  aliasedParams = await resolveDottedTableColumnParam(adapter, aliasedParams);
  return codeModeValidationSchema.parse(aliasedParams);
}

async function resolveInspectJsonValidCheck(
  adapter: SqliteAdapter,
  safeColumn: string,
): Promise<string> {
  const health =
    typeof adapter.getHealth === "function"
      ? await adapter.getHealth()
      : { version: "3.46.0" };
  const version = health.version || "0.0.0";
  const match = /^(\d+)\.(\d+)/.exec(version);
  if (match && isJsonbSupported()) {
    const major = parseInt(match[1] || "0", 10);
    const minor = parseInt(match[2] || "0", 10);
    if (major > 3 || (major === 3 && minor >= 45)) {
      return `json_valid(${safeColumn}, 9)`;
    }
  }
  return `json_valid(${safeColumn})`;
}

async function runJsonInspectQuery(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
  options: {
    toolLabel: string;
    preprocessFn: (rawVal: unknown, isCodeMode?: boolean) => unknown;
    validationSchema: typeof JsonTypeValidationSchema;
    codeModeValidationSchema: typeof JsonTypeCodeModeValidationSchema;
    buildSelectSql: (
      safeColumn: string,
      jsonValidCheck: string,
      safeTable: string,
    ) => string;
  },
): Promise<
  | { ok: true; rows: Record<string, unknown>[] }
  | { ok: false; error: ErrorResponse }
> {
  const isCodeMode = context.isCodeMode === true;
  const queryParams: unknown[] = [];
  let input: JsonTypeInput;
  try {
    input = await parseJsonInspectParams(
      adapter,
      params,
      options.preprocessFn,
      options.validationSchema,
      options.codeModeValidationSchema,
      isCodeMode,
    );
  } catch (error: unknown) {
    return { ok: false, error: formatHandlerError(error) };
  }

  try {
    const path = input.path ?? "$";
    validateJsonReadPath(path, options.toolLabel);

    const tableError = await validateConvenienceTableExists(
      adapter,
      input.table,
      isCodeMode,
    );
    if (tableError) return { ok: false, error: tableError };

    const resolvedTarget = await resolveConvenienceTableTarget(
      adapter,
      input.table,
      isCodeMode,
    );
    const safeTable = resolvedTarget.safeTable;
    const { safeColumn, normalizedConditions } =
      await resolveValidatedColumnAndConditions(
        adapter,
        input.table,
        resolvedTarget,
        input.column,
        input.conditions,
      );

    const jsonValidCheck = await resolveInspectJsonValidCheck(
      adapter,
      safeColumn,
    );

    let sql = options.buildSelectSql(safeColumn, jsonValidCheck, safeTable);
    queryParams.push(path);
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

    sql += ` LIMIT ? OFFSET ?`;
    queryParams.push(input.limit, input.offset);

    const result = await adapter.executeReadQuery(sql, queryParams);
    return { ok: true, rows: result.rows ?? [] };
  } catch (error: unknown) {
    return { ok: false, error: formatHandlerError(error) };
  }
}

export function createJsonTypeTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_type",
    description:
      "Get the JSON type (null, true, false, integer, real, text, array, object) at a path.",
    group: "json",
    inputSchema: JsonTypeSchema,
    outputSchema: JsonTypeOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Type"),
    handler: async (params: unknown, context: RequestContext) => {
      const outcome = await runJsonInspectQuery(adapter, params, context, {
        toolLabel: "json_type",
        preprocessFn: preprocessJsonTypeInput,
        validationSchema: JsonTypeValidationSchema,
        codeModeValidationSchema: JsonTypeCodeModeValidationSchema,
        buildSelectSql: (safeColumn, jsonValidCheck, safeTable) =>
          `SELECT CASE WHEN ${safeColumn} IS NULL THEN NULL WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN 'invalid' ELSE json_type(${safeColumn}, ?) END as type FROM ${safeTable}`,
      });
      if (!outcome.ok) {
        return outcome.error;
      }
      return {
        success: true,
        rowCount: outcome.rows.length,
        types: outcome.rows.map((r) => r["type"]),
      };
    },
  };
}

/**
 * Get JSON array length
 */
export function createJsonArrayLengthTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_array_length",
    description: "Get the length of a JSON array at the specified path.",
    group: "json",
    inputSchema: JsonArrayLengthSchema,
    outputSchema: JsonArrayLengthOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Array Length"),
    handler: async (params: unknown, context: RequestContext) => {
      const outcome = await runJsonInspectQuery(adapter, params, context, {
        toolLabel: "json_array_length",
        preprocessFn: preprocessJsonArrayLengthInput,
        validationSchema: JsonArrayLengthValidationSchema,
        codeModeValidationSchema: JsonArrayLengthCodeModeValidationSchema,
        buildSelectSql: (safeColumn, jsonValidCheck, safeTable) =>
          `SELECT CASE WHEN ${safeColumn} IS NULL OR COALESCE(${jsonValidCheck}, 0) = 0 THEN NULL ELSE json_array_length(${safeColumn}, ?) END as length FROM ${safeTable}`,
      });
      if (!outcome.ok) {
        return outcome.error;
      }
      return {
        success: true,
        rowCount: outcome.rows.length,
        lengths: outcome.rows.map((r) => r["length"]),
      };
    },
  };
}
