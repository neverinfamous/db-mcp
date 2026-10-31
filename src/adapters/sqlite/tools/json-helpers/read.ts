import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { getUniqueColumnNames, isDateObject, serializeJson } from "./helpers.js";
import { parseJsonValue, isJsonbSupported } from "../../json-utils.js";
import {
  JsonSelectOutputSchema,
  JsonSelectSchema,
  JsonQuerySchema,
  JsonValidatePathSchema,
  AnalyzeJsonSchemaSchema,
  type JsonSelectInput,
  type JsonQueryInput,
} from "../../schemas/json.js";
/**
 * JSON Read Tools
 *
 * Read-only JSON operations: select, query, validate path, analyze schema.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
  validateJsonPath,
} from "../../../../utils/index.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { quoteTableColumn } from "../core/convenience.js";
import { validateColumnExists } from "../column-validation.js";
import {
  JsonQueryOutputSchema,
  JsonValidatePathOutputSchema,
  AnalyzeJsonSchemaOutputSchema,
} from "../../schemas/json.js";

import { Buffer } from "node:buffer";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  findInvalidJsonJsValue,
  resolveConditionsPolymorphism,
  resolveDottedTableColumnParam,
  resolveNormalizedConditions,
  unwrapSinglePathParam,
  unwrapSingleStringFields,
} from "../json-operations/helpers.js";

function validateJsonReadPath(path: string, toolName: string): void {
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

function escapeJsonKeyForPath(key: string): string {
  if (key.includes("\x00")) {
    throw new ValidationError(
      "JSON path cannot contain null bytes",
      "INVALID_JSON_PATH",
      {
        suggestion: "Remove null bytes (\\x00) from the JSON path.",
      },
    );
  }
  return key.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function setOwnRowProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function appendFilterPathCondition(
  path: string,
  rawValue: unknown,
  safeColumn: string,
  isValidExpr: string,
  conditions: string[],
  queryParams: unknown[],
  depth = 0,
  seen = new WeakSet(),
): void {
  const isSetObj =
    rawValue instanceof Set ||
    Object.prototype.toString.call(rawValue) === "[object Set]";
  const isMapObj =
    rawValue instanceof Map ||
    Object.prototype.toString.call(rawValue) === "[object Map]";
  const isBigIntTypedArr =
    rawValue instanceof BigInt64Array ||
    rawValue instanceof BigUint64Array ||
    /^\[object Big(?:Int|Uint)64Array\]$/.test(
      Object.prototype.toString.call(rawValue),
    );
  if (
    (isSetObj || isMapObj) &&
    typeof rawValue === "object" &&
    rawValue !== null &&
    seen.has(rawValue)
  ) {
    throw new ValidationError(
      "Circular reference detected in JSON structure",
      "VALIDATION_ERROR",
      {
        suggestion: "Remove circular references before serialization.",
      },
    );
  }
  const value: unknown = isSetObj
    ? Array.from(rawValue as Iterable<unknown>)
    : isBigIntTypedArr
      ? Array.from(rawValue as Iterable<bigint>)
      : isMapObj
        ? Object.fromEntries(rawValue as Iterable<[unknown, unknown]>)
        : rawValue;

  if (value === null) {
    conditions.push(
      `CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = 'null' ELSE 0 END`,
    );
    queryParams.push(path);
  } else if (isDateObject(value)) {
    if (isNaN(value.getTime())) {
      throw new ValidationError("Invalid Date object in filterPaths", "VALIDATION_ERROR", {
        suggestion: "Ensure all Date objects are valid.",
      });
    }
    conditions.push(
      `CASE WHEN ${isValidExpr} THEN json_extract(${safeColumn}, ?) = ? ELSE 0 END`,
    );
    queryParams.push(path, value.toISOString());
  } else if (
    Buffer.isBuffer(value) ||
    value instanceof Uint8Array ||
    Object.prototype.toString.call(value) === "[object Uint8Array]"
  ) {
    const bufferVal = Buffer.isBuffer(value)
      ? value
      : Buffer.from(value as Uint8Array);
    const byteArrayJson = JSON.stringify(Array.from(bufferVal));
    try {
      const jsonStr = bufferVal.toString("utf8");
      const parsed = JSON.parse(jsonStr) as unknown;
      const subConds: string[] = [];
      const subParams: unknown[] = [];
      appendFilterPathCondition(
        path,
        parsed,
        safeColumn,
        isValidExpr,
        subConds,
        subParams,
        depth,
        seen,
      );
      if (subConds.length > 0) {
        conditions.push(
          `((${subConds.join(" AND ")}) OR (CASE WHEN ${isValidExpr} THEN (CASE WHEN json_type(${safeColumn}, ?) = 'array' THEN json(json_extract(${safeColumn}, ?)) ELSE NULL END) = json(?) ELSE 0 END))`,
        );
        queryParams.push(...subParams, path, path, byteArrayJson);
      }
    } catch {
      conditions.push(
        `CASE WHEN ${isValidExpr} THEN (json_extract(${safeColumn}, ?) = ? OR (CASE WHEN json_type(${safeColumn}, ?) = 'array' THEN json(json_extract(${safeColumn}, ?)) ELSE NULL END) = json(?)) ELSE 0 END`,
      );
      queryParams.push(
        path,
        bufferVal.toString("utf8"),
        path,
        path,
        byteArrayJson,
      );
    }
  } else if (typeof value === "string") {
    conditions.push(
      `CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = 'text' AND json_extract(${safeColumn}, ?) = ? ELSE 0 END`,
    );
    queryParams.push(path, path, value);
  } else if (typeof value === "boolean") {
    conditions.push(
      `CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = ? ELSE 0 END`,
    );
    queryParams.push(path, value ? "true" : "false");
  } else if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new ValidationError(
        "Filter value cannot be NaN or Infinity",
        "VALIDATION_ERROR",
        {
          suggestion: "Provide a finite number or null.",
        },
      );
    }
    conditions.push(
      `CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) IN ('integer', 'real') AND json_extract(${safeColumn}, ?) = ? ELSE 0 END`,
    );
    queryParams.push(path, path, value);
  } else if (typeof value === "bigint") {
    if (value < -9223372036854775808n || value > 9223372036854775807n) {
      throw new ValidationError(
        `BigInt value (${value.toString()}) exceeds SQLite 64-bit signed integer range`,
        "VALIDATION_ERROR",
        {
          suggestion: "Provide a 64-bit signed integer within range.",
        },
      );
    }
    conditions.push(
      `CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) IN ('integer', 'real') AND json_extract(${safeColumn}, ?) = ? ELSE 0 END`,
    );
    queryParams.push(path, path, value);
  } else if (Array.isArray(value)) {
    if (seen.has(value)) {
      throw new ValidationError(
        "Circular reference detected in JSON structure",
        "VALIDATION_ERROR",
        {
          suggestion: "Remove circular references before serialization.",
        },
      );
    }
    if (value.length === 0) {
      conditions.push(
        `CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = 'array' AND json_array_length(${safeColumn}, ?) = 0 ELSE 0 END`,
      );
      queryParams.push(path, path);
    } else if (value.length <= 20 && depth < 10 && queryParams.length < 500) {
      seen.add(value);
      if (
        (isSetObj || isMapObj) &&
        typeof rawValue === "object" &&
        rawValue !== null
      ) {
        seen.add(rawValue);
      }
      try {
        conditions.push(
          `CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = 'array' AND json_array_length(${safeColumn}, ?) = ? ELSE 0 END`,
        );
        queryParams.push(path, path, value.length);
        for (let i = 0; i < value.length; i++) {
          appendFilterPathCondition(
            `${path}[${i}]`,
            value[i] ?? null,
            safeColumn,
            isValidExpr,
            conditions,
            queryParams,
            depth + 1,
            seen,
          );
        }
      } finally {
        seen.delete(value);
        if (
          (isSetObj || isMapObj) &&
          typeof rawValue === "object" &&
          rawValue !== null
        ) {
          seen.delete(rawValue);
        }
      }
    } else {
      const jsonStr = serializeJson(value, { allowBigIntLiterals: true });
      conditions.push(
        `CASE WHEN ${isValidExpr} THEN (CASE WHEN json_type(${safeColumn}, ?) IN ('object', 'array') THEN json(json_extract(${safeColumn}, ?)) ELSE NULL END) = json(?) ELSE 0 END`,
      );
      queryParams.push(path, path, jsonStr);
    }
  } else if (
    isRecord(value) &&
    !ArrayBuffer.isView(value) &&
    !(value instanceof ArrayBuffer) &&
    Object.prototype.toString.call(value) !== "[object ArrayBuffer]"
  ) {
    if (seen.has(value)) {
      throw new ValidationError(
        "Circular reference detected in JSON structure",
        "VALIDATION_ERROR",
        {
          suggestion: "Remove circular references before serialization.",
        },
      );
    }
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    for (const [k] of entries) {
      if (k.includes("\x00")) {
        throw new ValidationError(
          "JSON path cannot contain null bytes",
          "INVALID_JSON_PATH",
          {
            suggestion: "Remove null bytes (\\x00) from the JSON path.",
          },
        );
      }
    }
    if (
      entries.length > 0 &&
      entries.length <= 20 &&
      depth < 10 &&
      queryParams.length < 500
    ) {
      seen.add(value);
      if (
        (isSetObj || isMapObj) &&
        typeof rawValue === "object" &&
        rawValue !== null
      ) {
        seen.add(rawValue);
      }
      try {
        const removePlaceholders = entries.map(() => "?").join(", ");
        conditions.push(
          `CASE WHEN ${isValidExpr} THEN (CASE WHEN json_type(${safeColumn}, ?) = 'object' THEN json(json_remove(json_extract(${safeColumn}, ?), ${removePlaceholders})) = '{}' ELSE 0 END) ELSE 0 END`,
        );
        queryParams.push(
          path,
          path,
          ...entries.map(([k]) => `$."${escapeJsonKeyForPath(k)}"`),
        );
        for (const [k, v] of entries) {
          const childPath = `${path}."${escapeJsonKeyForPath(k)}"`;
          appendFilterPathCondition(
            childPath,
            v,
            safeColumn,
            isValidExpr,
            conditions,
            queryParams,
            depth + 1,
            seen,
          );
        }
      } finally {
        seen.delete(value);
        if (
          (isSetObj || isMapObj) &&
          typeof rawValue === "object" &&
          rawValue !== null
        ) {
          seen.delete(rawValue);
        }
      }
    } else {
      const jsonStr = serializeJson(value, { allowBigIntLiterals: true });
      conditions.push(
        `CASE WHEN ${isValidExpr} THEN (CASE WHEN json_type(${safeColumn}, ?) IN ('object', 'array') THEN json(json_extract(${safeColumn}, ?)) ELSE NULL END) = json(?) ELSE 0 END`,
      );
      queryParams.push(path, path, jsonStr);
    }
  } else {
    const jsonStr = serializeJson(value, { allowBigIntLiterals: true });
    conditions.push(
      `CASE WHEN ${isValidExpr} THEN (CASE WHEN json_type(${safeColumn}, ?) IN ('object', 'array') THEN json(json_extract(${safeColumn}, ?)) ELSE NULL END) = json(?) ELSE 0 END`,
    );
    queryParams.push(path, path, jsonStr);
  }
}

/**
 * Collect plain-object elements from an array, descending into nested arrays
 * up to `maxDepth` levels. Samples at most 100 items per array level.
 */
