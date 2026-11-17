/**
 * JSON Pretty Dual-Schema & Preprocessing Helpers
 *
 * Pure strict MCP registration schema paired with handler-side alias
 * promotion, bare-object wrapping, and dirty-container / prototype guards.
 */

import { z } from "zod";
import { isArrayBuffer, isRecord } from "../../../../utils/type-guards.js";
import { isDisallowedValueObject } from "../core/convenience-preprocess.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import type { AliasGroup } from "./admin-collection-coercers.js";

export const JSON_PRETTY_JSON_ALIASES = [
  "data",
  "value",
  "text",
  "str",
  "input",
  "doc",
  "document",
] as const;

const JSON_PRETTY_OPTION_KEYS = new Set<string>([
  "json",
  ...JSON_PRETTY_JSON_ALIASES,
]);

export const JSON_PRETTY_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "json", aliases: JSON_PRETTY_JSON_ALIASES },
];

/**
 * Pure `.strict()` ZodObject registration schema for `sqlite_json_pretty`.
 * Exposes `json` and documented aliases with descriptions, zero defaults,
 * and zero `null` JSON Schema types so empty `{}` and aliases reach the handler.
 */
export const JsonPrettySchema = z
  .object({
    json: z
      .unknown()
      .optional()
      .describe("JSON string, object, array, or buffer to pretty print"),
    data: z
      .unknown()
      .optional()
      .describe("Alias for json: JSON input to pretty print"),
    value: z
      .unknown()
      .optional()
      .describe("Alias for json: JSON input to pretty print"),
    text: z
      .unknown()
      .optional()
      .describe("Alias for json: JSON string to pretty print"),
    str: z
      .unknown()
      .optional()
      .describe("Alias for json: JSON string to pretty print"),
    input: z
      .unknown()
      .optional()
      .describe("Alias for json: JSON input to pretty print"),
    doc: z
      .unknown()
      .optional()
      .describe("Alias for json: JSON document to pretty print"),
    document: z
      .unknown()
      .optional()
      .describe("Alias for json: JSON document to pretty print"),
  })
  .strict();

function isSafeTopLevelPlainObject(
  val: unknown,
): val is Record<string, unknown> {
  if (val === null || typeof val !== "object" || Array.isArray(val)) {
    return false;
  }
  if (ArrayBuffer.isView(val) || isArrayBuffer(val)) {
    return false;
  }
  if (isDisallowedValueObject(val) || !isRecord(val)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    return false;
  }
  if (Object.getOwnPropertySymbols(val).length > 0) {
    return false;
  }
  if (
    Object.prototype.hasOwnProperty.call(val, "__proto__") ||
    Object.getOwnPropertyNames(val).includes("__proto__")
  ) {
    return false;
  }
  return true;
}

/**
 * [INTENT] Idempotent handler-side preprocessor for `sqlite_json_pretty`:
 * - Guards against dirty containers, non-plain prototypes, Symbols, and own `__proto__`.
 * - In Code Mode (`isCodeMode = true`), wraps bare non-option plain JSON objects
 *   (e.g. `{ a: 1, b: 2 }`) as `{ json: obj }`.
 * - Promotes documented aliases onto `json` and deletes alias keys for `.strict()`.
 */
export const preprocessJsonPrettyInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (!isSafeTopLevelPlainObject(rawVal)) {
    return INVALID_JSON_CORE_INPUT;
  }

  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawVal)) {
    Object.defineProperty(safe, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  const keys = Object.keys(safe);
  if (keys.length === 0) {
    return {};
  }

  // Raw plain JSON object literal without any pretty wrapper/alias keys (Code Mode only)
  if (isCodeMode && keys.every((k) => !JSON_PRETTY_OPTION_KEYS.has(k))) {
    return { json: safe };
  }

  let canonicalJson = safe["json"];
  for (const alias of JSON_PRETTY_JSON_ALIASES) {
    if (!Object.prototype.hasOwnProperty.call(safe, alias)) {
      continue;
    }
    const aliasValue = safe[alias];
    if (canonicalJson === undefined && aliasValue !== undefined) {
      canonicalJson = aliasValue;
      Object.defineProperty(safe, "json", {
        value: aliasValue,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    Reflect.deleteProperty(safe, alias);
  }

  if (canonicalJson === undefined) {
    Reflect.deleteProperty(safe, "json");
  }

  return safe;
};

export const JsonPrettyPostPreprocessSchema = z
  .object({
    json: z
      .unknown()
      .describe("JSON string, object, array, or buffer to pretty print"),
  })
  .strict()
  .refine((v) => v.json !== undefined, {
    message: "Missing required parameter: json",
    path: ["json"],
  });

export const JsonPrettyValidationSchema = z.preprocess(
  (val) => preprocessJsonPrettyInput(val, false),
  JsonPrettyPostPreprocessSchema,
);

export type JsonPrettyInput = z.infer<typeof JsonPrettyPostPreprocessSchema>;
