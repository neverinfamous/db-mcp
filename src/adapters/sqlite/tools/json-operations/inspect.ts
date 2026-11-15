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
} from "../../../../utils/errors/index.js";
import {
  JsonArrayLengthOutputSchema,
  JsonArrayLengthPostPreprocessSchema,
  JsonArrayLengthSchema,
  JsonArrayLengthValidationSchema,
  JsonTypeOutputSchema,
  JsonTypePostPreprocessSchema,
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
    typeof params === "object" &&
    params !== null &&
    Object.keys(params).length === 1 &&
    "table" in params
  ) {
    const tblVal = (params as Record<string, unknown>)["table"];
    if (Array.isArray(tblVal)) {
      tupleArr = tblVal;
    } else if (isSetVal(tblVal)) {
      tupleArr = Array.from(tblVal);
    } else if (isMapVal(tblVal)) {
      return Object.fromEntries(tblVal.entries());
    }
  }
  if (tupleArr === undefined) return params;
  if (tupleArr.length === 0) return {};
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapVal(single)) return Object.fromEntries(single.entries());
    if (typeof single === "object" && single !== null && !Array.isArray(single) && !isSetVal(single)) {
      return single;
    }
    return { table: single };
  }
  const positionalKeys = ["table", "column", "path", "conditions", "limit", "offset"] as const;
  const out: Record<string, unknown> = {};
  for (let i = 0; i < tupleArr.length && i < positionalKeys.length; i++) {
    const key = positionalKeys[i];
    if (key !== undefined) {
      out[key] = tupleArr[i];
    }
  }
  return out;
}

/**
 * Get JSON value type
 */
function isPlainInspectRecord(val: unknown): val is Record<string, unknown> {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function hasExtraIndexOrSymbolKeys(container: unknown, isArray: boolean): boolean {
  if (typeof container !== "object" || container === null) {
    return true;
  }
  if (Object.getOwnPropertySymbols(container).length > 0) {
    return true;
  }
  if (!isArray) {
    return Object.keys(container).length > 0;
  }
  const len = (container as unknown[]).length;
  for (const key of Object.keys(container)) {
    if (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= len) {
      return true;
    }
  }
  return false;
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
    isPlainInspectRecord(params) &&
    Object.getOwnPropertySymbols(params).length === 0 &&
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
  preprocessFn: (rawVal: unknown) => unknown,
  postSchema: typeof JsonTypePostPreprocessSchema,
  validationSchema: typeof JsonTypeValidationSchema,
): Promise<JsonTypeInput> {
  const tupleUnwrapped = safeUnwrapInspectTupleParam(params);
  let preprocessed = preprocessFn(tupleUnwrapped);
  if (isPlainInspectRecord(preprocessed)) {
    preprocessed = await resolveAttachedSchemaPositionalShift(
      adapter,
      preprocessed,
      "path",
    );
    preprocessed = await resolveDottedTableColumnParam(adapter, preprocessed);
    return postSchema.parse(preprocessed);
  }
  return validationSchema.parse(preprocessed);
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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        input = await parseJsonInspectParams(
          adapter,
          params,
          preprocessJsonTypeInput,
          JsonTypePostPreprocessSchema,
          JsonTypeValidationSchema,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const path = input.path ?? "$";
        validateJsonReadPath(path, "json_type");

        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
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

        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let jsonValidCheck = `json_valid(${safeColumn})`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match && isJsonbSupported()) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            jsonValidCheck = `json_valid(${safeColumn}, 9)`;
          }
        }

        let sql = `SELECT CASE WHEN ${safeColumn} IS NULL THEN NULL WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN 'invalid' ELSE json_type(${safeColumn}, ?) END as type FROM ${safeTable}`;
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

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          types: result.rows?.map((r) => r["type"]),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        input = await parseJsonInspectParams(
          adapter,
          params,
          preprocessJsonArrayLengthInput,
          JsonArrayLengthPostPreprocessSchema,
          JsonArrayLengthValidationSchema,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const path = input.path ?? "$";
        validateJsonReadPath(path, "json_array_length");

        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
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

        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let jsonValidCheck = `json_valid(${safeColumn})`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match && isJsonbSupported()) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            jsonValidCheck = `json_valid(${safeColumn}, 9)`;
          }
        }

        let sql = `SELECT CASE WHEN ${safeColumn} IS NULL OR COALESCE(${jsonValidCheck}, 0) = 0 THEN NULL ELSE json_array_length(${safeColumn}, ?) END as length FROM ${safeTable}`;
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

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          lengths: result.rows?.map((r) => r["length"]),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
