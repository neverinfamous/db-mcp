/**
 * JSON Validate & Extract Tools
 *
 * Validate JSON string and extract value from JSON column.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  ValidateJsonSchema,
  JsonExtractSchema,
  JsonValidOutputSchema,
  JsonExtractOutputSchema,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { isJsonbSupported, parseJsonValue } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { serializeJson } from "../json-helpers/helpers.js";
import { resolveAliases } from "../../types.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  toBinaryOrStringInput,
  findInvalidJsonJsValue,
  resolveConditionsPolymorphism,
  unwrapSinglePathParam,
  unwrapSingleStringFields,
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
} from "./helpers.js";
import { validateJsonReadPath } from "./inspect.js";
import { Buffer } from "node:buffer";

const JSON_INPUT_OPTION_KEYS = new Set([
  "json",
  "data",
  "value",
  "text",
  "str",
  "input",
  "doc",
  "document",
]);

export function normalizeSingleJsonInputParam(params: unknown): unknown {
  if (
    typeof params === "object" &&
    params !== null &&
    Object.prototype.toString.call(params) !== "[object Object]"
  ) {
    return { json: params };
  }
  if (
    isRecord(params) &&
    toBinaryOrStringInput(params) === undefined &&
    Object.keys(params).length > 1
  ) {
    return { json: params };
  }
  if (
    isRecord(params) &&
    toBinaryOrStringInput(params) === undefined &&
    Object.keys(params).length === 1 &&
    !Object.keys(params).some((k) => JSON_INPUT_OPTION_KEYS.has(k))
  ) {
    return { json: params };
  }
  return params;
}

/**
 * Validate JSON string
 */
export function createValidateJsonTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_valid",
    description: "Check if a string is valid JSON.",
    group: "json",
    inputSchema: ValidateJsonSchema,
    outputSchema: JsonValidOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Validate JSON"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;

      try {
        const aliasedParams = resolveAliases(
          normalizeSingleJsonInputParam(params),
          {
            data: "json",
            value: "json",
            text: "json",
            str: "json",
            input: "json",
            doc: "json",
            document: "json",
          },
        );
        if (!isRecord(aliasedParams) || aliasedParams["json"] === undefined) {
          throw new ValidationError(
            "Missing required parameter: json",
            "VALIDATION_ERROR",
            {
              suggestion: "Provide a JSON string, object, or buffer to validate.",
            },
          );
        }
        input = ValidateJsonSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const invalidJsMsg = findInvalidJsonJsValue(input.json);
        if (invalidJsMsg !== null) {
          return {
            success: true,
            valid: false,
            message: invalidJsMsg,
          };
        }

        const directVal = toBinaryOrStringInput(input.json);
        const valueToTest = directVal ?? serializeJson(input.json);

        const useJsonb = isJsonbSupported();
        const sql = useJsonb
          ? `SELECT json_valid(?, 9) as valid, json_error_position(?) as pos`
          : `SELECT json_valid(?) as valid`;
        const queryParams = useJsonb ? [valueToTest, valueToTest] : [valueToTest];
        const result = await adapter.executeReadQuery(sql, queryParams);
        const validVal = result.rows?.[0]?.["valid"];
        const isValid = typeof validVal === "number" && validVal !== 0;

        let message = isValid ? "Valid JSON" : "Invalid JSON";
        if (!isValid) {
          const pos = useJsonb ? result.rows?.[0]?.["pos"] : undefined;
          if (typeof pos === "number" && pos > 0) {
            message = `Invalid JSON at character ${pos}`;
          } else if (typeof valueToTest === "string" && valueToTest.length > 0) {
            try {
              JSON.parse(valueToTest);
            } catch (parseErr: unknown) {
              if (parseErr instanceof Error) {
                const posMatch = /at position (\d+)/i.exec(parseErr.message);
                if (posMatch?.[1] !== undefined) {
                  const charPos = Number(posMatch[1]) + 1;
                  if (Number.isFinite(charPos) && charPos > 0) {
                    message = `Invalid JSON at character ${charPos}`;
                  }
                } else if (/unexpected end of json input/i.test(parseErr.message)) {
                  message = `Invalid JSON at character ${valueToTest.length + 1}`;
                } else {
                  const tokenMatch = /^Unexpected token '(.)'/.exec(
                    parseErr.message,
                  );
                  if (tokenMatch?.[1] !== undefined) {
                    const idx = valueToTest.indexOf(tokenMatch[1]);
                    if (idx >= 0) {
                      message = `Invalid JSON at character ${idx + 1}`;
                    }
                  }
                }
              }
            }
          }
        }

        return {
          success: true,
          valid: isValid,
          message,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Extract value from JSON
 */
export function createJsonExtractTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_extract",
    description:
      "Extract a value from a JSON column at the specified path using json_extract().",
    group: "json",
    inputSchema: JsonExtractSchema,
    outputSchema: JsonExtractOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Extract"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        let aliasedParams = unwrapSingleStringFields(
          preprocessTableParams(
            resolveConditionsPolymorphism(
              resolveAliases(params, {
                tableName: "table",
                name: "table",
                tbl: "table",
                columnName: "column",
                col: "column",
                field: "column",
                jsonColumn: "column",
                dataColumn: "column",
                jsonPath: "path",
                selectPath: "path",
                selectPaths: "path",
                paths: "path",
                expr: "path",
                expression: "path",
                targetPath: "path",
                objectPath: "path",
                arrayPath: "path",
                condition: "conditions",
                filter: "conditions",
                where: "whereClause",
                maxResults: "limit",
                maxRows: "limit",
                topK: "limit",
                skip: "offset",
                pageOffset: "offset",
              }),
            ),
          ),
          ["table", "column"],
        );
        aliasedParams = unwrapSinglePathParam(aliasedParams);
        aliasedParams = await resolveAttachedSchemaPositionalShift(
          adapter,
          aliasedParams,
          "path",
        );
        aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          aliasedParams,
        );
        input = JsonExtractSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const extractPath = input.path ?? "$";
        validateJsonReadPath(extractPath, "json_extract");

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

        let sql = `SELECT CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN NULL WHEN typeof(json_extract(${safeColumn}, ?)) = 'blob' THEN json(json_extract(${safeColumn}, ?)) WHEN json_type(${safeColumn}, ?) = 'integer' AND (json_extract(${safeColumn}, ?) > 9007199254740991 OR json_extract(${safeColumn}, ?) < -9007199254740991) THEN (${safeColumn} -> ?) ELSE json_extract(${safeColumn}, ?) END as value, CASE WHEN ${safeColumn} IS NULL THEN NULL WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN 'invalid' ELSE json_type(${safeColumn}, ?) END as type FROM ${safeTable}`;
        queryParams.push(
          extractPath,
          extractPath,
          extractPath,
          extractPath,
          extractPath,
          extractPath,
          extractPath,
          extractPath,
        );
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
          values: result.rows?.map((r) => {
            const type = r["type"];
            let val = r["value"];

            if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
              val = Buffer.isBuffer(val)
                ? val.toString("utf8")
                : Buffer.from(val).toString("utf8");
            }

            if (type === null) return null;
            if (type === "null") return null;
            if (type === "true") return true;
            if (type === "false") return false;
            if (type === "invalid") return null;
            if (type === "text") return val;
            if (type === "object" || type === "array") {
              return parseJsonValue(val);
            }
            return val;
          }),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
