import { z } from "zod";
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

const preprocessActiveLocksCodeModeParams = (val: unknown): unknown => {
  if (val === undefined || val === null) return {};
  if (hasDeepDirtyMonitoringValue(val)) {
    return INVALID_MONITORING_INPUT;
  }
  if (isMapInstance(val)) {
    return extractCleanMonitoringMapObject(val);
  }
  const listVal = toMonitoringList(val);
  if (listVal !== undefined) {
    if (listVal.length === 0) return {};
    if (listVal.length === 1) {
      const first: unknown = listVal[0];
      if (first === undefined || first === null) return {};
      if (isMapInstance(first)) return extractCleanMonitoringMapObject(first);
      if (isPlainZeroArgObject(first)) return copyCleanMonitoringObject(first);
    }
    return INVALID_MONITORING_INPUT;
  }
  if (isPlainZeroArgObject(val)) {
    return copyCleanMonitoringObject(val);
  }
  return INVALID_MONITORING_INPUT;
};

// [INVARIANT]: Keep top-level schemas as z.object(...) without trailing .default({}) or z.preprocess()
// so McpServer.normalizeObjectSchema() preserves properties and additionalProperties: false in tools/list.
export const ActiveLocksSchema = z.object({}).strict();

export const ActiveLocksValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessDirectMonitoringObject(val),
  INVALID_MONITORING_INPUT,
  ActiveLocksSchema,
);

export const ActiveLocksCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessActiveLocksCodeModeParams,
    INVALID_MONITORING_INPUT,
    ActiveLocksSchema,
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

const unwrapSingleMonitoringDbValue = (val: unknown): unknown => {
  if (isMapInstance(val)) {
    return unwrapSingleMonitoringDbValue(extractCleanMonitoringMapObject(val));
  }
  if (
    isPlainZeroArgObject(val) &&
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
  const items = toMonitoringList(val);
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

const mergeMonitoringRecordEntries = (
  merged: Record<string, unknown>,
  unwrappedItem: Record<string, unknown>,
): void => {
  for (const [k, v] of Object.entries(unwrappedItem)) {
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
};

const unwrapMonitoringCollectionInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return {};
  if (isMapInstance(rawVal)) {
    return extractCleanMonitoringMapObject(rawVal);
  }
  const topList = toMonitoringList(rawVal);
  if (topList !== undefined) {
    if (topList.length === 0) return {};
    if (topList.length === 1) {
      const first: unknown = topList[0];
      if (first === undefined || first === null) return {};
      if (isMapInstance(first)) return extractCleanMonitoringMapObject(first);
      if (isRecord(first)) return copyCleanMonitoringObject(first);
      return { database: first };
    }
    const merged: Record<string, unknown> = {};
    for (const item of topList) {
      if (item === undefined || item === null) continue;
      const unwrappedItem = isMapInstance(item)
        ? extractCleanMonitoringMapObject(item)
        : item;
      if (isRecord(unwrappedItem)) {
        mergeMonitoringRecordEntries(merged, unwrappedItem);
      } else if (typeof unwrappedItem === "string") {
        const existingDb = Object.hasOwn(merged, "database")
          ? merged["database"]
          : undefined;
        if (
          existingDb === undefined ||
          isBlankMonitoringDbString(existingDb)
        ) {
          defineSafeMonitoringProp(merged, "database", unwrappedItem);
        }
      } else {
        return INVALID_MONITORING_INPUT;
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
        return unwrapMonitoringCollectionInput(
          extractCleanMonitoringMapObject(inner),
        );
      }
      if (
        isRecord(inner) &&
        Object.keys(inner).every((k) =>
          (MONITORING_DB_KEYS as readonly string[]).includes(k),
        )
      ) {
        return unwrapMonitoringCollectionInput(inner);
      }
      const innerList = toMonitoringList(inner);
      if (innerList !== undefined) {
        return unwrapMonitoringCollectionInput(innerList);
      }
    }
  }
  return rawVal;
};

const preprocessMonitoringDatabaseParams = (val: unknown): unknown => {
  if (val === undefined || val === null) return {};
  if (hasDeepDirtyMonitoringValue(val)) {
    return INVALID_MONITORING_INPUT;
  }
  const raw = unwrapMonitoringCollectionInput(val);
  if (!isRecord(raw)) return raw;
  const copy = copyCleanMonitoringObject(raw);
  for (const k of MONITORING_DB_KEYS) {
    if (k in copy) {
      defineSafeMonitoringProp(
        copy,
        k,
        unwrapSingleMonitoringDbValue(copy[k]),
      );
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

const monitoringDatabaseInputField = monitoringDatabaseField
  .optional()
  .describe(
    "Optional database name to check (e.g., 'main', 'temp', or an attached database). Defaults to 'main'.",
  );

// [INVARIANT]: Keep top-level schemas as z.object(...) without trailing .default({}) or z.preprocess()
// so McpServer.normalizeObjectSchema() emits full JSON Schema properties in tools/list.
export const WalSizeSchema = z
  .object({
    database: monitoringDatabaseInputField,
  })
  .strict();

export const WalSizeValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessDirectMonitoringObject(val),
  INVALID_MONITORING_INPUT,
  WalSizeSchema,
);

export const WalSizeCodeModeValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessMonitoringDatabaseParams(val),
  INVALID_MONITORING_INPUT,
  monitoringDatabaseObjectSchema,
);

export const MemoryUsageSchema = z
  .object({
    database: monitoringDatabaseInputField,
  })
  .strict();

export const MemoryUsageValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessDirectMonitoringObject(val),
  INVALID_MONITORING_INPUT,
  MemoryUsageSchema,
);

export const MemoryUsageCodeModeValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessMonitoringDatabaseParams(val),
  INVALID_MONITORING_INPUT,
  monitoringDatabaseObjectSchema,
);

export const DatabaseStatsSchema = z
  .object({
    database: monitoringDatabaseInputField,
  })
  .strict();

export const DatabaseStatsValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessDirectMonitoringObject(val),
  INVALID_MONITORING_INPUT,
  DatabaseStatsSchema,
);

export const DatabaseStatsCodeModeValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessMonitoringDatabaseParams(val),
  INVALID_MONITORING_INPUT,
  monitoringDatabaseObjectSchema,
);

export type ActiveLocksInput = z.infer<typeof ActiveLocksSchema>;
export type ActiveLocksValidationInput = z.infer<
  typeof ActiveLocksValidationSchema
>;
export type ActiveLocksCodeModeValidationInput = z.infer<
  typeof ActiveLocksCodeModeValidationSchema
>;
export type WalSizeInput = z.infer<typeof WalSizeSchema>;
export type WalSizeValidationInput = z.infer<typeof WalSizeValidationSchema>;
export type WalSizeCodeModeValidationInput = z.infer<
  typeof WalSizeCodeModeValidationSchema
>;
export type MemoryUsageInput = z.infer<typeof MemoryUsageSchema>;
export type MemoryUsageValidationInput = z.infer<
  typeof MemoryUsageValidationSchema
>;
export type MemoryUsageCodeModeValidationInput = z.infer<
  typeof MemoryUsageCodeModeValidationSchema
>;
export type DatabaseStatsInput = z.infer<typeof DatabaseStatsSchema>;
export type DatabaseStatsValidationInput = z.infer<
  typeof DatabaseStatsValidationSchema
>;
export type DatabaseStatsCodeModeValidationInput = z.infer<
  typeof DatabaseStatsCodeModeValidationSchema
>;
