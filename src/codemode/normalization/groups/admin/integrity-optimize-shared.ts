/**
 * Shared Container, Coercion, Merging & Conflict-Assertion Helpers
 * for Code Mode `admin.integrityCheck` (`admin.check`) and `admin.optimize`
 */

import {
  FORBIDDEN_ADMIN_OWN_KEYS,
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { normalizeVacuumDumpObjectArg } from "./csv-attach-helpers.js";

export const INTEGRITY_TABLE_KEYS = new Set([
  "tableName",
  "table",
  "table_name",
  "tbl",
  "target",
  "name",
]);

export const OPTIMIZE_TABLE_KEYS = new Set([
  "table",
  "tableName",
  "table_name",
  "tbl",
  "target",
  "index",
  "indexName",
  "index_name",
  "name",
]);

export const SCHEMA_KEYS = new Set(["schema", "database", "db", "alias"]);

export const INTEGRITY_MAX_KEYS = new Set([
  "maxErrors",
  "limit",
  "max",
  "max_errors",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
]);

export const isSetObj = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]");

export const isMapObj = (
  val: unknown,
): val is object & Iterable<[unknown, unknown]> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]");

export const isSparseArray = (arr: readonly unknown[]): boolean => {
  for (let i = 0; i < arr.length; i++) {
    if (!(i in arr)) {
      return true;
    }
  }
  return false;
};

export const isPlainArgRecord = (val: unknown): val is Record<string, unknown> =>
  isPlainZeroArgObject(val) &&
  isRecord(val) &&
  !hasForbiddenAdminOwnKeys(val) &&
  !hasDirtyAdminValue(val, new WeakSet(), true, true);

export const defineProp = (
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

export const isBlankLiteral = (val: unknown): boolean =>
  typeof val === "string" && val.trim() === "";

const stripBalancedOuterQuotes = (trimmed: string): string => {
  const q = trimmed.slice(0, 1);
  const hasBalancedQuotes =
    trimmed.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    trimmed.endsWith(q) &&
    !trimmed.slice(1, -1).includes(q);
  return hasBalancedQuotes ? trimmed.slice(1, -1).trim() : trimmed;
};

const cleanSchemaToken = (val: string): string =>
  val
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim();

export const valuesTrimEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) {
    return true;
  }
  return (
    typeof a === "string" && typeof b === "string" && a.trim() === b.trim()
  );
};

export const identifiersEqual = (a: unknown, b: unknown): boolean => {
  if (valuesTrimEqual(a, b)) {
    return true;
  }
  if (typeof a !== "string" || typeof b !== "string") {
    return false;
  }
  return (
    unquoteIdentifier(a.trim()).trim() === unquoteIdentifier(b.trim()).trim()
  );
};

export const isDirtyMap = (
  mapVal: object & Iterable<[unknown, unknown]>,
): boolean => {
  if (
    hasExtraContainerProperties(mapVal, false) ||
    hasForbiddenAdminOwnKeys(mapVal)
  ) {
    return true;
  }
  for (const [k, v] of mapVal) {
    if (
      typeof k !== "string" ||
      FORBIDDEN_ADMIN_OWN_KEYS.has(k) ||
      hasDirtyAdminValue(v, new WeakSet(), true, true)
    ) {
      return true;
    }
  }
  return false;
};

export const mapToSafePlainObject = (
  mapVal: object & Iterable<[unknown, unknown]>,
): Record<string, unknown> => {
  const obj: Record<string, unknown> = {};
  for (const [k, v] of mapVal) {
    defineProp(obj, String(k), v);
  }
  return obj;
};

export const isDirtyContainerOrSparse = (val: unknown): boolean => {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (Array.isArray(val)) {
    return (
      hasExtraContainerProperties(val, true) ||
      isSparseArray(val) ||
      hasForbiddenAdminOwnKeys(val)
    );
  }
  if (isSetObj(val)) {
    return hasExtraContainerProperties(val, false) || hasForbiddenAdminOwnKeys(val);
  }
  if (isMapObj(val)) {
    return isDirtyMap(val);
  }
  return false;
};

