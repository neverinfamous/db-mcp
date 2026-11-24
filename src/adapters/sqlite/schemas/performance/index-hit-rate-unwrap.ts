/**
 * Code Mode Container Unwrapping Helpers for `performance/index-hit-rate-preprocess.ts`
 */

import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { isMapLike, isSetLike } from "../schema-container-guards.js";

export const INVALID_INDEX_HIT_RATE_CODE_MODE_INPUT = Symbol.for(
  "db-mcp.invalid-index-hit-rate-code-mode-input",
);

export const FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

export const defineCleanIndexHitRateProp = (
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

const extractCleanMapObject = (
  mapVal: object & Iterable<[unknown, unknown]>,
): Record<string, unknown> => {
  const clean: Record<string, unknown> = {};
  for (const [rawKey, entryVal] of mapVal) {
    if (
      typeof rawKey === "string" &&
      !FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(rawKey)
    ) {
      defineCleanIndexHitRateProp(clean, rawKey, entryVal);
    }
  }
  return clean;
};

const isIndexHitRateBoolLike = (v: unknown): boolean =>
  typeof v === "boolean" ||
  v === 1 ||
  v === 0 ||
  v === 1n ||
  v === 0n ||
  (typeof v === "string" &&
    ["true", "false", "1", "0"].includes(
      v.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase(),
    ));

const cleanIndexHitRateSchemaStr = (s: string): string =>
  s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase();

const mergeMappedIndexHitRateProps = (
  out: Record<string, unknown>,
  mapped: unknown,
): void => {
  if (!isRecord(mapped)) return;
  for (const [mk, mv] of Object.entries(mapped)) {
    if (!FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(mk)) {
      defineCleanIndexHitRateProp(out, mk, mv);
    }
  }
};

const unwrapIndexHitRateArray = (arr: unknown[]): unknown => {
  if (arr.length === 0) return {};
  if (arr.length === 1) {
    const first = arr[0];
    if (first === null || first === undefined) return {};
    if (typeof first === "object") {
      return unwrapIndexHitRateCodeModeInternal(first);
    }
    if (isIndexHitRateBoolLike(first)) return { excludeSystemIndexes: first };
    if (
      typeof first === "string" &&
      ["main", "temp"].includes(cleanIndexHitRateSchemaStr(first))
    ) {
      return { schema: first };
    }
    return { table: first };
  }
  const out: Record<string, unknown> = {};
  const strItems = arr.filter(
    (item): item is string =>
      typeof item === "string" && !isIndexHitRateBoolLike(item),
  );
  const firstStrIsSchema =
    strItems.length >= 2 &&
    (["main", "temp"].includes(cleanIndexHitRateSchemaStr(strItems[0] ?? "")) ||
      (!(strItems[0] ?? "").includes(".") && (strItems[1] ?? "").includes(".")));
  for (const item of arr) {
    if (item === null || item === undefined) continue;
    if (isMapLike(item)) {
      mergeMappedIndexHitRateProps(
        out,
        unwrapIndexHitRateCodeModeInternal(extractCleanMapObject(item)),
      );
    } else if (isPlainZeroArgObject(item) && isRecord(item)) {
      mergeMappedIndexHitRateProps(
        out,
        unwrapIndexHitRateCodeModeInternal(item),
      );
    } else if (
      isIndexHitRateBoolLike(item) &&
      out["excludeSystemIndexes"] === undefined
    ) {
      defineCleanIndexHitRateProp(out, "excludeSystemIndexes", item);
    } else if (typeof item === "string") {
      assignIndexHitRatePositionalString(
        out,
        item,
        strItems.length,
        firstStrIsSchema,
      );
    }
  }
  return unwrapIndexHitRateCodeModeInternal(out);
};

const assignIndexHitRatePositionalString = (
  out: Record<string, unknown>,
  item: string,
  strCount: number,
  firstStrIsSchema: boolean,
): void => {
  if (
    strCount === 1 &&
    ["main", "temp"].includes(cleanIndexHitRateSchemaStr(item)) &&
    out["schema"] === undefined
  ) {
    defineCleanIndexHitRateProp(out, "schema", item);
    return;
  }
  if (firstStrIsSchema) {
    if (out["schema"] === undefined) defineCleanIndexHitRateProp(out, "schema", item);
    else if (out["table"] === undefined) defineCleanIndexHitRateProp(out, "table", item);
    return;
  }
  if (out["table"] === undefined) defineCleanIndexHitRateProp(out, "table", item);
  else if (out["schema"] === undefined) defineCleanIndexHitRateProp(out, "schema", item);
};

const INDEX_HIT_RATE_SNAKE_ALIASES: readonly [string, string][] = [
  ["table_name", "tableName"],
  ["exclude_system_indexes", "excludeSystemIndexes"],
  ["exclude_system", "excludeSystem"],
  ["include_system_indexes", "includeSystemIndexes"],
  ["include_system", "includeSystem"],
];

const INDEX_HIT_RATE_FIELD_KEYS = [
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
] as const;

const unwrapIndexHitRateTupleField = (
  out: Record<string, unknown>,
  k: string,
): void => {
  let fv = out[k];
  if (isSetLike(fv)) fv = Array.from(fv);
  if (!Array.isArray(fv)) return;
  const arrVal: unknown[] = fv;
  if (arrVal.length === 0) {
    Reflect.deleteProperty(out, k);
    return;
  }
  if (arrVal.length === 1) {
    defineCleanIndexHitRateProp(out, k, arrVal[0]);
    return;
  }
  if (
    arrVal.length === 2 &&
    typeof arrVal[0] === "string" &&
    typeof arrVal[1] === "string"
  ) {
    const s0 = cleanIndexHitRateSchemaStr(arrVal[0]);
    const s1 = cleanIndexHitRateSchemaStr(arrVal[1]);
    if (["main", "temp"].includes(s0) && !["main", "temp"].includes(s1)) {
      if (out["schema"] === undefined) {
        defineCleanIndexHitRateProp(out, "schema", arrVal[0]);
      }
      defineCleanIndexHitRateProp(out, k, arrVal[1]);
    } else {
      defineCleanIndexHitRateProp(out, k, arrVal[0]);
      if (out["schema"] === undefined) {
        defineCleanIndexHitRateProp(out, "schema", arrVal[1]);
      }
    }
  }
};

export const unwrapIndexHitRateCodeModeInternal = (val: unknown): unknown => {
  if (val === null || val === undefined) return {};
  if (isMapLike(val)) {
    return unwrapIndexHitRateCodeModeInternal(extractCleanMapObject(val));
  }
  if (isSetLike(val)) {
    return unwrapIndexHitRateCodeModeInternal(Array.from(val));
  }
  if (Array.isArray(val)) {
    const arr: unknown[] = val;
    return unwrapIndexHitRateArray(arr);
  }
  if (typeof val !== "object") {
    return INVALID_INDEX_HIT_RATE_CODE_MODE_INPUT;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return INVALID_INDEX_HIT_RATE_CODE_MODE_INPUT;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (!FORBIDDEN_INDEX_HIT_RATE_OWN_KEYS.has(k)) {
      defineCleanIndexHitRateProp(out, k, v);
    }
  }
  for (const [snakeKey, camelKey] of INDEX_HIT_RATE_SNAKE_ALIASES) {
    if (Object.hasOwn(out, snakeKey)) {
      if (out[camelKey] === undefined) {
        defineCleanIndexHitRateProp(out, camelKey, out[snakeKey]);
      }
      Reflect.deleteProperty(out, snakeKey);
    }
  }
  for (const k of INDEX_HIT_RATE_FIELD_KEYS) {
    unwrapIndexHitRateTupleField(out, k);
  }
  return out;
};
