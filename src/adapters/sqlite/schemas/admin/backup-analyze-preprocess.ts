/**
 * Dual-Schema Input Preprocessing & Normalization for Backup and Analyze Tools
 *
 * Isolates non-plain-object guards, container unwrapping, null/blank field
 * stripping, and alias resolution so exported MCP registration schemas remain
 * pure `.strict()` `ZodObject` definitions while handler validation schemas
 * preserve full flexibility and reject non-plain objects cleanly.
 */

import { z } from "zod";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "./admin-input-guards.js";

/** Sentinel returned when preprocessing detects disallowed non-plain objects or dirty containers. */
export const INVALID_ADMIN_INPUT = Symbol.for("db-mcp.invalid-admin-input");

/** Convert JSON `null` to `undefined` and shield Symbols from Zod `"received symbol"` leaks on MCP registration optional fields. */
export const nullToUndefined = (val: unknown): unknown =>
  val === null
    ? undefined
    : typeof val === "symbol"
      ? Object.freeze({})
      : val;

/** Registration field helper preserving `string` JSON Schema type & description while accepting JSON `null`. */
export const OptionalAdminString = z.preprocess(
  nullToUndefined,
  z.string().optional(),
);

export const isUnknownArray = (val: unknown): val is unknown[] =>
  Array.isArray(val);

export const isSetValue = (val: unknown): val is object & Iterable<unknown> =>
  val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";

export const isMapValue = (
  val: unknown,
): val is object & Iterable<[unknown, unknown]> =>
  val instanceof Map || Object.prototype.toString.call(val) === "[object Map]";

/** Unwrap clean single-element Array/Set containers; flag dirty containers or non-plain objects. */
export const unwrapAdminScalarItem = (rawVal: unknown): unknown => {
  if (isUnknownArray(rawVal)) {
    if (hasExtraContainerProperties(rawVal, true)) {
      return INVALID_ADMIN_INPUT;
    }
    return rawVal.length === 1 ? rawVal[0] : rawVal;
  }
  if (isSetValue(rawVal)) {
    if (hasExtraContainerProperties(rawVal, false)) {
      return INVALID_ADMIN_INPUT;
    }
    const items = Array.from(rawVal);
    return items.length === 1 ? items[0] : rawVal;
  }
  return rawVal;
};

/** Unwrap scalar container and balanced outer quotes on filesystem paths. */
export const unwrapAdminPathQuotes = (rawVal: unknown): unknown => {
  const val = unwrapAdminScalarItem(rawVal);
  if (typeof val !== "string") {
    return val;
  }
  const trimmed = val.trim();
  const q = trimmed.slice(0, 1);
  const hasBalancedQuotes =
    trimmed.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    trimmed.endsWith(q) &&
    !trimmed.slice(1, -1).includes(q);
  return hasBalancedQuotes ? trimmed.slice(1, -1).trim() : trimmed;
};

