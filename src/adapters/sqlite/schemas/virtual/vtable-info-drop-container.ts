/**
 * Container & Positional Sequence Normalization Helpers for
 * `sqlite_virtual_table_info` and `sqlite_drop_virtual_table`.
 *
 * Isolates array/Set/Map sequence unwrapping and strict positional-vs-options
 * conflict detection so `vtable-info-drop-preprocess.ts` stays concise.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import { hasForbiddenAdminOwnKeys } from "../admin/admin-input-guards.js";
import { hasSparseArrayHole } from "../admin/backup-analyze-container.js";
import {
  ADMIN_SCH_KEYS,
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  unwrapAdminScalarItem,
} from "../admin/backup-analyze-preprocess.js";
import {
  isUnquotedBlankVtableVal,
  mergeVtableOptionRecordsChecked,
  trimStringsEqual,
  VTABLE_DROP_IF_EXISTS_ALIASES,
  VTABLE_DROP_IF_EXISTS_KEYS,
  VTABLE_INFO_TABLE_KEYS,
  vtableSchemaIdsEqual,
} from "./vtable-info-drop-record.js";

export {
  VTABLE_DROP_IF_EXISTS_ALIASES,
  VTABLE_DROP_IF_EXISTS_KEYS,
  VTABLE_INFO_TABLE_KEYS,
};

const VTABLE_BOOL_KEYWORDS = new Set([
  "true",
  "false",
  "1",
  "0",
  "yes",
  "no",
  "on",
  "off",
]);

const cleanVtableStr = (v: unknown): string =>
  typeof v === "string"
    ? v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase()
    : "";

const stripBalancedVtableQuotes = (trimmed: string): string => {
  const q = trimmed.slice(0, 1);
  const hasBalancedQuotes =
    trimmed.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    trimmed.endsWith(q) &&
    !trimmed.slice(1, -1).includes(q);
  return hasBalancedQuotes ? trimmed.slice(1, -1).trim() : trimmed;
};

const isVtableSchemaFirstPair = (s0: string, s1: string): boolean =>
  ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
  (!s0.includes(".") && s1.includes("."));

const isStrictVtableScalar = (val: unknown): boolean =>
  typeof val === "string" ||
  typeof val === "number" ||
  typeof val === "bigint" ||
  typeof val === "boolean";

/** True when a string matches an accepted Code Mode boolean keyword (ignoring balanced outer quotes). */
export const isVtableBoolKeyword = (v: unknown): boolean =>
  typeof v === "string" &&
  VTABLE_BOOL_KEYWORDS.has(
    stripBalancedVtableQuotes(v.trim()).toLowerCase(),
  );

/** Structured positional partition shared between schema preprocessing and Code Mode normalization. */
export type DropVtablePositionalSplit =
  | {
      kind: "ok";
      boolPositionals: unknown[];
      stringPositionals: string[];
    }
  | {
      kind: "tooManyBools" | "tooManyStrings";
    };

/**
 * Partition non-record positional arguments for `dropVirtualTable` into at most
 * one `ifExists` boolean-like value and at most two string identifiers.
 */
export const classifyDropVtablePositionals = (
  positionals: readonly unknown[],
  hasPopulatedTableOpt: boolean,
): DropVtablePositionalSplit => {
  const hasLiteralBoolOrNum = positionals.some(
    (p) =>
      typeof p === "boolean" ||
      typeof p === "number" ||
      typeof p === "bigint",
  );
  const boolPositionals: unknown[] = [];
  const stringPositionals: string[] = [];

  if (hasLiteralBoolOrNum) {
    for (const p of positionals) {
      if (
        typeof p === "boolean" ||
        typeof p === "number" ||
        typeof p === "bigint"
      ) {
        boolPositionals.push(p);
      } else if (typeof p === "string") {
        stringPositionals.push(p);
      }
    }
  } else if (positionals.length === 1) {
    const p0 = positionals[0];
    if (typeof p0 === "string") {
      if (isVtableBoolKeyword(p0) && hasPopulatedTableOpt) {
        boolPositionals.push(p0);
      } else {
        stringPositionals.push(p0);
      }
    }
  } else {
    for (const p of positionals) {
      if (typeof p !== "string") continue;
      if (isVtableBoolKeyword(p)) {
        boolPositionals.push(p);
      } else {
        stringPositionals.push(p);
      }
    }
  }

  if (boolPositionals.length > 1) return { kind: "tooManyBools" };
  if (stringPositionals.length > 2) return { kind: "tooManyStrings" };
  return { kind: "ok", boolPositionals, stringPositionals };
};