function collectNestedObjects(
  arr: unknown[],
  maxDepth: number,
  currentDepth = 1,
  out: Record<string, unknown>[] = [],
): Record<string, unknown>[] {
  if (currentDepth > maxDepth) return out;
  const len = Math.min(arr.length, 100);
  for (let i = 0; i < len; i++) {
    const item: unknown = arr[i];
    if (Array.isArray(item)) {
      collectNestedObjects(item, maxDepth, currentDepth + 1, out);
    } else if (isRecord(item)) {
      out.push(item);
    }
  }
  return out;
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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input: JsonSelectInput;

      try {
        const selectAliasMap = {
          tableName: "table",
          name: "table",
          tbl: "table",
          columnName: "column",
          col: "column",
          field: "column",
          jsonColumn: "column",
          dataColumn: "column",
          path: "paths",
          selectPaths: "paths",
          selectPath: "paths",
          jsonPath: "paths",
          jsonPaths: "paths",
          keys: "paths",
          condition: "conditions",
          filter: "conditions",
          where: "whereClause",
          maxResults: "limit",
          maxRows: "limit",
          topK: "limit",
          skip: "offset",
          pageOffset: "offset",
        } as const;
        let aliasedParams: unknown = preprocessTableParams(
          unwrapSingleStringFields(
            resolveAliases(
              resolveConditionsPolymorphism(
                resolveAliases(params, selectAliasMap),
              ),
              selectAliasMap,
            ),
            ["table"],
          ),
        );
        aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          aliasedParams,
          "paths",
        );
        aliasedParams = resolveConditionsPolymorphism(
          unwrapSingleStringFields(aliasedParams, ["table", "column"]),
        );
        input = JsonSelectSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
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
        quoteTableColumn(
          input.column,
          resolvedTarget.table,
          resolvedTarget.schema,
        );
        const resolvedMainCol = await validateColumnExists(
          adapter,
          input.table,
          input.column,
        );
        const safeColumn = quoteSingleIdentifier(resolvedMainCol);

        const normalizedConditions = await resolveNormalizedConditions(
          adapter,
          input.table,
          resolvedTarget,
          input.conditions,
        );

        const isValidExpr = isJsonbSupported() ? `json_error_position(${safeColumn}) = 0` : `json_valid(${safeColumn}) = 1`;

        let selectClause: string;
        let valAliases: string[] = [];
        let typeAliases: string[] = [];
        const fullColAlias =
          resolvedMainCol === "__proto__" ? "__val_full" : resolvedMainCol;
        if (input.paths && input.paths.length > 0) {
          // Extract specific paths with meaningful column names
          const columnNames = getUniqueColumnNames(input.paths);
          valAliases = columnNames.map((col, i) => {
            if (col !== "__proto__") return col;
            let alias = `__val_${i}`;
            while (columnNames.includes(alias)) {
              alias += "_v";
            }
            return alias;
          });
          typeAliases = input.paths.map((_, i) => {
            let alias = `__type_${i}`;
            while (columnNames.includes(alias) || valAliases.includes(alias)) {
              alias += "_t";
            }
            return alias;
          });
          const extracts = input.paths.map((path, i) => {
            validateJsonReadPath(path, "json_select");
            queryParams.push(
              path,
              path,
              path,
              path,
              path,
              path,
              path,
              path,
            );
            const quotedColAlias = quoteSingleIdentifier(valAliases[i] ?? "value");
            const quotedTypeAlias = quoteSingleIdentifier(typeAliases[i] ?? `__type_${i}`);
            return `CASE WHEN ${isValidExpr} THEN (CASE WHEN typeof(json_extract(${safeColumn}, ?)) = 'blob' THEN json(json_extract(${safeColumn}, ?)) WHEN json_type(${safeColumn}, ?) = 'integer' AND (json_extract(${safeColumn}, ?) > 9007199254740991 OR json_extract(${safeColumn}, ?) < -9007199254740991) THEN (${safeColumn} -> ?) ELSE json_extract(${safeColumn}, ?) END) ELSE NULL END as ${quotedColAlias}, CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) ELSE NULL END as ${quotedTypeAlias}`;
          });
          selectClause = extracts.join(", ");
        } else {
          // Wrap with json() to ensure JSONB binary data is returned as readable text
          // This handles both text JSON (no-op) and JSONB (converts to text)
          // Protected against malformed JSON and corrupt/non-JSONB blobs
          const safeFullAlias = quoteSingleIdentifier(fullColAlias);
          selectClause = `CASE WHEN ${isValidExpr} THEN json(${safeColumn}) WHEN typeof(${safeColumn}) = 'blob' THEN NULL ELSE ${safeColumn} END as ${safeFullAlias}`;
        }

        let sql = `SELECT ${selectClause} FROM ${safeTable}`;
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

        const parsedRows =
          result.rows?.map((row) => {
            const parsedRow: Record<string, unknown> = {};
            if (input.paths && input.paths.length > 0) {
              const columnNames = getUniqueColumnNames(input.paths);
              for (let i = 0; i < columnNames.length; i++) {
                const colName = columnNames[i];
                const valAlias = valAliases[i];
                const typeAlias = typeAliases[i];
                if (!colName || !valAlias || !typeAlias) continue;
                const typeVal = row[typeAlias];
                let val: unknown = row[valAlias];
                
                if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
                  val = Buffer.isBuffer(val) ? val.toString("utf8") : Buffer.from(val).toString("utf8");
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
            } else {
              for (const key in row) {
                if (Object.prototype.hasOwnProperty.call(row, key)) {
                  const cellVal = row[key];
                  const outKey =
                    key === fullColAlias ? resolvedMainCol : key;
                  setOwnRowProperty(
                    parsedRow,
                    outKey,
                    Buffer.isBuffer(cellVal) || cellVal instanceof Uint8Array
                      ? null
                      : parseJsonValue(cellVal),
                  );
                }
              }
            }
            return parsedRow;
          }) ?? [];

        return {
          success: true,
          rowCount: parsedRows.length,
          rows: parsedRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input: JsonQueryInput;
      try {
        const queryAliasMap = {
          tableName: "table",
          name: "table",
          tbl: "table",
          columnName: "column",
          col: "column",
          field: "column",
          jsonColumn: "column",
          dataColumn: "column",
          filters: "filterPaths",
          paths: "selectPaths",
          path: "selectPaths",
          selectPath: "selectPaths",
          jsonPath: "selectPaths",
          jsonPaths: "selectPaths",
          keys: "selectPaths",
          condition: "conditions",
          filter: "conditions",
          where: "whereClause",
          maxResults: "limit",
          maxRows: "limit",
          topK: "limit",
          skip: "offset",
          pageOffset: "offset",
        } as const;
        let aliasedParams: unknown = preprocessTableParams(
          unwrapSingleStringFields(
            resolveAliases(
              resolveConditionsPolymorphism(
                resolveAliases(params, queryAliasMap),
              ),
              queryAliasMap,
            ),
            ["table"],
          ),
        );
        aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          aliasedParams,
          "selectPaths",
        );
        aliasedParams = resolveConditionsPolymorphism(
          unwrapSingleStringFields(aliasedParams, ["table", "column"]),
        );
        input = JsonQuerySchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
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
        quoteTableColumn(
          input.column,
          resolvedTarget.table,
          resolvedTarget.schema,
        );
        const resolvedMainCol = await validateColumnExists(
          adapter,
          input.table,
          input.column,
        );
        const safeColumn = quoteSingleIdentifier(resolvedMainCol);

        const normalizedConditions = await resolveNormalizedConditions(
          adapter,
          input.table,
          resolvedTarget,
          input.conditions,
        );
        
        const isValidExpr = isJsonbSupported() ? `json_error_position(${safeColumn}) = 0` : `json_valid(${safeColumn}) = 1`;
        
        // Build select clause with meaningful column names
        let selectClause: string;
        let valAliases: string[] = [];
        let typeAliases: string[] = [];
        const fullColAlias =
          resolvedMainCol === "__proto__" ? "__val_full" : resolvedMainCol;
        if (input.selectPaths && input.selectPaths.length > 0) {
          const columnNames = getUniqueColumnNames(input.selectPaths);
          valAliases = columnNames.map((col, i) => {
            if (col !== "__proto__") return col;
            let alias = `__val_${i}`;
            while (columnNames.includes(alias)) {
              alias += "_v";
            }
            return alias;
          });
          typeAliases = input.selectPaths.map((_, i) => {
            let alias = `__type_${i}`;
            while (columnNames.includes(alias) || valAliases.includes(alias)) {
              alias += "_t";
            }
            return alias;
          });
          const extracts = input.selectPaths.map((path, i) => {
            validateJsonReadPath(path, "json_query");
            queryParams.push(
              path,
              path,
              path,
              path,
              path,
              path,
              path,
              path,
            );
            const quotedColAlias = quoteSingleIdentifier(valAliases[i] ?? "value");
            const quotedTypeAlias = quoteSingleIdentifier(typeAliases[i] ?? `__type_${i}`);
            return `CASE WHEN ${isValidExpr} THEN (CASE WHEN typeof(json_extract(${safeColumn}, ?)) = 'blob' THEN json(json_extract(${safeColumn}, ?)) WHEN json_type(${safeColumn}, ?) = 'integer' AND (json_extract(${safeColumn}, ?) > 9007199254740991 OR json_extract(${safeColumn}, ?) < -9007199254740991) THEN (${safeColumn} -> ?) ELSE json_extract(${safeColumn}, ?) END) ELSE NULL END as ${quotedColAlias}, CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) ELSE NULL END as ${quotedTypeAlias}`;
          });
          selectClause = extracts.join(", ");
        } else {
          // Wrap with json() to ensure JSONB binary data is returned as text
          const safeFullAlias = quoteSingleIdentifier(fullColAlias);
          selectClause = `CASE WHEN ${isValidExpr} THEN json(${safeColumn}) WHEN typeof(${safeColumn}) = 'blob' THEN NULL ELSE ${safeColumn} END as ${safeFullAlias}`;
        }

        // Build where clause from filters
        const conditions: string[] = [];
        if (
          input.filterPaths !== undefined &&
          input.filterPaths !== null &&
          typeof input.filterPaths === "object" &&
          !Array.isArray(input.filterPaths)
        ) {
          const filterEntries = Object.entries(input.filterPaths ?? {});
          if (filterEntries.length > 50) {
             throw new ValidationError("filterPaths cannot have more than 50 keys to prevent exceeding database variable limits.", "VALIDATION_ERROR");
          }
          for (const [path, value] of filterEntries) {
            if (value === undefined) continue;
            const normalizedFilterPath =
              path.trim().startsWith("$") ? path.trim() : path;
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

        let sql = `SELECT ${selectClause} FROM ${safeTable}`;
        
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

        const parsedRows =
          result.rows?.map((row) => {
            const parsedRow: Record<string, unknown> = {};
            if (input.selectPaths && input.selectPaths.length > 0) {
              const columnNames = getUniqueColumnNames(input.selectPaths);
              for (let i = 0; i < columnNames.length; i++) {
                const colName = columnNames[i];
                const valAlias = valAliases[i];
                const typeAlias = typeAliases[i];
                if (!colName || !valAlias || !typeAlias) continue;
                const typeVal = row[typeAlias];
                let val: unknown = row[valAlias];
                
                if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
                  val = Buffer.isBuffer(val) ? val.toString("utf8") : Buffer.from(val).toString("utf8");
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
            } else {
              for (const key in row) {
                if (Object.prototype.hasOwnProperty.call(row, key)) {
                  const cellVal = row[key];
                  const outKey =
                    key === fullColAlias ? resolvedMainCol : key;
                  setOwnRowProperty(
                    parsedRow,
                    outKey,
                    Buffer.isBuffer(cellVal) || cellVal instanceof Uint8Array
                      ? null
                      : parseJsonValue(cellVal),
                  );
                }
              }
            }
            return parsedRow;
          }) ?? [];

        return {
          success: true,
          rowCount: parsedRows.length,
          rows: parsedRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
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
    handler: (params: unknown, _context: RequestContext) => {
      let input;
      try {
        const aliasedParams = unwrapSinglePathParam(
          resolveAliases(params, {
            jsonPath: "path",
            json_path: "path",
            paths: "path",
            selectPath: "path",
            select_path: "path",
            targetPath: "path",
            target_path: "path",
            objectPath: "path",
            object_path: "path",
            arrayPath: "path",
            array_path: "path",
            expr: "path",
            expression: "path",
          }),
        );
        input = JsonValidatePathSchema.parse(aliasedParams);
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

function inferStringFormat(str: string): string {
  const isoDateTimeMatch =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/.exec(
      str,
    );
  if (isoDateTimeMatch) {
    const year = Number(isoDateTimeMatch[1]);
    const month = Number(isoDateTimeMatch[2]);
    const day = Number(isoDateTimeMatch[3]);
    const hour = Number(isoDateTimeMatch[4]);
    const min = Number(isoDateTimeMatch[5]);
    const sec = Number(isoDateTimeMatch[6]);
    const d = new Date(Date.UTC(year, month - 1, day, hour, min, sec));
    if (
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31 &&
      hour >= 0 &&
      hour <= 23 &&
      min >= 0 &&
      min <= 59 &&
      sec >= 0 &&
      sec <= 59 &&
      d.getUTCFullYear() === year &&
      d.getUTCMonth() === month - 1 &&
      d.getUTCDate() === day
    ) {
      return "datetime";
    }
    return "string";
  }
  const isoDateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (isoDateMatch) {
    const year = Number(isoDateMatch[1]);
    const month = Number(isoDateMatch[2]);
    const day = Number(isoDateMatch[3]);
    const d = new Date(Date.UTC(year, month - 1, day));
    if (
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31 &&
      d.getUTCFullYear() === year &&
      d.getUTCMonth() === month - 1 &&
      d.getUTCDate() === day
    ) {
      return "date";
    }
    return "string";
  }
  return "string";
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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        let aliasedParams: unknown = unwrapSingleStringFields(
          preprocessTableParams(
            resolveAliases(params, {
              tableName: "table",
              name: "table",
              tbl: "table",
              collection: "table",
              collectionName: "table",
              columnName: "column",
              col: "column",
              field: "column",
              jsonColumn: "column",
              dataColumn: "column",
              limit: "sampleSize",
              sample: "sampleSize",
              maxRows: "sampleSize",
              maxResults: "sampleSize",
              topK: "sampleSize",
              sample_size: "sampleSize",
            }),
          ),
          ["table", "column"],
        );
        if (isRecord(aliasedParams)) {
          const splitLastUnquotedDot = (
            ref: string,
          ): { prefix: string; suffix: string } | null => {
            let inQuote: string | null = null;
            let lastDot = -1;
            for (let i = 0; i < ref.length; i++) {
              const ch = ref[i];
              if (inQuote !== null) {
                if (ch === inQuote) {
                  if (i + 1 < ref.length && ref[i + 1] === inQuote) {
                    i++;
                  } else {
                    inQuote = null;
                  }
                } else if (inQuote === "[" && ch === "]") {
                  inQuote = null;
                }
              } else if (
                ch === '"' ||
                ch === "'" ||
                ch === "`" ||
                ch === "["
              ) {
                inQuote = ch;
              } else if (ch === ".") {
                lastDot = i;
              }
            }
            if (lastDot <= 0 || lastDot >= ref.length - 1) return null;
            return {
              prefix: ref.slice(0, lastDot).trim(),
              suffix: ref.slice(lastDot + 1).trim(),
            };
          };

          if (
            typeof aliasedParams["table"] === "string" &&
            typeof aliasedParams["column"] === "string" &&
            typeof aliasedParams["sampleSize"] === "string"
          ) {
            const sampleTrimmed = aliasedParams["sampleSize"].trim();
            const tblRef = aliasedParams["table"].trim();
            if (
              sampleTrimmed !== "" &&
              isNaN(Number(sampleTrimmed)) &&
              parseTableReference(tblRef).schema === undefined
            ) {
              const candidateSchema = unquoteIdentifier(tblRef).trim();
              let isAttachedSchema = false;
              try {
                const dbList = await adapter.executeReadQuery(
                  "PRAGMA database_list",
                  [],
                );
                isAttachedSchema = (dbList.rows ?? []).some(
                  (r) =>
                    typeof r["name"] === "string" &&
                    r["name"].toLowerCase() === candidateSchema.toLowerCase(),
                );
              } catch {
                isAttachedSchema = false;
              }
              if (isAttachedSchema) {
                const rawTbl = unquoteIdentifier(
                  aliasedParams["column"].trim(),
                );
                const isSimple =
                  /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(candidateSchema) &&
                  /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl);
                aliasedParams = {
                  ...aliasedParams,
                  table: isSimple
                    ? `${candidateSchema}.${rawTbl}`
                    : `"${candidateSchema.replace(/"/g, '""')}"."${rawTbl.replace(/"/g, '""')}"`,
                  column: sampleTrimmed,
                  sampleSize: undefined,
                };
              }
            }
          } else if (
            typeof aliasedParams["table"] === "string" &&
            (aliasedParams["column"] === undefined ||
              typeof aliasedParams["column"] === "number" ||
              typeof aliasedParams["column"] === "bigint" ||
              (typeof aliasedParams["column"] === "string" &&
                /^-?\d+$/.test(aliasedParams["column"].trim())))
          ) {
            const split = splitLastUnquotedDot(aliasedParams["table"].trim());
            if (split !== null) {
              const directExists = await validateConvenienceTableExists(
                adapter,
                aliasedParams["table"],
              );
              if (directExists !== null) {
                const prefixExists = await validateConvenienceTableExists(
                  adapter,
                  split.prefix,
                );
                if (prefixExists === null) {
                  const nextParams: Record<string, unknown> = {
                    ...aliasedParams,
                    table: split.prefix,
                    column: split.suffix,
                  };
                  if (
                    aliasedParams["column"] !== undefined &&
                    aliasedParams["sampleSize"] === undefined
                  ) {
                    nextParams["sampleSize"] = aliasedParams["column"];
                  }
                  aliasedParams = nextParams;
                }
              }
            }
          } else if (
            aliasedParams["table"] === undefined &&
            typeof aliasedParams["column"] === "string"
          ) {
            const split = splitLastUnquotedDot(aliasedParams["column"].trim());
            if (split !== null) {
              const prefixExists = await validateConvenienceTableExists(
                adapter,
                split.prefix,
              );
              if (prefixExists === null) {
                aliasedParams = {
                  ...aliasedParams,
                  table: split.prefix,
                  column: split.suffix,
                };
              }
            }
          }
        }
        input = AnalyzeJsonSchemaSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate table and column names consistently with other JSON read tools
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
        quoteTableColumn(
          input.column,
          resolvedTarget.table,
          resolvedTarget.schema,
        );
        const resolvedMainCol = await validateColumnExists(
          adapter,
          input.table,
          input.column,
        );
        const safeColumn = quoteSingleIdentifier(resolvedMainCol);

        const isValidExpr = isJsonbSupported()
          ? `json_valid(${safeColumn}, 9) = 1`
          : `json_valid(${safeColumn}) = 1`;

        // Sample rows - safely handle both text JSON and JSONB blobs without aborting on malformed blobs
        const sql = `SELECT CASE WHEN ${isValidExpr} THEN json(${safeColumn}) ELSE NULL END as json_data, ${isValidExpr} as is_valid FROM ${safeTable} LIMIT ${input.sampleSize}`;
        const result = await adapter.executeReadQuery(sql, queryParams);

        // Infer schema
        interface PropertyType { type: string; nullable: boolean; count: number; itemType?: string; properties?: Record<string, PropertyType> }
        const properties: Record<string, PropertyType> = {};
        const objectCounts = new WeakMap<Record<string, PropertyType>, number>();
        objectCounts.set(properties, 0);
        let nullCount = 0;
        let errorCount = 0;
        let rootType = "unknown";
        let rootItemType: string | undefined;

        const rows = result.rows ?? [];
        for (let i = 0; i < rows.length; i++) {
          if (i > 0 && i % 500 === 0) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          const row = rows[i];
          if (!row) continue;
          const jsonData = row["json_data"];
          const isValid = row["is_valid"];
          
          if (isValid === 0) {
            errorCount++;
            continue;
          }
          
          if (jsonData === null || jsonData === undefined) {
            nullCount++;
            continue;
          }

          try {
            const jsonStr = Buffer.isBuffer(jsonData) 
              ? jsonData.toString("utf8") 
              : (jsonData instanceof Uint8Array ? Buffer.from(jsonData).toString("utf8") : jsonData);
            const parsed: unknown =
              typeof jsonStr === "string" ? JSON.parse(jsonStr) : jsonStr;

            if (parsed === null) {
              nullCount++;
              continue;
            }
            if (findInvalidJsonJsValue(parsed) !== null) {
              errorCount++;
              continue;
            }

            let currentRootType: string;
            if (Array.isArray(parsed)) {
              currentRootType = "array";
              if (parsed.length > 0) {
                let currentItemType = "null";
                const len = Math.min(parsed.length, 100);
                for (let j = 0; j < len; j++) {
                  let nextItemType: string;
                  const rootItem: unknown = parsed[j];
                  if (rootItem === null) {
                    nextItemType = "null";
                  } else if (Array.isArray(rootItem)) {
                    nextItemType = "array";
                  } else if (typeof rootItem === "string") {
                    nextItemType = inferStringFormat(rootItem);
                  } else {
                    nextItemType = typeof rootItem;
                  }
                  
                  if (currentItemType === "null") {
                    currentItemType = nextItemType;
                  } else if (nextItemType !== "null" && nextItemType !== currentItemType) {
                    currentItemType = "mixed";
                    break;
                  }
                }
                if (!rootItemType || rootItemType === "null") {
                  rootItemType = currentItemType;
                } else if (rootItemType !== currentItemType && currentItemType !== "null") {
                  rootItemType = "mixed";
                }
              }
            } else if (typeof parsed === "string") {
              currentRootType = inferStringFormat(parsed);
            } else {
              currentRootType = typeof parsed;
            }

            if (rootType === "unknown" || rootType === "null") {
              rootType = currentRootType;
            } else if (rootType !== currentRootType && currentRootType !== "null") {
              rootType = "mixed";
            }


            const MAX_DEPTH = 10;
            const analyzeObject = (
              obj: Record<string, unknown>,
              targetProps: Record<string, PropertyType>,
              depth: number
            ): void => {
              objectCounts.set(targetProps, (objectCounts.get(targetProps) ?? 0) + 1);
              if (depth > MAX_DEPTH) return;
              let propCount = Object.keys(targetProps).length;
              for (const key in obj) {
                if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
                if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
                
                if (!Object.prototype.hasOwnProperty.call(targetProps, key)) {
                  if (propCount >= 100) continue;
                  propCount++;
                  Object.defineProperty(targetProps, key, {
                    value: {
                      type: "unknown",
                      nullable: false,
                      count: 0,
                    },
                    writable: true,
                    enumerable: true,
                    configurable: true,
                  });
                }

                const propInfo = targetProps[key];
                if (!propInfo) continue;
                const value = obj[key];
                propInfo.count++;

                let valueType: string;
                if (value === null) {
                  valueType = "null";
                  propInfo.nullable = true;
                } else if (Array.isArray(value)) {
                  valueType = "array";
                  if (value.length > 0) {
                    let currentItemType = "null";
                    const len = Math.min(value.length, 100);
                    for (let j = 0; j < len; j++) {
                      let nextItemType: string;
                      const item: unknown = value[j];
                      if (item === null) {
                        nextItemType = "null";
                      } else if (Array.isArray(item)) {
                        nextItemType = "array";
                      } else if (typeof item === "string") {
                        nextItemType = inferStringFormat(item);
                      } else {
                        nextItemType = typeof item;
                      }
                      
                      if (currentItemType === "null") {
                        currentItemType = nextItemType;
                      } else if (nextItemType !== "null" && nextItemType !== currentItemType) {
                        currentItemType = "mixed";
                        break;
                      }
                    }
                    if (!propInfo.itemType || propInfo.itemType === "null") {
                      propInfo.itemType = currentItemType;
                    } else if (propInfo.itemType !== currentItemType && currentItemType !== "null") {
                      propInfo.itemType = "mixed";
                    }
                  }
                } else if (typeof value === "string") {
                  valueType = inferStringFormat(value);
                } else {
                  valueType = typeof value;
                }

                if (propInfo.type === "unknown" || propInfo.type === "null") {
                  propInfo.type = valueType;
                } else if (
                  propInfo.type !== valueType &&
                  valueType !== "null"
                ) {
                  propInfo.type = "mixed";
                }

                if (isRecord(value)) {
                  propInfo.properties ??= {};
                  analyzeObject(value, propInfo.properties, depth + 1);
                } else if (Array.isArray(value)) {
                  // relative depth from here
                  const objectsInArray = collectNestedObjects(value, 10);
                  for (const item of objectsInArray) {
                    propInfo.properties ??= {};
                    analyzeObject(item, propInfo.properties, depth + 1);
                  }
                }
              }
            };

            if (isRecord(parsed)) {
              analyzeObject(parsed, properties, 1);
            } else if (Array.isArray(parsed)) {
              const objectsInArray = collectNestedObjects(parsed, MAX_DEPTH);
              for (const item of objectsInArray) {
                analyzeObject(item, properties, 1);
              }
            }
          } catch {
            errorCount++;
          }
        }

        const sampleSize = result.rows?.length ?? 0;
        const validJsonCount = sampleSize - nullCount - errorCount;

        if (sampleSize > 0 && validJsonCount === 0 && errorCount > 0) {
          throw new ValidationError(
            `Column '${input.column}' does not contain any valid JSON in the sampled rows`,
            "MALFORMED_JSON",
            { suggestion: "Verify that the column contains valid JSON data." }
          );
        }

        // Mark missing properties as nullable (recursively)
        const markNullable = (props: Record<string, PropertyType>, parentCount: number): void => {
          for (const prop of Object.values(props)) {
            if (prop.count < parentCount) {
              prop.nullable = true;
            }
            if (prop.properties) {
              markNullable(prop.properties, objectCounts.get(prop.properties) ?? prop.count);
            }
          }
        };
        
        markNullable(properties, objectCounts.get(properties) ?? (sampleSize - nullCount - errorCount));

        return {
          success: true,
          schema: {
            type: rootType === "unknown" ? "object" : rootType,
            itemType: rootItemType,
            properties,
            sampleSize,
            nullCount,
            errorCount,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