export const unwrapCleanArg = (arg: unknown): unknown => {
  if (typeof arg !== "object" || arg === null) {
    return arg;
  }
  if (isSetObj(arg)) {
    const items = Array.from(arg);
    return items.length === 1 ? items[0] : arg;
  }
  if (Array.isArray(arg)) {
    return arg.length === 1 ? (arg as unknown[])[0] : arg;
  }
  if (isMapObj(arg)) {
    return mapToSafePlainObject(arg);
  }
  return arg;
};

const unwrapScalar1 = (rawVal: unknown): unknown => {
  if (Array.isArray(rawVal)) {
    if (hasExtraContainerProperties(rawVal, true) || isSparseArray(rawVal)) {
      return rawVal;
    }
    return rawVal.length === 1 ? (rawVal as unknown[])[0] : rawVal;
  }
  if (isSetObj(rawVal)) {
    if (hasExtraContainerProperties(rawVal, false)) {
      return rawVal;
    }
    const items = Array.from(rawVal);
    return items.length === 1 ? items[0] : rawVal;
  }
  return rawVal;
};

export const coerceMaxErrorsCmp = (rawVal: unknown): unknown => {
  const val = unwrapScalar1(rawVal);
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const rawTrimmed = val.trim();
    if (rawTrimmed === "") {
      return rawVal;
    }
    const trimmed = stripBalancedOuterQuotes(rawTrimmed);
    if (trimmed === "" || /^0[xbo]/i.test(trimmed)) {
      return rawVal;
    }
    const num = Number(trimmed);
    if (Number.isNaN(num)) {
      return rawVal;
    }
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

export const coerceOptimizeBoolCmp = (rawVal: unknown): unknown => {
  const val = unwrapScalar1(rawVal);
  if (typeof val === "boolean") {
    return val;
  }
  if (typeof val === "string") {
    const lower = stripBalancedOuterQuotes(val.trim()).toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") {
      return true;
    }
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off") {
      return false;
    }
    return rawVal;
  }
  if (typeof val === "number") {
    return val === 1 ? true : val === 0 ? false : val;
  }
  if (typeof val === "bigint") {
    return val === 1n ? true : val === 0n ? false : val;
  }
  return val;
};

export const isIntPositional = (val: unknown): boolean => {
  if (typeof val === "number" || typeof val === "bigint") {
    return true;
  }
  if (typeof val !== "string") {
    return false;
  }
  const unquoted = stripBalancedOuterQuotes(val.trim());
  return unquoted !== "" && /^-?\d+$/.test(unquoted);
};

export const isOptimizeBoolPositional = (val: unknown): boolean =>
  typeof val === "boolean" ||
  val === 1 ||
  val === 0 ||
  val === 1n ||
  val === 0n ||
  (typeof val === "string" &&
    ["true", "false", "1", "0"].includes(
      stripBalancedOuterQuotes(val.trim()).toLowerCase(),
    ));

