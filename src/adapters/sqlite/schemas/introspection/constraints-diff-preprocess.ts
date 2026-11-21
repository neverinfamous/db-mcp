/**
 * Direct MCP & Code Mode Input Preprocessors for `sqlite_constraint_analysis` and `sqlite_schema_diff`
 *
 * Cycle-free companion module (imports only `utils/type-guards.js`) so
 * `schemas/introspection/constraints-and-diff.ts` avoids circular ESM imports
 * with `tools/` or `codemode/`.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values. */
export const INVALID_CONSTRAINT_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-constraint-direct-input",
);

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values. */
export const INVALID_DIFF_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-diff-direct-input",
);

const FORBIDDEN_ANALYSIS_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const CONSTRAINT_DIRECT_KEYS: readonly string[] = [
  "table",
  "checks",
  "excludeSystemTables",
];

const DIFF_ROOT_OPTIONAL_KEYS = new Set<string>([
  "sections",
  "excludeSystemTables",
]);

const SNAPSHOT_SECTION_KEYS = new Set<string>([
  "tables",
  "views",
  "indexes",
  "triggers",
]);

const SNAPSHOT_TABLE_OPTIONAL_KEYS = new Set<string>([
  "columnCount",
  "rowCount",
  "columns",
]);

const SNAPSHOT_COLUMN_OPTIONAL_KEYS = new Set<string>([
  "type",
  "nullable",
  "primaryKey",
]);

const hasForbiddenAnalysisOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_ANALYSIS_OWN_KEYS.has(key),
  );

const isSetIterable = (val: unknown): val is Iterable<unknown> =>
  val instanceof Set ||
  (typeof val === "object" &&
    val !== null &&
    Object.prototype.toString.call(val) === "[object Set]" &&
    Symbol.iterator in val);

const isDirtyPrimitive = (val: unknown): boolean =>
  typeof val === "symbol" || typeof val === "function" || typeof val === "bigint";

const isInvalidDirectArrayContainer = (
  arr: unknown[],
  seen: WeakSet<object>,
): boolean =>
  hasExtraContainerProperties(arr, true) ||
  hasForbiddenAnalysisOwnKeys(arr) ||
  seen.has(arr);

const isDirtyDirectFlatArray = (
  arr: unknown[],
  seen: WeakSet<object>,
): boolean => {
  if (isInvalidDirectArrayContainer(arr, seen)) {
    return true;
  }
  for (let i = 0; i < arr.length; i++) {
    if (!(i in arr)) {
      return true;
    }
    const item = arr[i];
    if (
      isDirtyPrimitive(item) ||
      (typeof item === "number" && !Number.isFinite(item)) ||
      (typeof item === "object" && item !== null)
    ) {
      return true;
    }
  }
  return false;
};

const defineCleanProperty = (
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

/** Convert JSON `null` to `undefined` for optional Direct MCP registration slots. */
export const directIntrospectionAnalysisNullToUndefined = (
  val: unknown,
): unknown => (val === null ? undefined : val);

/** Code Mode unwrapper for 1-element string containers on `sqlite_constraint_analysis.table`. */
export const unwrapSingleTableInput = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
    return val[0];
  }
  if (isSetIterable(val)) {
    const arr = Array.from(val);
    if (arr.length === 1 && typeof arr[0] === "string") {
      return arr[0];
    }
  }
  return val;
};

/** Direct MCP preprocessor for `sqlite_constraint_analysis`. */
export const preprocessConstraintAnalysisDirectInput = (
  rawVal: unknown,
): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenAnalysisOwnKeys(rawVal)
  ) {
    return INVALID_CONSTRAINT_DIRECT_INPUT;
  }
  const seen = new WeakSet([rawVal]);
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (
      FORBIDDEN_ANALYSIS_OWN_KEYS.has(k) ||
      isDirtyPrimitive(v) ||
      (typeof v === "number" && !Number.isFinite(v))
    ) {
      return INVALID_CONSTRAINT_DIRECT_INPUT;
    }
    if (typeof v === "object" && v !== null) {
      if (!Array.isArray(v) || isDirtyDirectFlatArray(v, seen)) {
        return INVALID_CONSTRAINT_DIRECT_INPUT;
      }
    }
    if (
      CONSTRAINT_DIRECT_KEYS.includes(k) &&
      (v === null || v === undefined)
    ) {
      continue;
    }
    defineCleanProperty(clean, k, v);
  }
  return clean;
};

