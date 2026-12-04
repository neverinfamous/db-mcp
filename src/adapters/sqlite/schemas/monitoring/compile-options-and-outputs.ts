import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  FORBIDDEN_MONITORING_OWN_KEYS,
  INVALID_MONITORING_INPUT,
  copyCleanMonitoringObject,
  defineSafeMonitoringProp,
  extractCleanMonitoringMapObject,
  hasDeepDirtyMonitoringValue,
  isBlankMonitoringDbString,
  isMapInstance,
  nullToUndefined,
  preprocessDirectMonitoringObject,
  toMonitoringList,
} from "./input-guards.js";

/** Sentinel returned when preprocessing detects disallowed non-plain objects or dirty containers. */
export const INVALID_COMPILE_OPTIONS_INPUT = INVALID_MONITORING_INPUT;

const pragmaCompileOptionsFilterField = z
  .string()
  .max(100, "Filter pattern exceeds maximum allowed length of 100 characters")
  .refine(
    (val) => !val.includes("\x00"),
    "Filter pattern cannot contain null bytes",
  );

const pragmaCompileOptionsAliases: Record<string, string> = {
  pattern: "filter",
  search: "filter",
  query: "filter",
  option: "filter",
  name: "filter",
  like: "filter",
  filterPattern: "filter",
  filter_pattern: "filter",
  compileOption: "filter",
  compile_option: "filter",
  optionName: "filter",
  option_name: "filter",
};

const PRAGMA_COMPILE_OPTIONS_KEYS = [
  "filter",
  "pattern",
  "search",
  "query",
  "option",
  "name",
  "like",
  "filterPattern",
  "filter_pattern",
  "compileOption",
  "compile_option",
  "optionName",
  "option_name",
] as const;

const isNullOrObjectOrMap = (item: unknown): boolean =>
  item === null ||
  item === undefined ||
  isPlainZeroArgObject(item) ||
  isMapInstance(item);

const unwrapSingleCompileOptionsValue = (val: unknown): unknown => {
  if (isMapInstance(val))
    return unwrapSingleCompileOptionsValue(extractCleanMonitoringMapObject(val));
  if (
    isPlainZeroArgObject(val) &&
    Object.keys(val).every((k) =>
      (PRAGMA_COMPILE_OPTIONS_KEYS as readonly string[]).includes(k),
    )
  ) {
    for (const k of PRAGMA_COMPILE_OPTIONS_KEYS) {
      const innerVal = unwrapSingleCompileOptionsValue(val[k]);
      if (typeof innerVal === "string" && !isBlankMonitoringDbString(innerVal))
        return innerVal;
    }
    for (const k of PRAGMA_COMPILE_OPTIONS_KEYS) {
      const innerVal = unwrapSingleCompileOptionsValue(val[k]);
      if (typeof innerVal === "string") return innerVal;
    }
    for (const k of PRAGMA_COMPILE_OPTIONS_KEYS) {
      const innerVal = unwrapSingleCompileOptionsValue(val[k]);
      if (innerVal !== undefined && innerVal !== null) return innerVal;
    }
    return undefined;
  }
  const items = toMonitoringList(val);
  if (items !== undefined) {
    if (items.length === 0) return undefined;
    if (items.every(isNullOrObjectOrMap)) {
      const unwrappedItems = items.map((item) =>
        item === null ? undefined : unwrapSingleCompileOptionsValue(item),
      );
      const nonBlankStr = unwrappedItems.find(
        (item): item is string =>
          typeof item === "string" && !isBlankMonitoringDbString(item),
      );
      if (nonBlankStr !== undefined) return nonBlankStr;
      const firstStr = unwrappedItems.find(
        (item): item is string => typeof item === "string",
      );
      if (firstStr !== undefined) return firstStr;
      if (unwrappedItems.every((item) => item === undefined)) {
        return undefined;
      }
      return val;
    }
  }
  return val;
};

const mergeMonitoringCompileOptionRecords = (
  topList: readonly unknown[],
): Record<string, unknown> => {
  const merged: Record<string, unknown> = {};
  for (const item of topList) {
    const unwrapped = isMapInstance(item)
      ? extractCleanMonitoringMapObject(item)
      : item;
    if (!isRecord(unwrapped)) continue;
    for (const [k, v] of Object.entries(unwrapped)) {
      const existing = Object.hasOwn(merged, k) ? merged[k] : undefined;
      if (
        !FORBIDDEN_MONITORING_OWN_KEYS.has(k) &&
        v !== undefined &&
        (existing === undefined ||
          existing === null ||
          isBlankMonitoringDbString(existing))
      ) {
        defineSafeMonitoringProp(merged, k, v);
      }
    }
  }
  return merged;
};

/**
 * [INTENT] Prepare input for `sqlite_pragma_compile_options`:
 * - Direct mode (`isCodeMode === false`): requires `undefined` or a clean plain object
 *   with zero Symbol/`__proto__`/function values and passes keys literally.
 * - Code Mode (`isCodeMode === true`): rejects dirty containers/prototypes/Symbols/`__proto__`
 *   while unwrapping Map/Set/Array/alias/null inputs.
 */
