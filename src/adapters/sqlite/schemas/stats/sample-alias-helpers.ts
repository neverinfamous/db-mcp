import {
  isBlankIdentString,
  isUnsetIdent,
} from "./percentile-corr-coercion.js";
import { coerceSelectColumns } from "./topn-distinct-coercion.js";

export const SAMPLING_METHOD_MAP: ReadonlyMap<string, string> = new Map([
  ["random", "random"],
  ["random_sampling", "random"],
  ["systematic", "systematic"],
  ["systematic_sampling", "systematic"],
  ["stratified", "stratified"],
  ["stratified_sampling", "stratified"],
  ["bernoulli", "bernoulli"],
  ["bernoulli_sampling", "bernoulli"],
  ["reservoir", "reservoir"],
  ["reservoir_sampling", "reservoir"],
]);

const SAMPLE_AMBIGUOUS_COL_KEYS = [
  "column",
  "col",
  "columnName",
  "field",
  "targetColumn",
] as const;

const NUMERIC_SAMPLE_STRING_RE = /^\s*\d+(?:\.\d+)?\s*$/;

function routeSampleAmbiguousColumns(
  obj: Record<string, unknown>,
  coerceColFn: (rawVal: unknown) => unknown,
  coerceMethodFn: (rawVal: unknown) => unknown,
  invalidSentinel: symbol,
): boolean {
  for (const colKey of SAMPLE_AMBIGUOUS_COL_KEYS) {
    if (!(colKey in obj)) continue;
    const rawColVal = coerceColFn(obj[colKey]);
    if (rawColVal === invalidSentinel) {
      return false;
    }
    if (rawColVal === undefined) {
      Reflect.deleteProperty(obj, colKey);
      continue;
    }
    const coercedMethod = coerceMethodFn(obj["method"]);
    if (
      typeof rawColVal === "string" &&
      isUnsetIdent(obj["strataColumn"]) &&
      (coercedMethod === "stratified" ||
        (!rawColVal.includes(",") && !rawColVal.includes("*")))
    ) {
      obj["strataColumn"] = rawColVal;
      Reflect.deleteProperty(obj, colKey);
    } else if (
      Array.isArray(rawColVal) &&
      rawColVal.length === 1 &&
      typeof rawColVal[0] === "string" &&
      isUnsetIdent(obj["strataColumn"]) &&
      coercedMethod === "stratified"
    ) {
      obj["strataColumn"] = rawColVal[0];
      Reflect.deleteProperty(obj, colKey);
    } else if (
      obj["selectColumns"] === undefined ||
      obj["selectColumns"] === null
    ) {
      obj["selectColumns"] = rawColVal;
      Reflect.deleteProperty(obj, colKey);
    } else if (
      (typeof rawColVal === "string" && isBlankIdentString(rawColVal)) ||
      Object.is(rawColVal, obj["strataColumn"]) ||
      Object.is(rawColVal, obj["selectColumns"])
    ) {
      Reflect.deleteProperty(obj, colKey);
    }
  }
  return true;
}

function swapSampleTableSizeOrMethod(
  obj: Record<string, unknown>,
  coerceMethodFn: (rawVal: unknown) => unknown,
): void {
  if (
    (typeof obj["table"] === "number" ||
      typeof obj["table"] === "bigint" ||
      (typeof obj["table"] === "string" &&
        NUMERIC_SAMPLE_STRING_RE.test(obj["table"]))) &&
    typeof obj["sampleSize"] === "string" &&
    !NUMERIC_SAMPLE_STRING_RE.test(obj["sampleSize"])
  ) {
    const tmp = obj["table"];
    obj["table"] = obj["sampleSize"];
    obj["sampleSize"] = tmp;
  }

  const coercedTblMethod = coerceMethodFn(obj["table"]);
  const coercedExplicitMethod = coerceMethodFn(obj["method"]);
  if (
    typeof obj["table"] === "string" &&
    typeof coercedTblMethod === "string" &&
    SAMPLING_METHOD_MAP.has(coercedTblMethod) &&
    typeof obj["method"] === "string" &&
    !(
      typeof coercedExplicitMethod === "string" &&
      SAMPLING_METHOD_MAP.has(coercedExplicitMethod)
    )
  ) {
    const tmp = obj["table"];
    obj["table"] = obj["method"];
    obj["method"] = tmp;
  }
}

export function applySampleAmbiguousColumnsAndSwaps(
  obj: Record<string, unknown>,
  coerceColFn: (rawVal: unknown) => unknown,
  coerceMethodFn: (rawVal: unknown) => unknown,
  invalidSentinel: symbol,
): boolean {
  if (
    !routeSampleAmbiguousColumns(
      obj,
      coerceColFn,
      coerceMethodFn,
      invalidSentinel,
    )
  ) {
    return false;
  }
  swapSampleTableSizeOrMethod(obj, coerceMethodFn);

  if ("selectColumns" in obj) {
    obj["selectColumns"] = coerceSelectColumns(obj["selectColumns"]);
    if (obj["selectColumns"] === undefined) {
      Reflect.deleteProperty(obj, "selectColumns");
    }
  }
  if (
    typeof obj["strataColumn"] === "string" &&
    obj["strataColumn"].trim() === ""
  ) {
    Reflect.deleteProperty(obj, "strataColumn");
  }
  for (const nullableKey of [
    "sampleSize",
    "method",
    "fraction",
    "percentage",
    "strataColumn",
    "seed",
    "selectColumns",
    "whereClause",
    "conditions",
  ] as const) {
    if (obj[nullableKey] === null) {
      Reflect.deleteProperty(obj, nullableKey);
    }
  }
  return true;
}