const sanitizeDirectJsonValue = (
  val: unknown,
  seen: WeakSet<object>,
): unknown => {
  if (
    val === null ||
    val === undefined ||
    typeof val === "string" ||
    typeof val === "boolean"
  ) {
    return val;
  }
  if (typeof val === "number") {
    return Number.isFinite(val) ? val : INVALID_DIFF_DIRECT_INPUT;
  }
  if (isDirtyPrimitive(val)) {
    return INVALID_DIFF_DIRECT_INPUT;
  }
  if (Array.isArray(val)) {
    if (isInvalidDirectArrayContainer(val, seen)) {
      return INVALID_DIFF_DIRECT_INPUT;
    }
    seen.add(val);
    const out: unknown[] = [];
    for (let i = 0; i < val.length; i++) {
      if (!(i in val)) {
        seen.delete(val);
        return INVALID_DIFF_DIRECT_INPUT;
      }
      const sanitized = sanitizeDirectJsonValue(val[i], seen);
      if (sanitized === INVALID_DIFF_DIRECT_INPUT) {
        seen.delete(val);
        return INVALID_DIFF_DIRECT_INPUT;
      }
      out.push(sanitized);
    }
    seen.delete(val);
    return out;
  }
  if (typeof val === "object") {
    if (
      !isPlainZeroArgObject(val) ||
      !isRecord(val) ||
      hasForbiddenAnalysisOwnKeys(val) ||
      seen.has(val)
    ) {
      return INVALID_DIFF_DIRECT_INPUT;
    }
    seen.add(val);
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (FORBIDDEN_ANALYSIS_OWN_KEYS.has(k)) {
        seen.delete(val);
        return INVALID_DIFF_DIRECT_INPUT;
      }
      const sanitized = sanitizeDirectJsonValue(v, seen);
      if (sanitized === INVALID_DIFF_DIRECT_INPUT) {
        seen.delete(val);
        return INVALID_DIFF_DIRECT_INPUT;
      }
      defineCleanProperty(clean, k, sanitized);
    }
    seen.delete(val);
    return clean;
  }
  return INVALID_DIFF_DIRECT_INPUT;
};

const sanitizeDirectColumnItem = (
  rawCol: unknown,
  seen: WeakSet<object>,
): unknown => {
  if (rawCol === null || typeof rawCol !== "object") {
    return isDirtyPrimitive(rawCol) ? INVALID_DIFF_DIRECT_INPUT : rawCol;
  }
  if (
    !isPlainZeroArgObject(rawCol) ||
    !isRecord(rawCol) ||
    hasForbiddenAnalysisOwnKeys(rawCol) ||
    seen.has(rawCol)
  ) {
    return INVALID_DIFF_DIRECT_INPUT;
  }
  seen.add(rawCol);
  const cleanCol: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawCol)) {
    if (FORBIDDEN_ANALYSIS_OWN_KEYS.has(k) || isDirtyPrimitive(v)) {
      seen.delete(rawCol);
      return INVALID_DIFF_DIRECT_INPUT;
    }
    if (SNAPSHOT_COLUMN_OPTIONAL_KEYS.has(k) && (v === null || v === undefined)) {
      continue;
    }
    if (k === "defaultValue") {
      if (v === undefined) continue;
      const sanitizedDefault = sanitizeDirectJsonValue(v, seen);
      if (sanitizedDefault === INVALID_DIFF_DIRECT_INPUT) {
        seen.delete(rawCol);
        return INVALID_DIFF_DIRECT_INPUT;
      }
      defineCleanProperty(cleanCol, k, sanitizedDefault);
      continue;
    }
    const sanitized = sanitizeDirectJsonValue(v, seen);
    if (sanitized === INVALID_DIFF_DIRECT_INPUT) {
      seen.delete(rawCol);
      return INVALID_DIFF_DIRECT_INPUT;
    }
    defineCleanProperty(cleanCol, k, sanitized);
  }
  seen.delete(rawCol);
  return cleanCol;
};

