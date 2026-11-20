/**
 * JSON Transform Tools
 *
 * Pretty print, JSONB conversion, storage analysis, column normalization.
 */

import crypto from "crypto";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  INVALID_JSON_CORE_INPUT,
  JSON_PRETTY_OPTION_KEYS,
  JsonPrettyCodeModeValidationSchema,
  JsonPrettyOutputSchema,
  JsonPrettySchema,
  JsonPrettyValidationSchema,
  preprocessJsonPrettyInput,
} from "../../schemas/json.js";
import { hasForbiddenCoreOwnKeys } from "../../schemas/core/queries-direct-preprocess.js";
import { Buffer } from "node:buffer";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { isDateObject, serializeJson } from "../json-helpers/helpers.js";
import {
  toBinaryOrStringInput,
  findInvalidJsonJsValue,
} from "./helpers.js";

export { createJsonbConvertTool } from "./jsonb-convert.js";
export { createJsonStorageInfoTool } from "./storage-info.js";
export {
  collectNormalizedRowUpdates,
  executeNormalizedColumnBatch,
  type RowUpdateItem,
} from "./normalize-column-batch.js";
export { createJsonNormalizeColumnTool } from "./normalize-column.js";

export function normalizeSingleJsonInputParam(params: unknown): unknown {
  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return params;
  }
  if (
    typeof params === "object" &&
    params !== null &&
    Object.prototype.toString.call(params) !== "[object Object]"
  ) {
    return { json: params };
  }
  if (
    isPlainZeroArgObject(params) &&
    isRecord(params) &&
    toBinaryOrStringInput(params) === undefined &&
    Object.keys(params).some((k) => !JSON_PRETTY_OPTION_KEYS.has(k))
  ) {
    return { json: params };
  }
  return params;
}

export async function hasOccVersionColumn(
  adapter: SqliteAdapter,
  table: string,
  schema: string,
): Promise<boolean> {
  try {
    const res = await adapter.executeReadQuery(
      "SELECT name FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = '_version' LIMIT 1",
      [table, schema],
    );
    return (res.rows ?? []).some(
      (r) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === "_version",
    );
  } catch {
    return false;
  }
}

export function prettyPrintJsonString(jsonStr: string): string {
  const marker = `__BIGINT_${crypto.randomUUID().replace(/-/g, "")}_`;
  const parsed: unknown = JSON.parse(
    jsonStr,
    (_key: string, value: unknown, context?: { source?: string }) => {
      if (
        context?.source &&
        /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(context.source)
      ) {
        return `${marker}${context.source}__`;
      }
      return value;
    },
  );
  let pretty = JSON.stringify(parsed, null, 2);
  const regex = new RegExp(
    `"${marker}(-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)__"`,
    "g",
  );
  pretty = pretty.replace(regex, "$1");
  return pretty;
}

