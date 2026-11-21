/**
 * JSON Query & Validate Path Tools
 *
 * Query JSON data with path-based filters/projections and validate JSON path syntax.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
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
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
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
    handler: async (params: unknown, context: RequestContext) => {
      const queryParams: unknown[] = [];
      const isCodeMode = context.isCodeMode === true;
      let input: JsonQueryValidationInput;
      try {
        if (isCodeMode) {
          if (
            typeof params === "object" &&
            params !== null &&
            hasForbiddenCoreOwnKeys(params)
          ) {
            input = JsonQueryCodeModeValidationSchema.parse(
              INVALID_JSON_CORE_INPUT,
            );
          } else {
            const unwrapped = unwrapCleanJsonTupleOrMap(
              params,
              "query",
              unwrapJsonTupleOrMapParams,
            );
            if (typeof unwrapped === "symbol") {
              input = JsonQueryCodeModeValidationSchema.parse(
                INVALID_JSON_CORE_INPUT,
              );
            } else {
              const pre = preprocessJsonQueryInput(unwrapped, true);
              if (typeof pre === "symbol") {
                input = JsonQueryCodeModeValidationSchema.parse(
                  INVALID_JSON_CORE_INPUT,
                );
              } else {
                const canResolveDotted =
                  (pre["table"] === undefined ||
                    typeof pre["table"] === "string") &&
                  (pre["column"] === undefined ||
                    typeof pre["column"] === "string") &&
                  (pre["schema"] === undefined ||
                    typeof pre["schema"] === "string");
                const resolvedParams = canResolveDotted
                  ? await resolveDottedTableColumnParam(
                      adapter,
                      pre,
                      "selectPaths",
                    )
                  : pre;
                input = JsonQueryCodeModeValidationSchema.parse(resolvedParams);
              }
            }
          }
        } else {
          input = JsonQueryValidationSchema.parse(params);
        }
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
          isCodeMode,
        );
        const safeColumn = quoteSingleIdentifier(resolvedMainCol);

        const normalizedConditions = await resolveNormalizedConditions(
          adapter,
          input.table,
          resolvedTarget,
          input.conditions,
          isCodeMode,
        );

        const isValidExpr = isJsonbSupported()
          ? `json_error_position(${safeColumn}) = 0`
          : `json_valid(${safeColumn}) = 1`;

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
            throw new ValidationError(
              "filterPaths cannot have more than 50 keys to prevent exceeding database variable limits.",
              "VALIDATION_ERROR",
            );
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
