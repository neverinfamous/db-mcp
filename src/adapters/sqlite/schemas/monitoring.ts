import { z } from "zod";
import { ErrorResponseFields } from "../../../utils/errors/error-response-fields.js";
import { unquoteIdentifier } from "../../../utils/identifiers.js";
import { isRecord } from "../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../types.js";

// =============================================================================
// Input Schemas
// =============================================================================

const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

const isMapInstance = (val: unknown): val is Iterable<[PropertyKey, unknown]> =>
  val instanceof Map || Object.prototype.toString.call(val) === "[object Map]";

const isSetInstance = (val: unknown): val is Iterable<unknown> =>
  val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";

const preprocessActiveLocksParams = (val: unknown): unknown => {
  if (val === undefined || val === null) return {};
  if (isMapInstance(val)) {
    return Object.fromEntries(val);
  }
  const listVal = isSetInstance(val)
    ? Array.from(val)
    : Array.isArray(val)
      ? (val as unknown[])
      : undefined;
  if (listVal !== undefined) {
    if (listVal.length === 0) return {};
    if (listVal.length === 1) {
      const first = listVal[0];
      if (first === undefined || first === null) return {};
      if (isMapInstance(first)) return Object.fromEntries(first);
      if (isRecord(first)) return first;
    }
  }
  return val;
};

export const ActiveLocksSchema = z.preprocess(
  preprocessActiveLocksParams,
  z.object({}).strict(),
);

const monitoringDatabaseField = z
  .string()
  .trim()
  .min(1, "Database name cannot be empty")
  .max(100, "Database name exceeds maximum allowed length of 100 characters");

const monitoringDatabaseAliases: Record<string, string> = {
  schema: "database",
  alias: "database",
  db: "database",
  name: "database",
  target: "database",
  databaseName: "database",
  database_name: "database",
  dbName: "database",
  db_name: "database",
  schemaName: "database",
  schema_name: "database",
};

const MONITORING_DB_KEYS = [
  "database",
  "schema",
  "alias",
  "db",
  "name",
  "target",
  "databaseName",
  "database_name",
  "dbName",
  "db_name",
  "schemaName",
  "schema_name",
] as const;

const isBlankMonitoringDbString = (val: unknown): boolean => {
  if (typeof val !== "string") return false;
  const trimmed = val.trim();
  if (trimmed === "") return true;
  return unquoteIdentifier(trimmed).trim() === "";
};

