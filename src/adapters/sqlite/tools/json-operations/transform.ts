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
  type ErrorResponse,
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
import {
  isDateObject,
  isMapValue,
  isSetValue,
  serializeJson,
} from "../json-helpers/helpers.js";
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

function parseJsonPrettyParams(
  params: unknown,
  isCodeMode: boolean,
): { json: unknown } {
  if (!isCodeMode) {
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
          suggestion: "Provide a JSON string, object, or buffer to format.",
        },
      );
    }
    return JsonPrettyValidationSchema.parse(params);
  }

  if (
    typeof params === "object" &&
    params !== null &&
    hasForbiddenCoreOwnKeys(params)
  ) {
    return JsonPrettyCodeModeValidationSchema.parse(INVALID_JSON_CORE_INPUT);
  }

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
        suggestion: "Provide a JSON string, object, or buffer to format.",
      },
    );
  }
  return JsonPrettyCodeModeValidationSchema.parse(pre);
}

async function formatBinaryPrettyInput(
  adapter: SqliteAdapter | undefined,
  binaryVal: Uint8Array | Buffer,
): Promise<string> {
  const utf8Str = Buffer.from(binaryVal).toString("utf8");
  const looksLikeNonNumericJson =
    /^\s*(?:\{|\[|"|true\b|false\b|null\b)/.test(utf8Str);
  if (looksLikeNonNumericJson) {
    try {
      return prettyPrintJsonString(utf8Str);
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
        return prettyPrintJsonString(textJson);
      }
    } catch {
      // Fall through to utf8Str parsing
    }
  }
  return prettyPrintJsonString(utf8Str);
}

function isSerializableJsonContainer(rawJson: unknown): boolean {
  if (Array.isArray(rawJson) || isSetValue(rawJson) || isMapValue(rawJson)) {
    return true;
  }
  return (
    isRecord(rawJson) &&
    !isDateObject(rawJson) &&
    !(rawJson instanceof RegExp)
  );
}

function formatJsonPrettyError(
  error: unknown,
): Record<string, unknown> | ErrorResponse {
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

async function handleJsonPretty(
  adapter: SqliteAdapter | undefined,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: { json: unknown };
  try {
    input = parseJsonPrettyParams(params, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    const rawJson = input.json;
    if (typeof rawJson === "string") {
      return { success: true, formatted: prettyPrintJsonString(rawJson) };
    }

    const binaryVal = toBinaryOrStringInput(rawJson);
    if (binaryVal !== undefined && typeof binaryVal !== "string") {
      return {
        success: true,
        formatted: await formatBinaryPrettyInput(adapter, binaryVal),
      };
    }

    if (!isSerializableJsonContainer(rawJson)) {
      throw new ValidationError(
        "Expected string, object, or buffer for parameter 'json'",
        "VALIDATION_ERROR",
      );
    }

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

    return {
      success: true,
      formatted: prettyPrintJsonString(serializeJson(rawJson)),
    };
  } catch (error: unknown) {
    return formatJsonPrettyError(error);
  }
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
    handler: (params: unknown, context: RequestContext) =>
      handleJsonPretty(adapter, params, context),
  };
}
