/**
 * Direct MCP & Code Mode Input Preprocessors for `sqlite_schema_snapshot`
 *
 * Cycle-free companion module (imports only `utils/type-guards.js`) so
 * `schemas/introspection/snapshot.ts` avoids circular ESM imports with
 * `tools/` or `codemode/`.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values. */
export const INVALID_SNAPSHOT_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-snapshot-direct-input",
);

const FORBIDDEN_SNAPSHOT_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const SCHEMA_SNAPSHOT_DIRECT_KEYS: readonly string[] = [
  "sections",
  "compact",
  "excludeSystemTables",
];

const hasForbiddenSnapshotOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_SNAPSHOT_OWN_KEYS.has(key),
  );

const isDirtyPrimitive = (val: unknown): boolean =>
  typeof val === "symbol" || typeof val === "function" || typeof val === "bigint";

const hasDirtyDirectArray = (
  arr: unknown[],
  seen: WeakSet<object>,
): boolean => {
  if (
    seen.has(arr) ||
    hasExtraContainerProperties(arr, true) ||
    hasForbiddenSnapshotOwnKeys(arr)
  ) {
    return true;
  }
  seen.add(arr);
  for (let i = 0; i < arr.length; i++) {
    if (!(i in arr)) {
      seen.delete(arr);
      return true;
    }
    const item = arr[i];
    if (
      isDirtyPrimitive(item) ||
      (typeof item === "number" && !Number.isFinite(item))
    ) {
      seen.delete(arr);
      return true;
    }
    if (typeof item === "object" && item !== null) {
      if (!Array.isArray(item) || hasDirtyDirectArray(item, seen)) {
        seen.delete(arr);
        return true;
      }
    }
  }
  seen.delete(arr);
  return false;
};

const isSetIterable = (val: unknown): val is object & Iterable<unknown> => {
  if (val instanceof Set) return true;
  if (typeof val !== "object" || val === null) return false;
  try {
    Set.prototype.values.call(val);
    return true;
  } catch {
    return false;
  }
};

/** Convert JSON `null` to `undefined` for optional Direct MCP registration slots. */
export const directSnapshotNullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

/** Direct MCP preprocessor for `sqlite_schema_snapshot`. */
export const preprocessSchemaSnapshotDirectInput = (
  rawVal: unknown,
): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenSnapshotOwnKeys(rawVal)
  ) {
    return INVALID_SNAPSHOT_DIRECT_INPUT;
  }
  const seen = new WeakSet([rawVal]);
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (
      FORBIDDEN_SNAPSHOT_OWN_KEYS.has(k) ||
      isDirtyPrimitive(v) ||
      (typeof v === "number" && !Number.isFinite(v))
    ) {
      return INVALID_SNAPSHOT_DIRECT_INPUT;
    }
    if (typeof v === "object" && v !== null) {
      if (!Array.isArray(v) || hasDirtyDirectArray(v, seen)) {
        return INVALID_SNAPSHOT_DIRECT_INPUT;
      }
    }
    if (
      SCHEMA_SNAPSHOT_DIRECT_KEYS.includes(k) &&
      (v === null || v === undefined)
    ) {
      continue;
    }
    Object.defineProperty(clean, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return clean;
};

export const SECTION_ALIAS_MAP: Record<string, string> = {
  table: "tables",
  view: "views",
  index: "indexes",
  indices: "indexes",
  trigger: "triggers",
  "missing-pk": "missing_pk",
  "missing-not-null": "missing_not_null",
  "unindexed-fk": "unindexed_fk",
  "missing-fk": "missing_fk",
};

export const unquoteSectionItem = (s: string): string => {
  const raw = s.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase();
  return SECTION_ALIAS_MAP[raw] ?? raw;
};

export const unwrapWildcardSections = (arr: unknown[]): unknown =>
  arr.length > 0 && arr.every((x) => x === "all" || x === "*")
    ? undefined
    : arr;

export const normalizeSections = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (isSetIterable(val)) {
    return normalizeSections(Array.from(val));
  }
  if (typeof val === "string") {
    const rawTrimmed = val.trim();
    if (rawTrimmed.startsWith("[") && rawTrimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(rawTrimmed);
        if (Array.isArray(parsed)) {
          return normalizeSections(parsed);
        }
      } catch {
        // Fall through to comma/string handling
      }
    }
    const trimmed = unquoteSectionItem(rawTrimmed);
    if (trimmed.includes(",")) {
      const parts = rawTrimmed
        .split(",")
        .map(unquoteSectionItem)
        .filter((s) => s.length > 0);
      return unwrapWildcardSections(parts.length > 0 ? parts : [trimmed]);
    }
    return unwrapWildcardSections([trimmed]);
  }
  if (Array.isArray(val)) {
    const mapped = val.flatMap((item: unknown): unknown[] => {
      if (typeof item === "string") {
        const rawTrimmed = item.trim();
        if (rawTrimmed.startsWith("[") && rawTrimmed.endsWith("]")) {
          try {
            const parsed: unknown = JSON.parse(rawTrimmed);
            if (Array.isArray(parsed)) {
              const nested = normalizeSections(parsed);
              if (Array.isArray(nested)) {
                const nestedItems: unknown[] = nested;
                return nestedItems;
              }
              return nested === undefined ? ["all"] : [nested];
            }
          } catch {
            // Fall through
          }
        }
        const trimmed = unquoteSectionItem(rawTrimmed);
        if (trimmed.includes(",")) {
          const parts = rawTrimmed
            .split(",")
            .map(unquoteSectionItem)
            .filter((s) => s.length > 0);
          return parts.length > 0 ? parts : [trimmed];
        }
        return [trimmed];
      }
      return [item];
    });
    return unwrapWildcardSections(mapped);
  }
  return val;
};
