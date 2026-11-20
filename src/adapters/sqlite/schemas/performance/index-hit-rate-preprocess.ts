import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

export const INVALID_INDEX_HIT_RATE_INPUT = Symbol.for(
  "db-mcp.invalid-index-hit-rate-input",
);

export const INVALID_INDEX_HIT_RATE_CODE_MODE_INPUT = Symbol.for(
  "db-mcp.invalid-index-hit-rate-code-mode-input",
);

const FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const DOCUMENTED_INDEX_HIT_RATE_DIRECT_KEYS = new Set<string>([
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
  "excludeSystemIndexes",
  "excludeSystem",
  "includeSystemIndexes",
  "includeSystem",
]);

const hasForbiddenIndexHitRateOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(key),
  );

const defineCleanProp = (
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

const isIterableObj = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" && val !== null && Symbol.iterator in val;

const isSetInstance = (val: unknown): val is object & Iterable<unknown> =>
  val instanceof Set ||
  (isIterableObj(val) &&
    Object.prototype.toString.call(val) === "[object Set]");

const isMapInstance = (val: unknown): val is object & Iterable<unknown> =>
  val instanceof Map ||
  (isIterableObj(val) &&
    Object.prototype.toString.call(val) === "[object Map]");

const hasDeepDirtyDirectValue = (
  val: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val !== "object") {
    return (
      typeof val === "symbol" ||
      typeof val === "function" ||
      typeof val === "bigint" ||
      (typeof val === "number" && !Number.isFinite(val))
    );
  }
  if (seen.has(val) || hasForbiddenIndexHitRateOwnKeys(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    for (let i = 0; i < val.length; i++) {
      if (
        !Object.hasOwn(val, String(i)) ||
        hasDeepDirtyDirectValue(val[i], seen)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  for (const [k, v] of Object.entries(val)) {
    if (
      FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(k) ||
      hasDeepDirtyDirectValue(v, seen)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const hasDeepDirtyCodeModeValue = (
  val: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val !== "object") {
    return (
      typeof val === "symbol" ||
      typeof val === "function" ||
      (typeof val === "number" && !Number.isFinite(val))
    );
  }
  if (seen.has(val) || hasForbiddenIndexHitRateOwnKeys(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    for (let i = 0; i < val.length; i++) {
      if (
        !Object.hasOwn(val, String(i)) ||
        hasDeepDirtyCodeModeValue(val[i], seen)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isSetInstance(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    for (const item of val) {
      if (hasDeepDirtyCodeModeValue(item, seen)) {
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
        FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(k) ||
        hasDeepDirtyCodeModeValue(v, seen)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  for (const [k, v] of Object.entries(val)) {
    if (
      FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(k) ||
      hasDeepDirtyCodeModeValue(v, seen)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const extractCleanMapObject = (
  mapVal: object & Iterable<unknown>,
): Record<string, unknown> => {
  const clean: Record<string, unknown> = {};
  for (const entry of mapVal) {
    if (!Array.isArray(entry) || entry.length < 2) {
      continue;
    }
    const rawKey: unknown = entry[0];
    const entryVal: unknown = entry[1];
    if (
      typeof rawKey === "string" &&
      !FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(rawKey)
    ) {
      defineCleanProp(clean, rawKey, entryVal);
    }
  }
  return clean;
};

/**
 * Direct MCP preprocessor for `sqlite_index_hit_rate`:
 * Accepts `undefined` (as `{}`) or clean plain objects with no Symbol/`__proto__`/
 * `constructor`/`prototype`/cycle/BigInt/non-finite/non-plain values, leaving all
 * properties literal for strict `IndexHitRateDirectPostPreprocessSchema` validation.
 */
export const preprocessIndexHitRateDirectParams = (val: unknown): unknown => {
  if (val === undefined) return {};
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasForbiddenIndexHitRateOwnKeys(val) ||
    hasDeepDirtyDirectValue(val, new WeakSet())
  ) {
    return INVALID_INDEX_HIT_RATE_INPUT;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(k)) {
      return INVALID_INDEX_HIT_RATE_INPUT;
    }
    if (DOCUMENTED_INDEX_HIT_RATE_DIRECT_KEYS.has(k)) {
      if (v === null || v === undefined) {
        continue;
      }
      if (typeof v === "object") {
        return INVALID_INDEX_HIT_RATE_INPUT;
      }
    }
    defineCleanProp(clean, k, v);
  }
  return clean;
};

const unwrapIndexHitRateCodeModeInternal = (val: unknown): unknown => {
  if (val === null || val === undefined) return {};
  if (isMapInstance(val)) {
    return unwrapIndexHitRateCodeModeInternal(extractCleanMapObject(val));
  }
  if (isSetInstance(val)) {
    return unwrapIndexHitRateCodeModeInternal(Array.from(val));
  }
  const isBoolLike = (v: unknown): boolean =>
    typeof v === "boolean" ||
    v === 1 ||
    v === 0 ||
    v === 1n ||
    v === 0n ||
    (typeof v === "string" &&
      ["true", "false", "1", "0"].includes(
        v.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase(),
      ));
  const cleanSchemaStr = (s: string): string =>
    s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase();
  if (Array.isArray(val)) {
    const arr: unknown[] = val;
    if (arr.length === 0) return {};
    if (arr.length === 1) {
      const first = arr[0];
      if (first === null || first === undefined) return {};
      if (typeof first === "object") {
        return unwrapIndexHitRateCodeModeInternal(first);
      }
      if (isBoolLike(first)) return { excludeSystemIndexes: first };
      if (
        typeof first === "string" &&
        ["main", "temp"].includes(cleanSchemaStr(first))
      ) {
        return { schema: first };
      }
      return { table: first };
    }
    const out: Record<string, unknown> = {};
    const strItems = arr.filter(
      (item): item is string => typeof item === "string" && !isBoolLike(item),
    );
    const firstStrIsSchema =
      strItems.length >= 2 &&
      (["main", "temp"].includes(cleanSchemaStr(strItems[0] ?? "")) ||
        (!(strItems[0] ?? "").includes(".") &&
          (strItems[1] ?? "").includes(".")));
    for (const item of arr) {
      if (item === null || item === undefined) continue;
      if (isMapInstance(item)) {
        const mapped = unwrapIndexHitRateCodeModeInternal(
          extractCleanMapObject(item),
        );
        if (isRecord(mapped)) {
          for (const [mk, mv] of Object.entries(mapped)) {
            if (!FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(mk)) {
              defineCleanProp(out, mk, mv);
            }
          }
        }
      } else if (isPlainZeroArgObject(item) && isRecord(item)) {
        const mapped = unwrapIndexHitRateCodeModeInternal(item);
        if (isRecord(mapped)) {
          for (const [mk, mv] of Object.entries(mapped)) {
            if (!FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(mk)) {
              defineCleanProp(out, mk, mv);
            }
          }
        }
      } else if (isBoolLike(item) && out["excludeSystemIndexes"] === undefined) {
        defineCleanProp(out, "excludeSystemIndexes", item);
      } else if (typeof item === "string") {
        if (
          strItems.length === 1 &&
          ["main", "temp"].includes(cleanSchemaStr(item)) &&
          out["schema"] === undefined
        ) {
          defineCleanProp(out, "schema", item);
        } else if (firstStrIsSchema) {
          if (out["schema"] === undefined) defineCleanProp(out, "schema", item);
          else if (out["table"] === undefined) defineCleanProp(out, "table", item);
        } else {
          if (out["table"] === undefined) defineCleanProp(out, "table", item);
          else if (out["schema"] === undefined) defineCleanProp(out, "schema", item);
        }
      }
    }
    return unwrapIndexHitRateCodeModeInternal(out);
  }
  if (typeof val === "object") {
    if (!isPlainZeroArgObject(val) || !isRecord(val)) {
      return INVALID_INDEX_HIT_RATE_CODE_MODE_INPUT;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (!FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(k)) {
        defineCleanProp(out, k, v);
      }
    }
    const snakeAliases: [string, string][] = [
      ["table_name", "tableName"],
      ["exclude_system_indexes", "excludeSystemIndexes"],
      ["exclude_system", "excludeSystem"],
      ["include_system_indexes", "includeSystemIndexes"],
      ["include_system", "includeSystem"],
    ];
    for (const [snakeKey, camelKey] of snakeAliases) {
      if (Object.hasOwn(out, snakeKey)) {
        if (out[camelKey] === undefined) {
          defineCleanProp(out, camelKey, out[snakeKey]);
        }
        Reflect.deleteProperty(out, snakeKey);
      }
    }
    const fieldKeys = [
      "table",
      "tableName",
      "tbl",
      "name",
      "schema",
      "database",
      "db",
      "alias",
      "excludeSystemIndexes",
      "excludeSystem",
      "includeSystemIndexes",
      "includeSystem",
    ];
    for (const k of fieldKeys) {
      let fv = out[k];
      if (isSetInstance(fv)) {
        fv = Array.from(fv);
      }
      if (Array.isArray(fv)) {
        const arrVal: unknown[] = fv;
        if (arrVal.length === 0) {
          Reflect.deleteProperty(out, k);
        } else if (arrVal.length === 1) {
          defineCleanProp(out, k, arrVal[0]);
        } else if (
          arrVal.length === 2 &&
          typeof arrVal[0] === "string" &&
          typeof arrVal[1] === "string"
        ) {
          const s0 = cleanSchemaStr(arrVal[0]);
          const s1 = cleanSchemaStr(arrVal[1]);
          if (["main", "temp"].includes(s0) && !["main", "temp"].includes(s1)) {
            if (out["schema"] === undefined) {
              defineCleanProp(out, "schema", arrVal[0]);
            }
            defineCleanProp(out, k, arrVal[1]);
          } else {
            defineCleanProp(out, k, arrVal[0]);
            if (out["schema"] === undefined) {
              defineCleanProp(out, "schema", arrVal[1]);
            }
          }
        }
      }
    }
    return out;
  }
  return INVALID_INDEX_HIT_RATE_CODE_MODE_INPUT;
};

/**
 * Code Mode preprocessor for `sqlite_index_hit_rate`:
 * Rejects cycles, non-plain objects, Symbols, dirty containers, and own
 * `__proto__`/`constructor`/`prototype` keys while unwrapping positional arrays,
 * `Set`/`Map` containers, `[schema, table]` tuples, and `snake_case` aliases.
 */
export const unwrapIndexHitRateInput = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return {};
  }
  if (hasDeepDirtyCodeModeValue(val, new WeakSet())) {
    return INVALID_INDEX_HIT_RATE_CODE_MODE_INPUT;
  }
  return unwrapIndexHitRateCodeModeInternal(val);
};
