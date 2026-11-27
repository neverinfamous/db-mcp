/**
 * JSON Validate & Extract Tools
 *
 * Validate JSON string and extract value from JSON column.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  ValidateJsonCodeModeValidationSchema,
  ValidateJsonSchema,
  ValidateJsonPostPreprocessSchema,
  ValidateJsonValidationSchema,
  JsonExtractCodeModeValidationSchema,
  JsonExtractSchema,
  JsonExtractValidationSchema,
  JsonValidOutputSchema,
  JsonExtractOutputSchema,
  preprocessJsonExtractInput,
  preprocessValidateJsonDirectInput,
  preprocessValidateJsonInput,
  type JsonExtractInput,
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
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { serializeJson } from "../json-helpers/helpers.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  toBinaryOrStringInput,
  findInvalidJsonJsValue,
  resolveAttachedSchemaPositionalShift,
  resolveDottedTableColumnParam,
  resolveValidatedColumnAndConditions,
} from "./helpers.js";
import { validateJsonReadPath } from "./inspect.js";
import { supportsJsonValidMode9 } from "./mutation-helpers.js";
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
    Object.getOwnPropertySymbols(params).length === 0 &&
    toBinaryOrStringInput(params) === undefined &&
    Object.keys(params).some((k) => !JSON_INPUT_OPTION_KEYS.has(k))
  ) {
    return { json: params };
  }
  return params;
}

function parseValidateJsonInput(
  params: unknown,
  isCodeMode: boolean,
): { json: unknown } {
  const pre = isCodeMode
    ? preprocessValidateJsonInput(normalizeSingleJsonInputParam(params), true)
    : preprocessValidateJsonDirectInput(params);
  if (
    isRecord(pre) &&
    pre["json"] === undefined &&
    Object.keys(pre).every((k) => k === "json")
  ) {
    throw new ValidationError(
      "Missing required parameter: json",
      "VALIDATION_ERROR",
      {
        suggestion: "Provide a JSON string, object, or buffer to validate.",
      },
    );
  }
  if (typeof pre === "symbol") {
    return (
      isCodeMode
        ? ValidateJsonCodeModeValidationSchema
        : ValidateJsonValidationSchema
    ).parse(pre);
  }
  return ValidateJsonPostPreprocessSchema.parse(pre);
}

function resolveParseErrorPositionMessage(valueToTest: string): string {
  try {
    JSON.parse(valueToTest);
    return "Invalid JSON";
  } catch (parseErr: unknown) {
    if (!(parseErr instanceof Error)) {
      return "Invalid JSON";
    }
    const posMatch = /at position (\d+)/i.exec(parseErr.message);
    if (posMatch?.[1] !== undefined) {
      const charPos = Number(posMatch[1]) + 1;
      if (Number.isFinite(charPos) && charPos > 0) {
        return `Invalid JSON at character ${charPos}`;
      }
      return "Invalid JSON";
    }
    if (/unexpected end of json input/i.test(parseErr.message)) {
      return `Invalid JSON at character ${valueToTest.length + 1}`;
    }
    const tokenMatch = /^Unexpected token '(.)'/.exec(parseErr.message);
    if (tokenMatch?.[1] !== undefined) {
      const idx = valueToTest.indexOf(tokenMatch[1]);
      if (idx >= 0) {
        return `Invalid JSON at character ${idx + 1}`;
      }
    }
    return "Invalid JSON";
  }
}

async function handleValidateJson(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: { json: unknown };
  try {
    input = parseValidateJsonInput(params, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    const invalidJsMsg = findInvalidJsonJsValue(input.json);
    if (invalidJsMsg !== null) {
      return { success: true, valid: false, message: invalidJsMsg };
    }

    const valueToTest =
      toBinaryOrStringInput(input.json) ?? serializeJson(input.json);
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
        message = resolveParseErrorPositionMessage(valueToTest);
      }
    }

    return { success: true, valid: isValid, message };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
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
    handler: (params: unknown, context: RequestContext) =>
      handleValidateJson(adapter, params, context),
  };
}

async function parseJsonExtractParams(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<JsonExtractInput> {
  if (!isCodeMode) {
    return JsonExtractValidationSchema.parse(params);
  }
  const pre = preprocessJsonExtractInput(params, true);
  if (typeof pre === "symbol") {
    return JsonExtractCodeModeValidationSchema.parse(pre);
  }
  const shifted = await resolveAttachedSchemaPositionalShift(
    adapter,
    pre,
    "path",
  );
  const aliasedParams = await resolveDottedTableColumnParam(adapter, shifted);
  return JsonExtractCodeModeValidationSchema.parse(aliasedParams);
}

function formatJsonExtractRowValue(r: Record<string, unknown>): unknown {
  const type = r["type"];
  let val = r["value"];

  if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
    val = Buffer.isBuffer(val)
      ? val.toString("utf8")
      : Buffer.from(val).toString("utf8");
  }

  if (type === null || type === "null" || type === "invalid") return null;
  if (type === "true") return true;
  if (type === "false") return false;
  if (type === "text") return val;
  if (type === "object" || type === "array") {
    return parseJsonValue(val);
  }
  return val;
}

async function handleJsonExtract(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let input: JsonExtractInput;
  try {
    input = await parseJsonExtractParams(adapter, params, isCodeMode);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    const extractPath = input.path ?? "$";
    validateJsonReadPath(extractPath, "json_extract");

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
    const { safeColumn, normalizedConditions } =
      await resolveValidatedColumnAndConditions(
        adapter,
        input.table,
        resolvedTarget,
        input.column,
        input.conditions,
        isCodeMode,
      );

    const useMode9 = await supportsJsonValidMode9(adapter);
    const jsonValidCheck = useMode9
      ? `json_valid(${safeColumn}, 9)`
      : `json_valid(${safeColumn})`;

    let sql = `SELECT CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN NULL WHEN typeof(json_extract(${safeColumn}, ?)) = 'blob' THEN json(json_extract(${safeColumn}, ?)) WHEN json_type(${safeColumn}, ?) = 'integer' AND (json_extract(${safeColumn}, ?) > 9007199254740991 OR json_extract(${safeColumn}, ?) < -9007199254740991) THEN (${safeColumn} -> ?) ELSE json_extract(${safeColumn}, ?) END as value, CASE WHEN ${safeColumn} IS NULL THEN NULL WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN 'invalid' ELSE json_type(${safeColumn}, ?) END as type FROM ${safeTable}`;
    const queryParams: unknown[] = [
      extractPath,
      extractPath,
      extractPath,
      extractPath,
      extractPath,
      extractPath,
      extractPath,
      extractPath,
    ];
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
      values: result.rows?.map(formatJsonExtractRowValue),
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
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
    handler: (params: unknown, context: RequestContext) =>
      handleJsonExtract(adapter, params, context),
  };
}