const extractSafeContainerList = (
  rawVal: unknown,
): unknown[] | symbol | undefined => {
  if (!isUnknownArray(rawVal) && !isSetValue(rawVal)) {
    return undefined;
  }
  const isArr = isUnknownArray(rawVal);
  if (
    hasExtraContainerProperties(rawVal, isArr) ||
    hasForbiddenAdminOwnKeys(rawVal) ||
    (isArr && hasSparseArrayHole(rawVal))
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const listVal = isArr ? rawVal : Array.from(rawVal);
  return listVal.some((a) => a === undefined || a === null)
    ? INVALID_ADMIN_INPUT
    : listVal;
};

const resolveVtableStringPositionals = (
  stringPositionals: readonly string[],
): { posTable?: string; posSchema?: string } => {
  if (stringPositionals.length === 1) {
    const p0 = stringPositionals[0];
    if (p0 === undefined) return {};
    const clean0 = cleanVtableStr(p0);
    return clean0 === "main" || clean0 === "temp"
      ? { posSchema: p0 }
      : { posTable: p0 };
  }
  if (stringPositionals.length === 2) {
    const p0 = stringPositionals[0];
    const p1 = stringPositionals[1];
    if (p0 === undefined || p1 === undefined) return {};
    return isVtableSchemaFirstPair(cleanVtableStr(p0), cleanVtableStr(p1))
      ? { posSchema: p0, posTable: p1 }
      : { posTable: p0, posSchema: p1 };
  }
  return {};
};

const mergePositionalStringGroup = (
  record: Record<string, unknown>,
  canonKey: "tableName" | "schema",
  val: string | undefined,
  groupKeys: readonly string[],
  compare: (a: unknown, b: unknown) => boolean,
): Record<string, unknown> | symbol => {
  if (val === undefined) return record;
  let hasGroupKey = false;
  for (const k of groupKeys) {
    const existing = record[k];
    if (existing === undefined || existing === null) continue;
    hasGroupKey = true;
    const existingScalar = unwrapAdminScalarItem(existing);
    if (
      (typeof existingScalar === "string" && existingScalar.trim() === "") ||
      val.trim() === "" ||
      !compare(existingScalar, val)
    ) {
      return INVALID_ADMIN_INPUT;
    }
  }
  return hasGroupKey ? record : { ...record, [canonKey]: val };
};

const mergePositionalDropBool = (
  record: Record<string, unknown>,
  val: unknown,
  coerceBool: (rawVal: unknown) => unknown,
): Record<string, unknown> | symbol => {
  if (val === undefined) return record;
  const posCoerced = coerceBool(val);
  let hasBoolOpt = false;
  for (const k of VTABLE_DROP_IF_EXISTS_KEYS) {
    const optVal = record[k];
    if (optVal === undefined || optVal === null) continue;
    hasBoolOpt = true;
    const optCoerced = coerceBool(optVal);
    if (
      typeof posCoerced !== "boolean" ||
      typeof optCoerced !== "boolean" ||
      !Object.is(posCoerced, optCoerced)
    ) {
      return INVALID_ADMIN_INPUT;
    }
  }
  return hasBoolOpt ? record : { ...record, ifExists: val };
};

const partitionVtableSequence = (
  filtered: readonly unknown[],
): { records: Record<string, unknown>[]; positionals: unknown[] } | symbol => {
  const records: Record<string, unknown>[] = [];
  const positionals: unknown[] = [];
  for (const item of filtered) {
    if (isPlainZeroArgObject(item)) {
      if (hasForbiddenAdminOwnKeys(item)) return INVALID_ADMIN_INPUT;
      const safeRec = copySafePlainRecord(item);
      if (typeof safeRec === "symbol") return safeRec;
      records.push(safeRec);
    } else if (isMapValue(item)) {
      if (hasForbiddenAdminOwnKeys(item)) return INVALID_ADMIN_INPUT;
      const safeMap = extractSafeMapRecord(item);
      if (typeof safeMap === "symbol") return safeMap;
      records.push(safeMap);
    } else if (typeof item === "object" && item !== null) {
      return INVALID_ADMIN_INPUT;
    } else {
      positionals.push(item);
    }
  }
  return { records, positionals };
};

const mergeUnwrappedPositionals = (
  merged: Record<string, unknown>,
  positionals: readonly unknown[],
  isDrop: boolean,
  coerceBool: (rawVal: unknown) => unknown,
): unknown => {
  const maxPos = isDrop ? 3 : 2;
  if (positionals.length > maxPos) return INVALID_ADMIN_INPUT;
  for (const pos of positionals) {
    const validType = isDrop
      ? typeof pos === "string" ||
        typeof pos === "number" ||
        typeof pos === "bigint" ||
        typeof pos === "boolean"
      : typeof pos === "string";
    if (!validType) return INVALID_ADMIN_INPUT;
  }

  let boolVal: unknown;
  let stringPositionals: string[];
  if (isDrop) {
    const hasTableOpt = VTABLE_INFO_TABLE_KEYS.some((k) => {
      const u = unwrapAdminScalarItem(merged[k]);
      return typeof u === "string" && u.trim() !== "";
    });
    const split = classifyDropVtablePositionals(positionals, hasTableOpt);
    if (split.kind !== "ok") return INVALID_ADMIN_INPUT;
    boolVal = split.boolPositionals[0];
    stringPositionals = split.stringPositionals;
  } else {
    stringPositionals = positionals.filter(
      (p): p is string => typeof p === "string",
    );
  }

  const { posTable, posSchema } =
    resolveVtableStringPositionals(stringPositionals);
  if (
    positionals.length > 0 &&
    ADMIN_SCH_KEYS.some(
      (k) =>
        Object.hasOwn(merged, k) &&
        merged[k] !== undefined &&
        merged[k] !== null &&
        isUnquotedBlankVtableVal(merged[k]),
    )
  ) {
    return INVALID_ADMIN_INPUT;
  }
  let out: Record<string, unknown> | symbol = mergePositionalStringGroup(
    merged,
    "tableName",
    posTable,
    VTABLE_INFO_TABLE_KEYS,
    trimStringsEqual,
  );
  if (typeof out === "symbol") return out;
  out = mergePositionalStringGroup(
    out,
    "schema",
    posSchema,
    ADMIN_SCH_KEYS,
    vtableSchemaIdsEqual,
  );
  if (typeof out === "symbol") return out;
  return isDrop ? mergePositionalDropBool(out, boolVal, coerceBool) : out;
};

/** Unwrap Array/Set/Map or positional+options sequences for info/drop schemas. */
export const unwrapVtableContainer = (
  rawVal: unknown,
  isDrop: boolean,
  coerceBool: (rawVal: unknown) => unknown,
): unknown => {
  if (isMapValue(rawVal)) {
    return hasForbiddenAdminOwnKeys(rawVal)
      ? INVALID_ADMIN_INPUT
      : extractSafeMapRecord(rawVal);
  }
  const filtered = extractSafeContainerList(rawVal);
  if (typeof filtered === "symbol") return filtered;
  if (filtered === undefined) {
    return isPlainZeroArgObject(rawVal) && !hasForbiddenAdminOwnKeys(rawVal)
      ? copySafePlainRecord(rawVal)
      : INVALID_ADMIN_INPUT;
  }
  if (filtered.length === 0) return {};
  if (filtered.length === 1) {
    const first = filtered[0];
    if (isPlainZeroArgObject(first)) {
      return hasForbiddenAdminOwnKeys(first)
        ? INVALID_ADMIN_INPUT
        : copySafePlainRecord(first);
    }
    if (isMapValue(first)) {
      return hasForbiddenAdminOwnKeys(first)
        ? INVALID_ADMIN_INPUT
        : extractSafeMapRecord(first);
    }
    return isStrictVtableScalar(first)
      ? { tableName: first }
      : INVALID_ADMIN_INPUT;
  }
  const partitioned = partitionVtableSequence(filtered);
  if (typeof partitioned === "symbol") return partitioned;
  const mergedRes = mergeVtableOptionRecordsChecked(
    partitioned.records,
    isDrop,
    coerceBool,
  );
  if (!mergedRes.ok) return INVALID_ADMIN_INPUT;
  return mergeUnwrappedPositionals(
    mergedRes.record,
    partitioned.positionals,
    isDrop,
    coerceBool,
  );
};
