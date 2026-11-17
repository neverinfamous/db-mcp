import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  isBlankMonitoringDbString,
  isMapInstance,
  isSetInstance,
  nullToUndefined,
} from "./database-metrics.js";

/** Sentinel returned when preprocessing detects disallowed non-plain objects or dirty containers. */
export const INVALID_COMPILE_OPTIONS_INPUT = Symbol.for(
  "db-mcp.invalid-compile-options-input",
);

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

const defineSafeProp = (
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void => {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
};

const hasDirtyObjectMeta = (obj: object): boolean =>
  Object.getOwnPropertySymbols(obj).length > 0 ||
  Object.hasOwn(obj, "__proto__") ||
  Object.getOwnPropertyNames(obj).includes("__proto__");

const hasDeepDirtyCompileOptionsValue = (
  val: unknown,
  seen = new WeakSet(),
): boolean => {
  if (val === null || typeof val !== "object") {
    return typeof val === "symbol" || typeof val === "function";
  }
  if (seen.has(val)) {
    return true;
  }
  if (hasDirtyObjectMeta(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    const dirty = val.some((item) =>
      hasDeepDirtyCompileOptionsValue(item, seen),
    );
    seen.delete(val);
    return dirty;
  }
  if (isSetInstance(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    for (const item of val) {
      if (hasDeepDirtyCompileOptionsValue(item, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isMapInstance(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    for (const entry of val) {
      if (!Array.isArray(entry) || entry.length !== 2) {
        seen.delete(val);
        return true;
      }
      const k: unknown = entry[0];
      const v: unknown = entry[1];
      if (
        typeof k !== "string" ||
        k === "__proto__" ||
        hasDeepDirtyCompileOptionsValue(v, seen)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isPlainZeroArgObject(val)) {
    seen.add(val);
    const dirty = Object.values(val).some((child) =>
      hasDeepDirtyCompileOptionsValue(child, seen),
    );
    seen.delete(val);
    return dirty;
  }
  return true;
};

const extractCleanMapObject = (
  mapVal: Iterable<[PropertyKey, unknown]>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of mapVal) {
    if (typeof k === "string" && k !== "__proto__") {
      defineSafeProp(out, k, v);
    }
  }
  return out;
};

const isNullOrObjectOrMap = (item: unknown): boolean =>
  item === null ||
  item === undefined ||
  isPlainZeroArgObject(item) ||
  isMapInstance(item);

const unwrapSingleCompileOptionsValue = (val: unknown): unknown => {
  if (isMapInstance(val))
    return unwrapSingleCompileOptionsValue(extractCleanMapObject(val));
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
    return undefined;
  }
  const items = Array.isArray(val)
    ? (val as unknown[])
    : isSetInstance(val)
      ? Array.from(val)
      : undefined;
  if (items !== undefined) {
    if (items.length === 0) return undefined;
    if (items.every(isNullOrObjectOrMap)) {
      const unwrappedItems = items.map((item) =>
        item === null ? undefined : unwrapSingleCompileOptionsValue(item),
      );
      return (
        unwrappedItems.find(
          (item): item is string =>
            typeof item === "string" && !isBlankMonitoringDbString(item),
        ) ??
        unwrappedItems.find((item): item is string => typeof item === "string")
      );
    }
  }
  return val;
};

/**
 * [INTENT] Prepare input for `sqlite_pragma_compile_options`:
 * - Direct mode (`isCodeMode === false`): requires `undefined` or a clean plain object
 *   with zero Symbol/`__proto__`/function values and passes keys literally.
 * - Code Mode (`isCodeMode === true`): rejects dirty containers/prototypes/Symbols/`__proto__`
 *   while unwrapping Map/Set/Array/alias inputs.
 */
export const preprocessPragmaCompileOptionsParams = (
  val: unknown,
  isCodeMode = false,
): unknown => {
  if (val === undefined) {
    return {};
  }

  if (!isCodeMode) {
    if (!isPlainZeroArgObject(val) || hasDirtyObjectMeta(val)) {
      return INVALID_COMPILE_OPTIONS_INPUT;
    }
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (typeof v === "symbol" || typeof v === "function") {
        return INVALID_COMPILE_OPTIONS_INPUT;
      }
      defineSafeProp(clean, k, v);
    }
    return clean;
  }

  if (hasDeepDirtyCompileOptionsValue(val)) {
    return INVALID_COMPILE_OPTIONS_INPUT;
  }

  let raw: unknown = val;
  if (isMapInstance(raw)) raw = extractCleanMapObject(raw);
  const topList = isSetInstance(raw)
    ? Array.from(raw)
    : Array.isArray(raw)
      ? (raw as unknown[])
      : undefined;
  if (topList !== undefined) {
    if (topList.length === 0) {
      raw = {};
    } else if (topList.every(isNullOrObjectOrMap)) {
      const merged: Record<string, unknown> = {};
      for (const item of topList) {
        const unwrapped = isMapInstance(item)
          ? extractCleanMapObject(item)
          : item;
        if (isRecord(unwrapped)) {
          for (const [k, v] of Object.entries(unwrapped)) {
            if (
              k !== "__proto__" &&
              v !== undefined &&
              (merged[k] === undefined ||
                merged[k] === null ||
                isBlankMonitoringDbString(merged[k]))
            ) {
              defineSafeProp(merged, k, v);
            }
          }
        }
      }
      raw = merged;
    }
  }
  if (!isRecord(raw)) return raw;
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k !== "__proto__") {
      defineSafeProp(copy, k, v);
    }
  }
  for (const k of PRAGMA_COMPILE_OPTIONS_KEYS) {
    if (k in copy) {
      defineSafeProp(copy, k, unwrapSingleCompileOptionsValue(copy[k]));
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

export const PragmaCompileOptionsValidationSchema = z.preprocess(
  (val) => preprocessPragmaCompileOptionsParams(val, false),
  PragmaCompileOptionsSchema,
);

export const PragmaCompileOptionsCodeModeValidationSchema = z.preprocess(
  (val) => preprocessPragmaCompileOptionsParams(val, true),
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