/** Reject non-string / object field values inside scalar string Zod slots. */
export const unwrapScalarFieldOrRejectObject = (
  rawVal: unknown,
  unwrapQuotes: boolean,
): unknown => {
  const val = unwrapQuotes
    ? unwrapAdminPathQuotes(rawVal)
    : unwrapAdminScalarItem(rawVal);
  if (
    typeof val === "symbol" ||
    typeof val === "function" ||
    (typeof val === "object" && val !== null)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  return val;
};

export const isNonBlankAdminVal = (val: unknown): boolean => {
  const unwrapped = unwrapAdminPathQuotes(val);
  return (
    typeof unwrapped === "string" &&
    unquoteIdentifier(unwrapped.trim()).trim().length > 0
  );
};

/** Remove null/undefined aliases or blank aliases when a valid canonical key is already present. */
export const stripNullAliasFields = (
  val: unknown,
  keys: readonly string[],
  canonicalKey?: string,
): unknown => {
  if (!isRecord(val)) {
    return val;
  }
  const canonicalVal =
    canonicalKey !== undefined ? val[canonicalKey] : undefined;
  const unwrappedCanonical =
    canonicalKey === "filepath"
      ? unwrapAdminPathQuotes(canonicalVal)
      : undefined;
  const hasValidCanonical =
    canonicalKey !== undefined &&
    (canonicalKey === "filepath"
      ? typeof canonicalVal === "string" &&
        (canonicalVal === "" ||
          (typeof unwrappedCanonical === "string" &&
            unwrappedCanonical.length > 0))
      : isNonBlankAdminVal(canonicalVal));
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (k === "__proto__") {
      return INVALID_ADMIN_INPUT;
    }
    const isNullOrUndefined = v === null || v === undefined;
    const unwrappedV = unwrapAdminPathQuotes(v);
    const isBlankWhenCanonicalPresent =
      hasValidCanonical &&
      typeof v === "string" &&
      (canonicalKey === "filepath"
        ? typeof unwrappedV === "string" && unwrappedV.length === 0
        : !isNonBlankAdminVal(v));
    if (
      !(keys.includes(k) && (isNullOrUndefined || isBlankWhenCanonicalPresent))
    ) {
      Object.defineProperty(copy, k, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return copy;
};

/** Convert explicit `null` on optional admin keys into `undefined`. */
export const stripNullOptionalFields = (
  val: unknown,
  keys: readonly string[],
): unknown => {
  if (!isRecord(val)) {
    return val;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (k === "__proto__") {
      return INVALID_ADMIN_INPUT;
    }
    Object.defineProperty(copy, k, {
      value: keys.includes(k) && v === null ? undefined : v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
};

/** Prune blank/null aliases when a non-blank sibling in the group exists, and strip unrecognized legacy aliases. */
export const stripBlankAliasGroups = (
  val: unknown,
  groups: readonly (readonly string[])[],
  unrecognizedAliases: readonly string[] = [],
): unknown => {
  if (!isRecord(val)) {
    return val;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (k === "__proto__") {
      return INVALID_ADMIN_INPUT;
    }
    Object.defineProperty(copy, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  for (const group of groups) {
    const hasNonBlank = group.some((k) => {
      const u = unwrapAdminScalarItem(copy[k]);
      return typeof u === "string" && u.trim() !== "";
    });
    if (hasNonBlank) {
      for (const k of group) {
        const u = unwrapAdminScalarItem(copy[k]);
        if (
          copy[k] === null ||
          copy[k] === undefined ||
          (typeof u === "string" && u.trim() === "")
        ) {
          Reflect.deleteProperty(copy, k);
        }
      }
    }
  }
  for (const k of unrecognizedAliases) {
    if (k in copy) {
      Reflect.deleteProperty(copy, k);
    }
  }
  return copy;
};

export const copySafePlainRecord = (
  obj: Record<string, unknown>,
): Record<string, unknown> | symbol => {
  if (
    Object.getOwnPropertySymbols(obj).length > 0 ||
    Object.hasOwn(obj, "__proto__")
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "__proto__") {
      return INVALID_ADMIN_INPUT;
    }
    Object.defineProperty(copy, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
};

export const extractSafeMapRecord = (
  mapVal: object & Iterable<[unknown, unknown]>,
): Record<string, unknown> | symbol => {
  if (hasExtraContainerProperties(mapVal, false)) {
    return INVALID_ADMIN_INPUT;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of mapVal) {
    if (
      typeof k === "symbol" ||
      (typeof k === "object" && k !== null) ||
      k === "__proto__"
    ) {
      return INVALID_ADMIN_INPUT;
    }
    const keyStr = String(k);
    if (keyStr === "__proto__") {
      return INVALID_ADMIN_INPUT;
    }
    Object.defineProperty(copy, keyStr, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
};

export const BACKUP_ALIAS_KEYS = [
  "backupPath",
  "backup_path",
  "outputPath",
  "output_path",
  "filePath",
  "file_path",
  "filepath",
  "path",
  "file",
  "destination",
  "dest",
  "target_path",
] as const;

export const BACKUP_ALIAS_MAP = {
  backupPath: "targetPath",
  backup_path: "targetPath",
  outputPath: "targetPath",
  output_path: "targetPath",
  filePath: "targetPath",
  file_path: "targetPath",
  filepath: "targetPath",
  path: "targetPath",
  file: "targetPath",
  destination: "targetPath",
  dest: "targetPath",
  target_path: "targetPath",
} as const;

export const backupPathField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, true),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Target path cannot be empty")
    .max(1024, "Path exceeds maximum allowed length of 1024 characters"),
  "Invalid target path: expected a non-empty string",
);

/** Preprocess handler input for `sqlite_backup`: unwrap containers, reject non-plain objects, resolve aliases. */
export const preprocessBackupInput = (rawVal: unknown): unknown => {
  if (
    typeof rawVal === "symbol" ||
    typeof rawVal === "function" ||
    typeof rawVal === "bigint"
  ) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
    return rawVal;
  }
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true)) {
    return INVALID_ADMIN_INPUT;
  }

  let candidate: unknown;
  if (isMapValue(rawVal)) {
    candidate = extractSafeMapRecord(rawVal);
  } else if (isUnknownArray(rawVal) || isSetValue(rawVal)) {
    if (hasExtraContainerProperties(rawVal, isUnknownArray(rawVal))) {
      return INVALID_ADMIN_INPUT;
    }
    const rawList: unknown[] = isUnknownArray(rawVal)
      ? rawVal
      : Array.from(rawVal);
    const listVal = rawList.some((x) => x !== null && x !== undefined)
      ? rawList.filter((x) => x !== null && x !== undefined)
      : rawList;
    if (listVal.length !== 1) {
      return INVALID_ADMIN_INPUT;
    }
    const first: unknown = listVal[0];
    if (isPlainZeroArgObject(first)) {
      candidate = copySafePlainRecord(first);
    } else if (
      typeof first === "object" &&
      first !== null &&
      !isUnknownArray(first) &&
      !isSetValue(first)
    ) {
      return INVALID_ADMIN_INPUT;
    } else {
      candidate = { targetPath: first };
    }
  } else if (isPlainZeroArgObject(rawVal)) {
    candidate = copySafePlainRecord(rawVal);
  } else {
    return INVALID_ADMIN_INPUT;
  }

  if (typeof candidate === "symbol" || !isRecord(candidate)) {
    return candidate;
  }

  if (
    (candidate["targetPath"] === null ||
      candidate["targetPath"] === undefined) &&
    BACKUP_ALIAS_KEYS.some(
      (k) => candidate[k] !== null && candidate[k] !== undefined,
    )
  ) {
    Reflect.deleteProperty(candidate, "targetPath");
  }

  return stripNullAliasFields(
    resolveAliasesMoved(candidate, BACKUP_ALIAS_MAP),
    BACKUP_ALIAS_KEYS,
    "targetPath",
  );
};

export const ADMIN_TBL_KEYS = [
  "table",
  "tableName",
  "table_name",
  "tbl",
  "target",
  "index",
  "indexName",
  "index_name",
  "name",
] as const;

export const ADMIN_SCH_KEYS = ["schema", "database", "db", "alias"] as const;

export const ADMIN_TBL_ALIAS_MAP = {
  tableName: "table",
  table_name: "table",
  tbl: "table",
  target: "table",
  index: "table",
  indexName: "table",
  index_name: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
} as const;

export const analyzeTableField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Table name cannot be empty")
    .max(100, "Table name exceeds maximum allowed length of 100 characters"),
  "Invalid table name: expected a non-empty string",
);

export const analyzeSchemaField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Schema cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters"),
  "Invalid schema name: expected a non-empty string",
);

/** Preprocess handler input for `sqlite_analyze`: reject non-plain objects/symbols/proto and resolve aliases. */
export const preprocessAnalyzeInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    typeof rawVal === "symbol" ||
    typeof rawVal === "function" ||
    typeof rawVal === "bigint"
  ) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === null || typeof rawVal !== "object") {
    return rawVal;
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    hasForbiddenAdminOwnKeys(rawVal) ||
    hasDirtyAdminValue(rawVal, new WeakSet(), true)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const safeObj = copySafePlainRecord(rawVal);
  if (typeof safeObj === "symbol") {
    return safeObj;
  }
  const pre = stripBlankAliasGroups(
    stripNullOptionalFields(safeObj, [...ADMIN_TBL_KEYS, ...ADMIN_SCH_KEYS]),
    [ADMIN_TBL_KEYS, ADMIN_SCH_KEYS],
  );
  return stripBlankAliasGroups(
    resolveAliasesMoved(pre, ADMIN_TBL_ALIAS_MAP),
    [],
    ["table_name", "index_name"],
  );
};
