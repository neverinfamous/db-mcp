/**
 * JSON Pretty Dual-Schema & Preprocessing Helpers
 *
 * Pure strict MCP registration schema paired with Direct MCP vs Code Mode
 * preprocessing, alias promotion, bare-object wrapping, and dirty-container /
 * forbidden-key / cycle guards.
 */

import { Buffer } from "node:buffer";
import { z } from "zod";
import {
  hasExtraContainerProperties,
  isArrayBuffer,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { isMapLike, isSetLike } from "../core/condition-dirty-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import type { AliasGroup } from "./admin-collection-coercers.js";
import {
  defineDirectProp,
  extractTopLevelDirectRecord,
  hasSparseArrayDeep,
  promoteAliasGroupCanonicalWins,
  validateDirectScalarAndUnknownKeys,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";

export const JSON_PRETTY_JSON_ALIASES = [
  "data",
  "value",
  "text",
  "str",
  "input",
  "doc",
  "document",
] as const;

export const JSON_PRETTY_OPTION_KEYS = new Set<string>([
  "json",
  ...JSON_PRETTY_JSON_ALIASES,
]);

const PRETTY_CANONICAL_KEYS = new Set<string>(["json"]);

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

function isHandledNonPlainJsonObject(val: object): boolean {
  const tag = Object.prototype.toString.call(val);
  return (
    val instanceof Date ||
    tag === "[object Date]" ||
    val instanceof RegExp ||
    tag === "[object RegExp]" ||
    val instanceof Error ||
    tag === "[object Error]" ||
    tag === "[object WeakMap]" ||
    tag === "[object WeakSet]" ||
    tag === "[object Promise]"
  );
}

function isDirtyPrettyJsonSet(
  val: object & Iterable<unknown>,
  seen: WeakSet<object>,
): boolean {
  if (hasExtraContainerProperties(val, false)) {
    return true;
  }
  seen.add(val);
  for (const item of val) {
    if (isDirtyPrettyJsonValue(item, seen)) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
}

function isDirtyPrettyJsonMap(
  val: object & Iterable<[unknown, unknown]>,
  seen: WeakSet<object>,
): boolean {
  if (hasExtraContainerProperties(val, false)) {
    return true;
  }
  seen.add(val);
  for (const entry of val) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      seen.delete(val);
      return true;
    }
    const key: unknown = entry[0];
    const itemVal: unknown = entry[1];
    if (
      typeof key === "symbol" ||
      typeof key === "function" ||
      (typeof key === "object" && key !== null) ||
      FORBIDDEN_CORE_OWN_KEYS.has(String(key)) ||
      isDirtyPrettyJsonValue(itemVal, seen)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
}

function isDirtyPrettyJsonValue(
  val: unknown,
  seen: WeakSet<object>,
): boolean {
  if (
    val === null ||
    val === undefined ||
    typeof val === "string" ||
    typeof val === "boolean" ||
    typeof val === "number" ||
    typeof val === "bigint"
  ) {
    return false;
  }
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val !== "object") {
    return false;
  }
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val)) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  if (
    Buffer.isBuffer(val) ||
    val instanceof Uint8Array ||
    tag === "[object Uint8Array]"
  ) {
    return hasExtraContainerProperties(val, true);
  }
  if (
    isArrayBuffer(val) ||
    tag === "[object SharedArrayBuffer]" ||
    val instanceof DataView ||
    tag === "[object DataView]" ||
    /^\[object (?:Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(tag)
  ) {
    return hasExtraContainerProperties(val, false);
  }
  if (isHandledNonPlainJsonObject(val)) {
    return Object.keys(val).length > 0;
  }
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    if (hasExtraContainerProperties(items, true) || hasSparseArrayDeep(items)) {
      return true;
    }
    seen.add(val);
    const bad = items.some((item) => isDirtyPrettyJsonValue(item, seen));
    seen.delete(val);
    return bad;
  }
  if (isSetLike(val)) {
    return isDirtyPrettyJsonSet(val, seen);
  }
  if (isMapLike(val)) {
    return isDirtyPrettyJsonMap(val, seen);
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  let bad = false;
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (isDirtyPrettyJsonValue(val[k], seen)) {
      bad = true;
      break;
    }
  }
  seen.delete(val);
  return bad;
}

/** Direct MCP preprocessor for `sqlite_json_pretty`. */
export const preprocessJsonPrettyDirectInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  const safe = extractTopLevelDirectRecord(rawVal, new Set<string>());
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroupCanonicalWins(safe, "json", JSON_PRETTY_JSON_ALIASES);

  if (!validateDirectScalarAndUnknownKeys(safe, [], PRETTY_CANONICAL_KEYS)) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (
    Object.hasOwn(safe, "json") &&
    isDirtyPrettyJsonValue(safe["json"], new WeakSet([safe]))
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  return safe;
};

/**
 * [INTENT] Idempotent handler-side preprocessor for `sqlite_json_pretty`:
 * - Delegates Direct MCP (`isCodeMode = false`) to `preprocessJsonPrettyDirectInput`.
 * - Rejects dirty containers, non-plain prototypes, Symbols, cycles, and own
 *   `__proto__`/`constructor`/`prototype` keys.
 * - In Code Mode (`isCodeMode = true`), wraps bare non-option plain JSON objects
 *   (e.g. `{ a: 1, b: 2 }`) as `{ json: obj }` and promotes documented aliases.
 */
export const preprocessJsonPrettyInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  if (!isCodeMode) {
    return preprocessJsonPrettyDirectInput(rawVal);
  }
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenCoreOwnKeys(rawVal)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawVal)) {
    if (
      FORBIDDEN_CORE_OWN_KEYS.has(key) ||
      typeof value === "symbol" ||
      typeof value === "function"
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    if (value !== undefined) {
      defineDirectProp(safe, key, value);
    }
  }

  const keys = Object.keys(safe);
  if (keys.length === 0) {
    return {};
  }

  // Raw plain JSON object literal without any pretty wrapper/alias keys (Code Mode only)
  if (keys.every((k) => !JSON_PRETTY_OPTION_KEYS.has(k))) {
    if (isDirtyPrettyJsonValue(safe, new WeakSet())) {
      return INVALID_JSON_CORE_INPUT;
    }
    return { json: safe };
  }

  promoteAliasGroupCanonicalWins(safe, "json", JSON_PRETTY_JSON_ALIASES);

  if (!validateDirectScalarAndUnknownKeys(safe, [], PRETTY_CANONICAL_KEYS)) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (
    Object.hasOwn(safe, "json") &&
    isDirtyPrettyJsonValue(safe["json"], new WeakSet([safe]))
  ) {
    return INVALID_JSON_CORE_INPUT;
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

export const JsonPrettyDirectPostPreprocessSchema =
  JsonPrettyPostPreprocessSchema;

/** Direct MCP handler-side validation schema for `sqlite_json_pretty`. */
export const JsonPrettyValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonPrettyDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonPrettyDirectPostPreprocessSchema,
);

/** Code Mode handler-side validation schema for `sqlite_json_pretty`. */
export const JsonPrettyCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessJsonPrettyInput(val, true),
    INVALID_JSON_CORE_INPUT,
    JsonPrettyPostPreprocessSchema,
  );

export type JsonPrettyInput = z.infer<
  typeof JsonPrettyDirectPostPreprocessSchema
>;