export const preprocessPragmaCompileOptionsParams = (
  val: unknown,
  isCodeMode = false,
): unknown => {
  if (!isCodeMode) {
    return preprocessDirectMonitoringObject(val, INVALID_COMPILE_OPTIONS_INPUT);
  }

  if (val === undefined || val === null) {
    return {};
  }

  if (hasDeepDirtyMonitoringValue(val)) {
    return INVALID_COMPILE_OPTIONS_INPUT;
  }

  let raw: unknown = val;
  if (isMapInstance(raw)) raw = extractCleanMonitoringMapObject(raw);
  const topList = toMonitoringList(raw);
  if (topList !== undefined) {
    if (topList.length === 0) {
      raw = {};
    } else if (topList.every(isNullOrObjectOrMap)) {
      raw = mergeMonitoringCompileOptionRecords(topList);
    }
  }
  if (!isRecord(raw)) return raw;
  const copy = copyCleanMonitoringObject(raw);
  for (const k of PRAGMA_COMPILE_OPTIONS_KEYS) {
    if (Object.hasOwn(copy, k)) {
      defineSafeMonitoringProp(
        copy,
        k,
        unwrapSingleCompileOptionsValue(copy[k]),
      );
    }
  }
  const hasNonBlankFilter = PRAGMA_COMPILE_OPTIONS_KEYS.some(
    (k) => typeof copy[k] === "string" && !isBlankMonitoringDbString(copy[k]),
  );
  if (hasNonBlankFilter) {
    for (const k of PRAGMA_COMPILE_OPTIONS_KEYS) {
      if (
        copy[k] === null ||
        copy[k] === undefined ||
        isBlankMonitoringDbString(copy[k])
      ) {
        Reflect.deleteProperty(copy, k);
      }
    }
  }
  return resolveAliasesMoved(copy, pragmaCompileOptionsAliases);
};

const optionalFilterField = z.preprocess(
  nullToUndefined,
  pragmaCompileOptionsFilterField.optional(),
);

const pragmaCompileOptionsObjectSchema = z
  .object({
    filter: optionalFilterField.describe(
      "Optional filter pattern (case-insensitive substring match) to limit returned options",
    ),
    pattern: optionalFilterField.describe("Alias for filter"),
    search: optionalFilterField.describe("Alias for filter"),
    query: optionalFilterField.describe("Alias for filter"),
    option: optionalFilterField.describe("Alias for filter"),
    name: optionalFilterField.describe("Alias for filter"),
    like: optionalFilterField.describe("Alias for filter"),
    filterPattern: optionalFilterField.describe("Alias for filter"),
    filter_pattern: optionalFilterField.describe("Alias for filter"),
    compileOption: optionalFilterField.describe("Alias for filter"),
    compile_option: optionalFilterField.describe("Alias for filter"),
    optionName: optionalFilterField.describe("Alias for filter"),
    option_name: optionalFilterField.describe("Alias for filter"),
  })
  .strict();

// [INVARIANT]: Keep top-level schemas as z.object(...) without trailing .default({}) or z.preprocess()
// so McpServer.normalizeObjectSchema() emits full JSON Schema properties in tools/list.
export const PragmaCompileOptionsSchema = z
  .object({
    filter: pragmaCompileOptionsFilterField
      .optional()
      .describe(
        "Optional filter pattern (case-insensitive substring or %/* wildcard match, max 100 chars, no null bytes) to limit returned options",
      ),
  })
  .strict();

export const PragmaCompileOptionsValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessPragmaCompileOptionsParams(val, false),
    INVALID_COMPILE_OPTIONS_INPUT,
    PragmaCompileOptionsSchema,
  );

export const PragmaCompileOptionsCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessPragmaCompileOptionsParams(val, true),
    INVALID_COMPILE_OPTIONS_INPUT,
    pragmaCompileOptionsObjectSchema,
  );

// =============================================================================
// Output Schemas
// =============================================================================

export const ActiveLocksOutputSchema = z
  .object({
    success: z.boolean(),
    locks: z
      .array(
        z
          .object({
            database: z.string(),
            status: z.string(),
          })
          .strict(),
      )
      .optional(),
    message: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const WalSizeOutputSchema = z
  .object({
    success: z.boolean(),
    walSizeBytes: z.number().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const MemoryUsageOutputSchema = z
  .object({
    success: z.boolean(),
    estimatedMemoryBytes: z.number().optional(),
    cacheSizeBytes: z.number().optional(),
    pageCount: z.number().optional(),
    pageSize: z.number().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const DatabaseStatsOutputSchema = z
  .object({
    success: z.boolean(),
    stats: z
      .object({
        version: z.string(),
        dbSizeBytes: z.number(),
        journalMode: z.string(),
        compileOptions: z.array(z.string()),
      })
      .strict()
      .optional(),
    message: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const PragmaCompileOptionsOutputSchema = z
  .object({
    success: z.boolean(),
    options: z.array(z.string()).optional(),
  })
  .extend(ErrorResponseFields.shape);

export type PragmaCompileOptionsInput = z.infer<
  typeof PragmaCompileOptionsSchema
>;
export type PragmaCompileOptionsValidationInput = z.infer<
  typeof PragmaCompileOptionsValidationSchema
>;
