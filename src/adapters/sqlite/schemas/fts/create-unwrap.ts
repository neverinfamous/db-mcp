/**
 * Code Mode Container Unwrapping Helpers for `sqlite_fts_create`
 */

import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  isMapInstance,
  isSetInstance,
  mapToCleanRecord,
} from "../text/regex-codemode-helpers.js";
import { copySafeOwnRegexProps } from "../text/regex-direct-preprocess.js";
import { isTrailingOptionsObject } from "../text/replace-trim-codemode-helpers.js";
import { FTS_CREATE_OPTIONAL_NULLABLE_KEYS } from "./create-direct-preprocess.js";
import { isBigIntTypedArray, isNumericTypedArray } from "./helpers-and-outputs.js";

const FTS_CREATE_OPTION_KEYS = new Set<string>(
  FTS_CREATE_OPTIONAL_NULLABLE_KEYS,
);

const FTS_KNOWN_TOKENIZERS = new Set([
  "unicode61",
  "ascii",
  "porter",
  "trigram",
]);

export function isAllowedPrefixTypedArray(val: unknown): boolean {
  return isNumericTypedArray(val) || isBigIntTypedArray(val);
}

function mapPositionalFtsCreateTuple(args: unknown[]): Record<string, unknown> {
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 && isTrailingOptionsObject(last, FTS_CREATE_OPTION_KEYS);
  const posArgs = hasTrailingOpts ? args.slice(0, -1) : args;
  const out: Record<string, unknown> = hasTrailingOpts
    ? copySafeOwnRegexProps(last)
    : {};

  if (posArgs[0] !== undefined && out["tableName"] === undefined) {
    out["tableName"] = posArgs[0];
  }

  let idx = 1;
  if (idx < posArgs.length) {
    const arg1 = posArgs[idx];
    const arg2 = posArgs[idx + 1];
    const arg2IsColContainer = Array.isArray(arg2) || isSetInstance(arg2);
    const arg2IsNonOptionString =
      typeof arg2 === "string" &&
      !FTS_KNOWN_TOKENIZERS.has(arg2.toLowerCase()) &&
      !["full", "column", "none"].includes(arg2.toLowerCase());

    if (
      typeof arg1 === "string" &&
      out["sourceTable"] === undefined &&
      out["contentTable"] === undefined &&
      (out["columns"] !== undefined ||
        arg2IsColContainer ||
        (idx + 1 < posArgs.length && arg2IsNonOptionString))
    ) {
      out["sourceTable"] = arg1;
      idx++;
    }
  }

  if (idx < posArgs.length && out["columns"] === undefined) {
    out["columns"] = posArgs[idx];
    idx++;
  }

  for (let i = idx; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined || arg === null) continue;
    if (typeof arg === "boolean" && out["createTriggers"] === undefined) {
      out["createTriggers"] = arg;
    } else if (typeof arg === "string") {
      const lower = arg.trim().toLowerCase();
      if (FTS_KNOWN_TOKENIZERS.has(lower) && out["tokenizer"] === undefined) {
        out["tokenizer"] = arg;
      } else if (
        ["full", "column", "none"].includes(lower) &&
        out["detail"] === undefined
      ) {
        out["detail"] = arg;
      } else if (out["prefix"] === undefined) {
        out["prefix"] = arg;
      }
    } else if (
      (typeof arg === "number" ||
        typeof arg === "bigint" ||
        Array.isArray(arg) ||
        isSetInstance(arg) ||
        isAllowedPrefixTypedArray(arg)) &&
      out["prefix"] === undefined
    ) {
      out["prefix"] = arg;
    }
  }

  return out;
}

/** Unwrap Code Mode tuple/Set/Map/object wrappers for `sqlite_fts_create`. */
export function unwrapFtsCreateCodeModeContainer(rawVal: unknown): unknown {
  if (isMapInstance(rawVal)) {
    return mapToCleanRecord(rawVal);
  }
  let tupleArr: unknown[] | undefined;
  let extraProps: Record<string, unknown> | undefined;

  if (Array.isArray(rawVal)) {
    tupleArr = rawVal;
  } else if (isSetInstance(rawVal)) {
    tupleArr = Array.from(rawVal);
  } else if (isPlainZeroArgObject(rawVal) && isRecord(rawVal)) {
    const tblKey = [
      "tableName",
      "ftsTable",
      "table",
      "table_name",
      "fts_table",
      "tbl",
    ].find((k) => k in rawVal);
    if (tblKey !== undefined) {
      const tblVal = rawVal[tblKey];
      const rest = Object.fromEntries(
        Object.entries(rawVal).filter(([k]) => k !== tblKey),
      );
      const hasRest = Object.keys(rest).length > 0;
      const arr = Array.isArray(tblVal)
        ? tblVal
        : isSetInstance(tblVal)
          ? Array.from(tblVal)
          : undefined;
      if (arr !== undefined && (arr.length > 1 || !hasRest)) {
        tupleArr = arr;
        if (hasRest) extraProps = rest;
      } else if (isMapInstance(tblVal)) {
        const mapObj = mapToCleanRecord(tblVal);
        return hasRest ? { ...mapObj, ...rest } : mapObj;
      }
    }
  }

  if (tupleArr === undefined) return rawVal;
  const mergeExtra = (res: unknown): unknown =>
    extraProps !== undefined && isRecord(res) ? { ...res, ...extraProps } : res;
  if (tupleArr.length === 0) return mergeExtra({});
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapInstance(single)) return mergeExtra(mapToCleanRecord(single));
    if (Array.isArray(single) || isSetInstance(single)) {
      return mergeExtra(unwrapFtsCreateCodeModeContainer(single));
    }
    if (isRecord(single)) return mergeExtra(copySafeOwnRegexProps(single));
    return mergeExtra({ tableName: single });
  }
  const combinedArgs =
    extraProps !== undefined && !isRecord(tupleArr[tupleArr.length - 1])
      ? [...tupleArr, extraProps]
      : tupleArr;
  return mergeExtra(mapPositionalFtsCreateTuple(combinedArgs));
}