const sanitizeSnapshotSectionItem = (
  section: string,
  rawItem: unknown,
  seen: WeakSet<object>,
): unknown => {
  if (rawItem === null || typeof rawItem !== "object") {
    return isDirtyPrimitive(rawItem) ? INVALID_DIFF_DIRECT_INPUT : rawItem;
  }
  if (
    !isPlainZeroArgObject(rawItem) ||
    !isRecord(rawItem) ||
    hasForbiddenAnalysisOwnKeys(rawItem) ||
    seen.has(rawItem)
  ) {
    return INVALID_DIFF_DIRECT_INPUT;
  }
  seen.add(rawItem);
  const cleanItem: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawItem)) {
    if (FORBIDDEN_ANALYSIS_OWN_KEYS.has(k) || isDirtyPrimitive(v)) {
      seen.delete(rawItem);
      return INVALID_DIFF_DIRECT_INPUT;
    }
    if (section === "tables") {
      if (SNAPSHOT_TABLE_OPTIONAL_KEYS.has(k) && (v === null || v === undefined)) {
        continue;
      }
      if (k === "columns") {
        if (!Array.isArray(v)) {
          const sanitized = sanitizeDirectJsonValue(v, seen);
          if (sanitized === INVALID_DIFF_DIRECT_INPUT) {
            seen.delete(rawItem);
            return INVALID_DIFF_DIRECT_INPUT;
          }
          defineCleanProperty(cleanItem, k, sanitized);
          continue;
        }
        if (isInvalidDirectArrayContainer(v, seen)) {
          seen.delete(rawItem);
          return INVALID_DIFF_DIRECT_INPUT;
        }
        seen.add(v);
        const cleanCols: unknown[] = [];
        for (let i = 0; i < v.length; i++) {
          if (!(i in v)) {
            seen.delete(v);
            seen.delete(rawItem);
            return INVALID_DIFF_DIRECT_INPUT;
          }
          const sanitizedCol = sanitizeDirectColumnItem(v[i], seen);
          if (sanitizedCol === INVALID_DIFF_DIRECT_INPUT) {
            seen.delete(v);
            seen.delete(rawItem);
            return INVALID_DIFF_DIRECT_INPUT;
          }
          cleanCols.push(sanitizedCol);
        }
        seen.delete(v);
        defineCleanProperty(cleanItem, k, cleanCols);
        continue;
      }
    } else if (section === "indexes" && k === "unique") {
      if (v === null || v === undefined) continue;
    }
    const sanitized = sanitizeDirectJsonValue(v, seen);
    if (sanitized === INVALID_DIFF_DIRECT_INPUT) {
      seen.delete(rawItem);
      return INVALID_DIFF_DIRECT_INPUT;
    }
    defineCleanProperty(cleanItem, k, sanitized);
  }
  seen.delete(rawItem);
  return cleanItem;
};