export const mergeOptionRecords = (
  records: readonly Record<string, unknown>[],
): Record<string, unknown> => {
  const merged: Record<string, unknown> = {};
  for (const rec of records) {
    const normalized = normalizeVacuumDumpObjectArg(rec);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) {
        continue;
      }
      if (!Object.hasOwn(merged, k) || merged[k] === undefined || merged[k] === null) {
        defineProp(merged, k, v);
        continue;
      }
      if (v !== null && !isBlankLiteral(v) && !Object.is(merged[k], v)) {
        if (isBlankLiteral(merged[k])) {
          defineProp(merged, k, v);
        } else {
          throw new ValidationError(
            `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
          );
        }
      }
    }
  }
  return merged;
};

export const assertStringGroupMatch = (
  canonKey: string,
  posVal: unknown,
  opts: Record<string, unknown>,
  groupKeys: ReadonlySet<string>,
  compare: (a: unknown, b: unknown) => boolean,
): void => {
  if (posVal === undefined || posVal === null || isBlankLiteral(posVal)) {
    return;
  }
  for (const [optKey, optVal] of Object.entries(opts)) {
    if (
      !groupKeys.has(optKey) ||
      optVal === undefined ||
      optVal === null ||
      isBlankLiteral(optVal)
    ) {
      continue;
    }
    if (!compare(posVal, optVal)) {
      throw new ValidationError(
        `Conflicting positional and options '${canonKey}' values: specify only one ${canonKey} or ensure they match`,
      );
    }
  }
};

export const assertMaxErrorsMatch = (
  posVal: unknown,
  opts: Record<string, unknown>,
): void => {
  if (posVal === undefined || posVal === null) {
    return;
  }
  const posCoerced = coerceMaxErrorsCmp(posVal);
  for (const [optKey, optVal] of Object.entries(opts)) {
    if (!INTEGRITY_MAX_KEYS.has(optKey) || optVal === undefined || optVal === null) {
      continue;
    }
    const optCoerced = coerceMaxErrorsCmp(optVal);
    if (
      typeof posCoerced !== "number" ||
      typeof optCoerced !== "number" ||
      !Object.is(posCoerced, optCoerced)
    ) {
      throw new ValidationError(
        "Conflicting positional and options 'maxErrors' values: specify only one maxErrors or ensure they match",
      );
    }
  }
};

export const assertBoolMatch = (
  canonKey: "reindex" | "analyze",
  posVal: unknown,
  opts: Record<string, unknown>,
): void => {
  if (posVal === undefined || posVal === null) {
    return;
  }
  const optVal = opts[canonKey];
  if (optVal === undefined || optVal === null) {
    return;
  }
  const posBool = coerceOptimizeBoolCmp(posVal);
  const optBool = coerceOptimizeBoolCmp(optVal);
  if (
    typeof posBool !== "boolean" ||
    typeof optBool !== "boolean" ||
    posBool !== optBool
  ) {
    throw new ValidationError(
      `Conflicting positional and options '${canonKey}' values: specify only one ${canonKey} or ensure they match`,
    );
  }
};

export const resolveTargetSchemaPositionals = (
  otherPositionals: readonly unknown[],
): { posTarget: unknown; posSchema: unknown } => {
  if (otherPositionals.length === 1) {
    const p0 = otherPositionals[0];
    if (
      typeof p0 === "string" &&
      ["main", "temp"].includes(cleanSchemaToken(p0).toLowerCase())
    ) {
      return { posTarget: undefined, posSchema: p0 };
    }
    return { posTarget: p0, posSchema: undefined };
  }
  if (otherPositionals.length === 2) {
    const [p0, p1] = otherPositionals;
    if (typeof p0 === "string" && typeof p1 === "string") {
      const clean0 = cleanSchemaToken(p0);
      const clean1 = cleanSchemaToken(p1);
      const is0Schema = ["main", "temp"].includes(clean0.toLowerCase());
      const is1Schema = ["main", "temp"].includes(clean1.toLowerCase());
      if (
        (is0Schema && !is1Schema) ||
        (!is1Schema && !clean0.includes(".") && clean1.includes("."))
      ) {
        return { posTarget: p1, posSchema: p0 };
      }
    }
    return { posTarget: p0, posSchema: p1 };
  }
  return { posTarget: undefined, posSchema: undefined };
};

export const assignIfUnset = (
  target: Record<string, unknown>,
  key: string,
  val: unknown,
  allowBlankOverwrite: boolean,
): void => {
  if (val === undefined) {
    return;
  }
  const current = Object.hasOwn(target, key) ? target[key] : undefined;
  if (
    !Object.hasOwn(target, key) ||
    current === undefined ||
    current === null ||
    (allowBlankOverwrite && isBlankLiteral(current))
  ) {
    defineProp(target, key, val);
  }
};
