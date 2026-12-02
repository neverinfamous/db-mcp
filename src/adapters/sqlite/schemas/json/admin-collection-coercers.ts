import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { hasForbiddenCoreOwnKeys } from "../core/queries-direct-preprocess.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  copySafePlainRecord,
  extractSafeMapRecord,
} from "../core/upsert-and-batch-coercion.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";

/** Mapping from a canonical parameter key to its accepted alias keys. */
export interface AliasGroup {
  readonly canonical: string;
  readonly aliases: readonly string[];
}

const isSetLike = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]") &&
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

/** Unwrap clean `Array` or `Set` containers, returning `INVALID_JSON_CORE_INPUT` on dirty containers. */
export const unwrapCleanListContainer = (
  val: unknown,
): unknown[] | symbol | undefined => {
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    for (let i = 0; i < val.length; i += 1) {
      if (!Object.hasOwn(val, i)) {
        return INVALID_JSON_CORE_INPUT;
      }
    }
    return Array.from<unknown>(val);
  }
  if (isSetLike(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    return Array.from(val);
  }
  return undefined;
};

/** Promote alias keys into canonical keys only when canonical is `undefined`, then strip aliases. */
export const promoteAliasGroups = (
  target: Record<string, unknown>,
  groups: readonly AliasGroup[],
): void => {
  for (const group of groups) {
    if (target[group.canonical] === undefined) {
      for (const alias of group.aliases) {
        if (target[alias] !== undefined) {
          target[group.canonical] = target[alias];
          break;
        }
      }
    }
    for (const alias of group.aliases) {
      Reflect.deleteProperty(target, alias);
    }
  }
};

const replaceSymbolItems = (val: unknown): unknown => {
  if (typeof val === "symbol") {
    return NaN;
  }
  if (!Array.isArray(val)) {
    return val;
  }
  const items: readonly unknown[] = val;
  return items.some((item) => typeof item === "symbol")
    ? items.map((item) => (typeof item === "symbol" ? NaN : item))
    : items;
};

/**
 * Wrap a coercer for field-level `z.preprocess()` so sentinel symbols fall back
 * to the raw input value (avoiding `"received symbol"` Zod type errors).
 */
export const withoutSymbolSentinel =
  (coercer: (val: unknown) => unknown): ((val: unknown) => unknown) =>
  (val: unknown): unknown => {
    if (typeof val === "symbol") {
      return NaN;
    }
    const coerced = coercer(val);
    return replaceSymbolItems(typeof coerced === "symbol" ? val : coerced);
  };

/** Strictly coerce `sampleSize` integer inputs (leaving blank strings, hex, NaN, floats rejected). */
export const coerceAnalyzeSampleSize = (val: unknown): unknown => {
  if (val === undefined || val === null) {
    return undefined;
  }
  if (
    typeof val === "object" ||
    typeof val === "boolean" ||
    typeof val === "symbol"
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^(['"`])(.*)\1$/, "$2").trim();
    if (trimmed === "" || /^0[xbo]/i.test(trimmed)) {
      return val;
    }
    if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      return val;
    }
    const num = Number(trimmed);
    return Number.isNaN(num) ? val : Object.is(num, -0) ? 0 : num;
  }
  return val;
};

/** Strictly coerce boolean inputs for `timestamps` (leaving blank/invalid strings rejected). */
export const coerceCreateCollectionBoolean = (val: unknown): unknown => {
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val === "object" || typeof val === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  if (typeof val === "boolean") {
    return val;
  }
  if (val === 1 || val === 1n) {
    return true;
  }
  if (val === 0 || val === 0n) {
    return false;
  }
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^(['"`])(.*)\1$/, "$2")
      .trim()
      .toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") {
      return true;
    }
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off") {
      return false;
    }
  }
  return val;
};

const INDEX_ITEM_PATH_ALIASES = [
  "jsonPath",
  "json_path",
  "field",
  "expr",
  "expression",
  "column",
] as const;

const INDEX_ITEM_NAME_ALIASES = ["indexName", "index_name"] as const;