const sanitizeDirectDiffSnapshot = (
  rawSnap: object,
  seen: WeakSet<object>,
): unknown => {
  if (
    !isPlainZeroArgObject(rawSnap) ||
    !isRecord(rawSnap) ||
    hasForbiddenAnalysisOwnKeys(rawSnap) ||
    seen.has(rawSnap)
  ) {
    return INVALID_DIFF_DIRECT_INPUT;
  }
  seen.add(rawSnap);
  const cleanSnap: Record<string, unknown> = {};
  for (const [sk, sv] of Object.entries(rawSnap)) {
    if (FORBIDDEN_ANALYSIS_OWN_KEYS.has(sk) || isDirtyPrimitive(sv)) {
      seen.delete(rawSnap);
      return INVALID_DIFF_DIRECT_INPUT;
    }
    if (SNAPSHOT_SECTION_KEYS.has(sk)) {
      if (sv === null || sv === undefined) {
        continue;
      }
      if (!Array.isArray(sv)) {
        const sanitized = sanitizeDirectJsonValue(sv, seen);
        if (sanitized === INVALID_DIFF_DIRECT_INPUT) {
          seen.delete(rawSnap);
          return INVALID_DIFF_DIRECT_INPUT;
        }
        defineCleanProperty(cleanSnap, sk, sanitized);
        continue;
      }
      if (isInvalidDirectArrayContainer(sv, seen)) {
        seen.delete(rawSnap);
        return INVALID_DIFF_DIRECT_INPUT;
      }
      seen.add(sv);
      const cleanItems: unknown[] = [];
      for (let i = 0; i < sv.length; i++) {
        if (!(i in sv)) {
          seen.delete(sv);
          seen.delete(rawSnap);
          return INVALID_DIFF_DIRECT_INPUT;
        }
        const sanitizedItem = sanitizeSnapshotSectionItem(sk, sv[i], seen);
        if (sanitizedItem === INVALID_DIFF_DIRECT_INPUT) {
          seen.delete(sv);
          seen.delete(rawSnap);
          return INVALID_DIFF_DIRECT_INPUT;
        }
        cleanItems.push(sanitizedItem);
      }
      seen.delete(sv);
      defineCleanProperty(cleanSnap, sk, cleanItems);
      continue;
    }
    const sanitized = sanitizeDirectJsonValue(sv, seen);
    if (sanitized === INVALID_DIFF_DIRECT_INPUT) {
      seen.delete(rawSnap);
      return INVALID_DIFF_DIRECT_INPUT;
    }
    defineCleanProperty(cleanSnap, sk, sanitized);
  }
  seen.delete(rawSnap);
  return cleanSnap;
};

/** Direct MCP preprocessor for `sqlite_schema_diff`. */
export const preprocessSchemaDiffDirectInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenAnalysisOwnKeys(rawVal)
  ) {
    return INVALID_DIFF_DIRECT_INPUT;
  }
  const seen = new WeakSet([rawVal]);
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (
      FORBIDDEN_ANALYSIS_OWN_KEYS.has(k) ||
      isDirtyPrimitive(v) ||
      (typeof v === "number" && !Number.isFinite(v))
    ) {
      return INVALID_DIFF_DIRECT_INPUT;
    }
    if (DIFF_ROOT_OPTIONAL_KEYS.has(k)) {
      if (v === null || v === undefined) {
        continue;
      }
      if (k === "sections") {
        if (typeof v === "object") {
          if (!Array.isArray(v) || isDirtyDirectFlatArray(v, seen)) {
            return INVALID_DIFF_DIRECT_INPUT;
          }
        }
        defineCleanProperty(clean, k, v);
        continue;
      }
      if (typeof v === "object") {
        return INVALID_DIFF_DIRECT_INPUT;
      }
      defineCleanProperty(clean, k, v);
      continue;
    }
    if (k === "baseline" || k === "target") {
      if (typeof v === "object" && v !== null) {
        const sanitizedSnap = sanitizeDirectDiffSnapshot(v, seen);
        if (sanitizedSnap === INVALID_DIFF_DIRECT_INPUT) {
          return INVALID_DIFF_DIRECT_INPUT;
        }
        defineCleanProperty(clean, k, sanitizedSnap);
      } else {
        defineCleanProperty(clean, k, v);
      }
      continue;
    }
    const sanitized = sanitizeDirectJsonValue(v, seen);
    if (sanitized === INVALID_DIFF_DIRECT_INPUT) {
      return INVALID_DIFF_DIRECT_INPUT;
    }
    defineCleanProperty(clean, k, sanitized);
  }
  return clean;
};
