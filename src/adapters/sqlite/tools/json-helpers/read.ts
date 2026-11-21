/**
 * JSON Read Tools
 *
 * Read-only JSON operations: select, query, validate path, analyze schema.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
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
import { formatHandlerError } from "../../../../utils/errors/index.js";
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
    handler: async (params: unknown, context: RequestContext) => {
      const queryParams: unknown[] = [];
      const isCodeMode = context.isCodeMode === true;
      let input: JsonSelectValidationInput;

      try {
        if (isCodeMode) {
          if (
            typeof params === "object" &&
            params !== null &&
            hasForbiddenCoreOwnKeys(params)
          ) {
            input = JsonSelectCodeModeValidationSchema.parse(
              INVALID_JSON_CORE_INPUT,
            );
          } else {
            const unwrapped = unwrapCleanJsonTupleOrMap(
              params,
              "select",
              unwrapJsonTupleOrMapParams,
            );
            if (typeof unwrapped === "symbol") {
              input = JsonSelectCodeModeValidationSchema.parse(
                INVALID_JSON_CORE_INPUT,
              );
            } else {
              const pre = preprocessJsonSelectInput(unwrapped, true);
              if (typeof pre === "symbol") {
                input = JsonSelectCodeModeValidationSchema.parse(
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
                  ? await resolveDottedTableColumnParam(adapter, pre, "paths")
                  : pre;
                input = JsonSelectCodeModeValidationSchema.parse(resolvedParams);
              }
            }
          }
        } else {
          input = JsonSelectValidationSchema.parse(params);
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