const unwrapSingleMonitoringDbValue = (val: unknown): unknown => {
  if (isMapInstance(val)) {
    return unwrapSingleMonitoringDbValue(Object.fromEntries(val));
  }
  if (
    isRecord(val) &&
    Object.keys(val).every((k) =>
      (MONITORING_DB_KEYS as readonly string[]).includes(k),
    )
  ) {
    for (const k of MONITORING_DB_KEYS) {
      const innerVal = unwrapSingleMonitoringDbValue(val[k]);
      if (
        typeof innerVal === "string" &&
        !isBlankMonitoringDbString(innerVal)
      ) {
        return innerVal;
      }
    }
    for (const k of MONITORING_DB_KEYS) {
      const innerVal = unwrapSingleMonitoringDbValue(val[k]);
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
    if (items.length === 1) {
      return items[0] === null
        ? undefined
        : unwrapSingleMonitoringDbValue(items[0]);
    }
    const unwrappedItems = items.map((item) =>
      unwrapSingleMonitoringDbValue(item),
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
  }
  return val;
};

const unwrapMonitoringCollectionInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return {};
  if (isMapInstance(rawVal)) {
    return Object.fromEntries(rawVal);
  }
  const topList = isSetInstance(rawVal)
    ? Array.from(rawVal)
    : Array.isArray(rawVal)
      ? (rawVal as unknown[])
      : undefined;
  if (topList !== undefined) {
    if (topList.length === 0) return {};
    if (topList.length === 1) {
      const first = topList[0];
      if (first === undefined || first === null) return {};
      if (isMapInstance(first)) return Object.fromEntries(first);
      if (isRecord(first)) return first;
      return { database: first };
    }
    const merged: Record<string, unknown> = {};
    for (const item of topList) {
      const unwrappedItem = isMapInstance(item)
        ? Object.fromEntries(item)
        : item;
      if (isRecord(unwrappedItem)) {
        for (const [k, v] of Object.entries(unwrappedItem)) {
          if (v !== undefined) merged[k] = v;
        }
      } else if (
        typeof unwrappedItem === "string" &&
        (merged["database"] === undefined ||
          isBlankMonitoringDbString(merged["database"]))
      ) {
        merged["database"] = unwrappedItem;
      }
    }
    return merged;
  }
  if (isRecord(rawVal) && Object.keys(rawVal).length === 1) {
    const singleKey = Object.keys(rawVal)[0];
    if (
      singleKey !== undefined &&
      (MONITORING_DB_KEYS as readonly string[]).includes(singleKey)
    ) {
      const inner = rawVal[singleKey];
      if (isMapInstance(inner)) {
        return unwrapMonitoringCollectionInput(Object.fromEntries(inner));
      }
      if (
        isRecord(inner) &&
        Object.keys(inner).every((k) =>
          (MONITORING_DB_KEYS as readonly string[]).includes(k),
        )
      ) {
        return unwrapMonitoringCollectionInput(inner);
      }
      const innerList = isSetInstance(inner)
        ? Array.from(inner)
        : Array.isArray(inner)
          ? (inner as unknown[])
          : undefined;
      if (innerList !== undefined) {
        return unwrapMonitoringCollectionInput(innerList);
      }
    }
  }
  return rawVal;
};

const preprocessMonitoringDatabaseParams = (val: unknown): unknown => {
  const raw = unwrapMonitoringCollectionInput(val);
  if (!isRecord(raw)) return raw;
  const copy: Record<string, unknown> = { ...raw };
  for (const k of MONITORING_DB_KEYS) {
    if (k in copy) {
      copy[k] = unwrapSingleMonitoringDbValue(copy[k]);
    }
  }
  const hasNonBlankDb = MONITORING_DB_KEYS.some(
    (k) => typeof copy[k] === "string" && !isBlankMonitoringDbString(copy[k]),
  );
  if (hasNonBlankDb) {
    for (const k of MONITORING_DB_KEYS) {
      if (
        copy[k] === null ||
        copy[k] === undefined ||
        isBlankMonitoringDbString(copy[k])
      ) {
        Reflect.deleteProperty(copy, k);
      }
    }
  }
  return resolveAliasesMoved(copy, monitoringDatabaseAliases);
};

const optionalDbField = z.preprocess(
  nullToUndefined,
  monitoringDatabaseField.optional(),
);

const monitoringDatabaseObjectSchema = z
  .object({
    database: optionalDbField.describe(
      "Optional database name to check (e.g., 'main', 'temp', or an attached database). Defaults to 'main'.",
    ),
    schema: optionalDbField.describe("Alias for database"),
    alias: optionalDbField.describe("Alias for database"),
    db: optionalDbField.describe("Alias for database"),
    name: optionalDbField.describe("Alias for database"),
    target: optionalDbField.describe("Alias for database"),
    databaseName: optionalDbField.describe("Alias for database"),
    database_name: optionalDbField.describe("Alias for database"),
    dbName: optionalDbField.describe("Alias for database"),
    db_name: optionalDbField.describe("Alias for database"),
    schemaName: optionalDbField.describe("Alias for database"),
    schema_name: optionalDbField.describe("Alias for database"),
  })
  .strict();

export const WalSizeSchema = z.preprocess(
  preprocessMonitoringDatabaseParams,
  monitoringDatabaseObjectSchema,
);

export const MemoryUsageSchema = z.preprocess(
  preprocessMonitoringDatabaseParams,
  monitoringDatabaseObjectSchema,
);

export const DatabaseStatsSchema = z.preprocess(
  preprocessMonitoringDatabaseParams,
  monitoringDatabaseObjectSchema,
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
  "filter", "pattern", "search", "query", "option", "name", "like",
  "filterPattern", "filter_pattern", "compileOption", "compile_option", "optionName", "option_name",
] as const;

const isNullOrObjectOrMap = (item: unknown): boolean =>
  item === null || item === undefined || isRecord(item) || isMapInstance(item);

const unwrapSingleCompileOptionsValue = (val: unknown): unknown => {
  if (isMapInstance(val)) return unwrapSingleCompileOptionsValue(Object.fromEntries(val));
  if (
    isRecord(val) &&
    Object.keys(val).every((k) => (PRAGMA_COMPILE_OPTIONS_KEYS as readonly string[]).includes(k))
  ) {
    for (const k of PRAGMA_COMPILE_OPTIONS_KEYS) {
      const innerVal = unwrapSingleCompileOptionsValue(val[k]);
      if (typeof innerVal === "string" && !isBlankMonitoringDbString(innerVal)) return innerVal;
    }
    for (const k of PRAGMA_COMPILE_OPTIONS_KEYS) {
      const innerVal = unwrapSingleCompileOptionsValue(val[k]);
      if (typeof innerVal === "string") return innerVal;
    }
    return undefined;
  }
  const items = Array.isArray(val) ? (val as unknown[]) : isSetInstance(val) ? Array.from(val) : undefined;
  if (items !== undefined) {
    if (items.length === 0) return undefined;
    if (items.every(isNullOrObjectOrMap)) {
      const unwrappedItems = items.map((item) =>
        item === null ? undefined : unwrapSingleCompileOptionsValue(item),
      );
      return (
        unwrappedItems.find((item): item is string => typeof item === "string" && !isBlankMonitoringDbString(item)) ??
        unwrappedItems.find((item): item is string => typeof item === "string")
      );
    }
  }
  return val;
};

const preprocessPragmaCompileOptionsParams = (val: unknown): unknown => {
  let raw = val ?? {};
  if (isMapInstance(raw)) raw = Object.fromEntries(raw);
  const topList = isSetInstance(raw) ? Array.from(raw) : Array.isArray(raw) ? (raw as unknown[]) : undefined;
  if (topList !== undefined) {
    if (topList.length === 0) {
      raw = {};
    } else if (topList.every(isNullOrObjectOrMap)) {
      const merged: Record<string, unknown> = {};
      for (const item of topList) {
        const unwrapped = isMapInstance(item) ? Object.fromEntries(item) : item;
        if (isRecord(unwrapped)) {
          for (const [k, v] of Object.entries(unwrapped)) {
            if (v !== undefined && (merged[k] === undefined || merged[k] === null || isBlankMonitoringDbString(merged[k]))) {
              merged[k] = v;
            }
          }
        }
      }
      raw = merged;
    }
  }
  if (!isRecord(raw)) return raw;
  const copy: Record<string, unknown> = { ...raw };
  for (const k of PRAGMA_COMPILE_OPTIONS_KEYS) {
    if (k in copy) copy[k] = unwrapSingleCompileOptionsValue(copy[k]);
  }
  const hasNonBlankFilter = PRAGMA_COMPILE_OPTIONS_KEYS.some(
    (k) => typeof copy[k] === "string" && !isBlankMonitoringDbString(copy[k]),
  );
  if (hasNonBlankFilter) {
    for (const k of PRAGMA_COMPILE_OPTIONS_KEYS) {
      if (copy[k] === null || copy[k] === undefined || isBlankMonitoringDbString(copy[k])) {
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

export const PragmaCompileOptionsSchema = z.preprocess(
  preprocessPragmaCompileOptionsParams,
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
        z.object({
          database: z.string(),
          status: z.string(),
        }).strict()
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

// =============================================================================
// Types
// =============================================================================

export type ActiveLocksInput = z.infer<typeof ActiveLocksSchema>;
export type WalSizeInput = z.infer<typeof WalSizeSchema>;
export type MemoryUsageInput = z.infer<typeof MemoryUsageSchema>;
export type DatabaseStatsInput = z.infer<typeof DatabaseStatsSchema>;
export type PragmaCompileOptionsInput = z.infer<
  typeof PragmaCompileOptionsSchema
>;