export function createJsonPrettyTool(adapter?: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_pretty",
    description: "Format JSON string with indentation for readability.",
    group: "json",
    inputSchema: JsonPrettySchema,
    outputSchema: JsonPrettyOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Pretty"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input;

      try {
        if (isCodeMode) {
          if (
            typeof params === "object" &&
            params !== null &&
            hasForbiddenCoreOwnKeys(params)
          ) {
            input = JsonPrettyCodeModeValidationSchema.parse(
              INVALID_JSON_CORE_INPUT,
            );
          } else {
            const pre = preprocessJsonPrettyInput(
              normalizeSingleJsonInputParam(params),
              true,
            );
            if (
              pre !== INVALID_JSON_CORE_INPUT &&
              isRecord(pre) &&
              pre["json"] === undefined &&
              Object.keys(pre).length === 0
            ) {
              throw new ValidationError(
                "Missing required parameter: json",
                "VALIDATION_ERROR",
                {
                  suggestion:
                    "Provide a JSON string, object, or buffer to format.",
                },
              );
            }
            input = JsonPrettyCodeModeValidationSchema.parse(pre);
          }
        } else {
          if (
            isPlainZeroArgObject(params) &&
            isRecord(params) &&
            !hasForbiddenCoreOwnKeys(params) &&
            Object.keys(params).every((k) => JSON_PRETTY_OPTION_KEYS.has(k)) &&
            Object.values(params).every((v) => v === undefined)
          ) {
            throw new ValidationError(
              "Missing required parameter: json",
              "VALIDATION_ERROR",
              {
                suggestion:
                  "Provide a JSON string, object, or buffer to format.",
              },
            );
          }
          input = JsonPrettyValidationSchema.parse(params);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const rawJson = input.json;
        let jsonStr: string;

        if (typeof rawJson === "string") {
          jsonStr = rawJson;
        } else {
          const binaryVal = toBinaryOrStringInput(rawJson);
          if (binaryVal !== undefined && typeof binaryVal !== "string") {
            const utf8Str = Buffer.from(binaryVal).toString("utf8");
            const looksLikeNonNumericJson =
              /^\s*(?:\{|\[|"|true\b|false\b|null\b)/.test(utf8Str);
            if (looksLikeNonNumericJson) {
              try {
                const formatted = prettyPrintJsonString(utf8Str);
                return {
                  success: true,
                  formatted,
                };
              } catch {
                // Fall through to SQLite JSONB validation
              }
            }
            if (adapter !== undefined) {
              try {
                const res = await adapter.executeReadQuery(
                  "SELECT CASE WHEN COALESCE(json_valid(?, 8), 0) = 1 THEN json(?) ELSE NULL END as text_json",
                  [binaryVal, binaryVal],
                );
                const textJson = res.rows?.[0]?.["text_json"];
                if (typeof textJson === "string") {
                  return {
                    success: true,
                    formatted: prettyPrintJsonString(textJson),
                  };
                }
              } catch {
                // Fall through to utf8Str parsing
              }
            }
            const formatted = prettyPrintJsonString(utf8Str);
            return {
              success: true,
              formatted,
            };
          } else if (
            Array.isArray(rawJson) ||
            rawJson instanceof Set ||
            rawJson instanceof Map ||
            Object.prototype.toString.call(rawJson) === "[object Set]" ||
            Object.prototype.toString.call(rawJson) === "[object Map]" ||
            (isRecord(rawJson) &&
              !isDateObject(rawJson) &&
              !(rawJson instanceof RegExp))
          ) {
            const invalidJsMsg = findInvalidJsonJsValue(rawJson);
            if (invalidJsMsg !== null) {
              return {
                success: false,
                error: invalidJsMsg,
                code: "MALFORMED_JSON",
                category: "validation",
                suggestion:
                  "The JSON data provided is malformed. Ensure the input string is valid JSON.",
                recoverable: false,
              };
            }
            jsonStr = serializeJson(rawJson);
          } else {
            throw new ValidationError(
              "Expected string, object, or buffer for parameter 'json'",
              "VALIDATION_ERROR",
            );
          }
        }

        const pretty = prettyPrintJsonString(jsonStr);
        return {
          success: true,
          formatted: pretty,
        };
      } catch (error: unknown) {
        if (error instanceof SyntaxError) {
          return {
            success: false,
            error: error.message,
            code: "MALFORMED_JSON",
            category: "validation",
            suggestion:
              "The JSON data provided is malformed. Ensure the input string is valid JSON.",
            recoverable: false,
          };
        }
        if (
          error instanceof Error &&
          error.message === "Maximum call stack size exceeded"
        ) {
          return {
            success: false,
            error:
              "JSON is too deeply nested and exceeded the parsing stack limits.",
            code: "MALFORMED_JSON",
            category: "validation",
            suggestion:
              "The JSON data provided is too deeply nested. Ensure the input string is not excessively deep.",
            recoverable: false,
          };
        }
        return formatHandlerError(error);
      }
    },
  };
}