const coerceIndexItem = (rawItem: unknown): unknown => {
  if (typeof rawItem === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  if (typeof rawItem === "string") {
    return { path: rawItem };
  }
  const mapRecord = extractSafeMapRecord(rawItem);
  if (mapRecord === INVALID_CORE_UPSERT_BATCH_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  const sourceItem = mapRecord ?? rawItem;
  if (!isPlainZeroArgObject(sourceItem) || !isRecord(sourceItem)) {
    return rawItem;
  }
  if (hasForbiddenCoreOwnKeys(sourceItem)) {
    return INVALID_JSON_CORE_INPUT;
  }
  const safe = copySafePlainRecord(sourceItem);
  if (safe === INVALID_CORE_UPSERT_BATCH_INPUT || !isRecord(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (Object.values(safe).some((v) => typeof v === "symbol")) {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroups(safe, [
    { canonical: "path", aliases: INDEX_ITEM_PATH_ALIASES },
    { canonical: "name", aliases: INDEX_ITEM_NAME_ALIASES },
  ]);

  if (safe["name"] === null || safe["name"] === undefined) {
    Reflect.deleteProperty(safe, "name");
  }

  if (safe["path"] === undefined && !Object.hasOwn(safe, "path")) {
    const entries = Object.entries(safe);
    if (entries.length === 1) {
      const entry = entries[0];
      if (entry?.[0].trim().startsWith("$")) {
        const [pathKey, nameVal] = entry;
        if (nameVal === undefined || nameVal === null || nameVal === "") {
          return { path: pathKey };
        }
        return { path: pathKey, name: nameVal };
      }
    }
  }

  return safe;
};

const splitCsvJsonPaths = (input: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let inString: string | null = null;
  let bracketDepth = 0;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? "";
    if (inString !== null) {
      current += ch;
      if (ch === inString && input[i - 1] !== "\\") {
        inString = null;
      }
    } else if (ch === '"' || ch === "'") {
      inString = ch;
      current += ch;
    } else if (ch === "[") {
      bracketDepth++;
      current += ch;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
      current += ch;
    } else if (ch === "," && bracketDepth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0) {
    parts.push(current.trim());
  }
  return parts;
};

const coerceCollectionIndexRecord = (recordSource: object): unknown => {
  if (
    !isPlainZeroArgObject(recordSource) ||
    !isRecord(recordSource) ||
    hasForbiddenCoreOwnKeys(recordSource)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  const safeRecord = copySafePlainRecord(recordSource);
  if (safeRecord === INVALID_CORE_UPSERT_BATCH_INPUT || !isRecord(safeRecord)) {
    return INVALID_JSON_CORE_INPUT;
  }
  const coercedSingle = coerceIndexItem(safeRecord);
  if (coercedSingle === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (
    isRecord(coercedSingle) &&
    (Object.hasOwn(coercedSingle, "path") || coercedSingle["path"] !== undefined)
  ) {
    return [coercedSingle];
  }
  const entries = Object.entries(safeRecord);
  if (entries.some(([, nameVal]) => typeof nameVal === "symbol")) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (entries.length > 0 && entries.every(([k]) => k.trim().startsWith("$"))) {
    return entries.map(([path, nameVal]) =>
      nameVal === undefined || nameVal === null || nameVal === ""
        ? { path }
        : { path, name: nameVal },
    );
  }
  return safeRecord;
};

const coerceCollectionIndexesInner = (val: unknown, depth: number): unknown => {
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  const listItems = unwrapCleanListContainer(val);
  if (typeof listItems === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  if (listItems !== undefined) {
    const mapped: unknown[] = [];
    for (const item of listItems) {
      const coerced = coerceIndexItem(item);
      if (coerced === INVALID_JSON_CORE_INPUT) {
        return INVALID_JSON_CORE_INPUT;
      }
      mapped.push(coerced);
    }
    return mapped;
  }

  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^(['"`])(.*)\1$/, "$2").trim();
    if (depth < 2 && (trimmed.startsWith("[") || trimmed.startsWith("{"))) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed) || isRecord(parsed)) {
          return coerceCollectionIndexesInner(parsed, depth + 1);
        }
      } catch {
        // Treat non-JSON strings as CSV or single JSON path
      }
    }
    if (val.includes(",")) {
      const parts = splitCsvJsonPaths(val.trim());
      if (parts.length > 1 && parts.every((p) => p.startsWith("$"))) {
        return parts.map((path) => ({ path }));
      }
    }
    return [{ path: val }];
  }

  const mapRecord = extractSafeMapRecord(val);
  if (mapRecord === INVALID_CORE_UPSERT_BATCH_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  const recordSource = mapRecord ?? val;
  if (typeof recordSource === "object" && recordSource !== null) {
    return coerceCollectionIndexRecord(recordSource);
  }

  return val;
};

/** Coerce `indexes` shorthand strings, JSON strings, CSV paths, objects, Sets, and Maps. */
export const coerceCreateCollectionIndexes = (val: unknown): unknown =>
  coerceCollectionIndexesInner(val, 0);
