/**
 * Code Mode Container, Positional Tuple, & Dotted Shorthand Helpers for Split & Concat Tools
 *
 * Cycle-free helpers (no imports from `tools/` or `codemode/`) supporting
 * tuple/Set/Map unwrapping, positional parameter mapping, condition expansion,
 * and dotted `table.column` shorthands for Code Mode validation.
 */

import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { copySafeOwnRegexProps } from "./regex-direct-preprocess.js";
import {
  isMapInstance,
  isSetInstance,
  mapToCleanRecord,
  splitUnquotedBySep,
} from "./regex-codemode-helpers.js";

const isWhereStringLocal = (v: unknown): v is string => {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    return true;
  }
  return (
    !/[;]|--|\/\*/.test(v) &&
    /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v)
  );
};

const isBoolLikeArg = (v: unknown): boolean =>
  typeof v === "boolean" ||
  (typeof v === "string" &&
    ["true", "false", "yes", "no", "on", "off"].includes(
      v
        .trim()
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim()
        .toLowerCase(),
    ));

const isNumericLikeArg = (v: unknown): boolean => {
  if (typeof v === "number" || typeof v === "bigint") return true;
  if (typeof v === "string") {
    const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
    return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
  }
  return false;
};

const isColIdLike = (v: unknown): v is string =>
  typeof v === "string" &&
  /^(?:[a-zA-Z_][a-zA-Z0-9_.]*[a-zA-Z0-9]|[a-zA-Z_]|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])$/.test(
    v.trim(),
  );

function mapPositionalSplitTuple(args: unknown[]): Record<string, unknown> {
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 && isPlainZeroArgObject(last) && isRecord(last);
  const posArgs = hasTrailingOpts ? args.slice(0, -1) : args;
  const out: Record<string, unknown> = hasTrailingOpts
    ? copySafeOwnRegexProps(last)
    : {};

  if (posArgs[0] !== undefined && out["table"] === undefined) {
    out["table"] = posArgs[0];
  }
  if (posArgs[1] !== undefined && out["column"] === undefined) {
    out["column"] = posArgs[1];
  }
  if (posArgs[2] !== undefined && out["delimiter"] === undefined) {
    out["delimiter"] = posArgs[2];
  }
  const restKeys = ["conditions", "limit", "offset", "maxSplits", "trim"];
  for (let i = 3; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined || arg === null) continue;
    if (isBoolLikeArg(arg) && out["trim"] === undefined) {
      out["trim"] = arg;
    } else if (isNumericLikeArg(arg)) {
      const targetKey =
        out["limit"] === undefined
          ? "limit"
          : out["offset"] === undefined
            ? "offset"
            : "maxSplits";
      if (out[targetKey] === undefined) out[targetKey] = arg;
    } else if (
      (Array.isArray(arg) ||
        isRecord(arg) ||
        isSetInstance(arg) ||
        isMapInstance(arg) ||
        isWhereStringLocal(arg)) &&
      out["conditions"] === undefined
    ) {
      out["conditions"] = arg;
    } else {
      const fb = restKeys.find((k) => out[k] === undefined);
      if (fb !== undefined) out[fb] = arg;
    }
  }
  return out;
}

function mapPositionalConcatTuple(args: unknown[]): Record<string, unknown> {
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 && isPlainZeroArgObject(last) && isRecord(last);
  const posArgs = hasTrailingOpts ? args.slice(0, -1) : args;
  const out: Record<string, unknown> = hasTrailingOpts
    ? copySafeOwnRegexProps(last)
    : {};

  let workingArgs = posArgs;
  if (
    workingArgs.length >= 3 &&
    isColIdLike(workingArgs[1]) &&
    isColIdLike(workingArgs[2])
  ) {
    const colList: string[] = [];
    let idx = 1;
    while (idx < workingArgs.length && isColIdLike(workingArgs[idx])) {
      colList.push(String(workingArgs[idx]));
      idx++;
    }
    workingArgs = [workingArgs[0], colList, ...workingArgs.slice(idx)];
  }

  if (workingArgs[0] !== undefined && out["table"] === undefined) {
    out["table"] = workingArgs[0];
  }
  if (workingArgs[1] !== undefined && out["columns"] === undefined) {
    out["columns"] = workingArgs[1];
  }
  if (workingArgs[2] !== undefined && out["separator"] === undefined) {
    out["separator"] = workingArgs[2];
  }
  const restKeys = ["conditions", "limit", "offset"];
  for (let i = 3; i < workingArgs.length; i++) {
    const arg = workingArgs[i];
    if (arg === undefined || arg === null) continue;
    if (isNumericLikeArg(arg)) {
      const targetKey = out["limit"] === undefined ? "limit" : "offset";
      if (out[targetKey] === undefined) out[targetKey] = arg;
    } else if (
      (Array.isArray(arg) ||
        isRecord(arg) ||
        isSetInstance(arg) ||
        isMapInstance(arg) ||
        isWhereStringLocal(arg)) &&
      out["conditions"] === undefined
    ) {
      out["conditions"] = arg;
    } else {
      const fb = restKeys.find((k) => out[k] === undefined);
      if (fb !== undefined) out[fb] = arg;
    }
  }
  return out;
}

export function isDottedColumnsCollection(v: unknown): boolean {
  const arr = Array.isArray(v)
    ? v
    : isSetInstance(v)
      ? Array.from(v)
      : undefined;
  return (
    arr !== undefined &&
    arr.length >= 1 &&
    arr.every((x) => typeof x === "string") &&
    typeof arr[0] === "string" &&
    arr[0].includes(".")
  );
}

/** Unwrap top-level or `table:`-wrapped `Array`/`Set`/`Map` tuples for Code Mode split/concat. */
export function unwrapSplitConcatContainer(
  params: unknown,
  mode: "split" | "concat",
): unknown {
  if (isMapInstance(params)) {
    return mapToCleanRecord(params);
  }
  if (mode === "concat" && isDottedColumnsCollection(params)) {
    return { columns: Array.from(params as Iterable<unknown>) };
  }
  if (mode === "concat" && isRecord(params)) {
    const hasCols = [
      "columns",
      "columnNames",
      "column_names",
      "cols",
      "fields",
      "column",
      "columnName",
      "column_name",
      "col",
      "field",
    ].some((k) => params[k] !== undefined && params[k] !== null);
    if (!hasCols) {
      const rawTbl =
        params["table"] ??
        params["tableName"] ??
        params["table_name"] ??
        params["name"];
      const isCommaOrJsonListStr =
        typeof rawTbl === "string" &&
        (rawTbl.includes(",") ||
          (rawTbl.trim().startsWith("[") && rawTbl.trim().endsWith("]")));
      if (isDottedColumnsCollection(rawTbl) || isCommaOrJsonListStr) {
        const clone = copySafeOwnRegexProps(params);
        clone["columns"] = rawTbl;
        Reflect.deleteProperty(clone, "table");
        Reflect.deleteProperty(clone, "tableName");
        Reflect.deleteProperty(clone, "table_name");
        Reflect.deleteProperty(clone, "name");
        return clone;
      }
    }
  }

  let tupleArr: unknown[] | undefined;
  let extraProps: Record<string, unknown> | undefined;
  if (Array.isArray(params)) {
    tupleArr = params;
  } else if (isSetInstance(params)) {
    tupleArr = Array.from(params);
  } else if (isRecord(params)) {
    const tblKey = ["table", "tableName", "table_name", "tbl"].find(
      (k) => k in params,
    );
    if (tblKey !== undefined) {
      const tblVal = params[tblKey];
      const rest = Object.fromEntries(
        Object.entries(params).filter(([k]) => k !== tblKey),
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
  if (tupleArr === undefined) return params;
  const mergeExtra = (res: unknown): unknown =>
    extraProps !== undefined && isRecord(res) ? { ...res, ...extraProps } : res;
  if (tupleArr.length === 0) return mergeExtra({});
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapInstance(single)) return mergeExtra(mapToCleanRecord(single));
    if (Array.isArray(single) || isSetInstance(single)) {
      return mergeExtra(unwrapSplitConcatContainer(single, mode));
    }
    if (isRecord(single)) return mergeExtra(copySafeOwnRegexProps(single));
    return mergeExtra({ table: single });
  }
  const combinedArgs =
    extraProps !== undefined && !isRecord(tupleArr[tupleArr.length - 1])
      ? [...tupleArr, extraProps]
      : tupleArr;
  return mergeExtra(
    mode === "split"
      ? mapPositionalSplitTuple(combinedArgs)
      : mapPositionalConcatTuple(combinedArgs),
  );
}

/** Expand condition object maps `{ id: 1 }` and single-entry arrays into canonical items. */
export function expandCodeModeConditionRecord(
  record: Record<string, unknown>,
): Record<string, unknown>[] {
  return Object.entries(record).map(([column, value]) => {
    const normalizedVal = isSetInstance(value) ? Array.from(value) : value;
    return {
      column,
      operator:
        normalizedVal === null
          ? "IS"
          : Array.isArray(normalizedVal)
            ? "IN"
            : "=",
      value: normalizedVal,
    };
  });
}

export function extractCodeModeCandidateColRef(
  normalized: Record<string, unknown>,
): string | undefined {
  if (
    typeof normalized["column"] === "string" &&
    normalized["column"].trim() !== ""
  ) {
    return normalized["column"].trim();
  }
  const rawCols = normalized["columns"];
  if (rawCols === undefined) return undefined;
  if (Array.isArray(rawCols) && typeof rawCols[0] === "string") {
    return rawCols[0].trim();
  }
  if (isSetInstance(rawCols)) {
    const arr = Array.from(rawCols);
    return typeof arr[0] === "string" ? arr[0].trim() : undefined;
  }
  if (typeof rawCols === "string" && rawCols.trim() !== "") {
    const trimmedCols = rawCols.trim();
    if (trimmedCols.startsWith("[") && trimmedCols.endsWith("]")) {
      try {
        const parsedCols = JSON.parse(trimmedCols) as unknown;
        if (Array.isArray(parsedCols) && typeof parsedCols[0] === "string") {
          return parsedCols[0].trim();
        }
      } catch {
        /* ignore */
      }
    }
    const commaParts = splitUnquotedBySep(trimmedCols, ",");
    if (commaParts[0]) return commaParts[0];
  }
  return undefined;
}

/** Normalize Code Mode `conditions` / `whereClause` polymorphism. */
export function normalizeCodeModeSplitConcatWhere(
  normalized: Record<string, unknown>,
): void {
  if (typeof normalized["conditions"] === "string") {
    const trimmed = normalized["conditions"].trim();
    if (trimmed !== "") {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed) || isRecord(parsed)) {
          normalized["conditions"] = parsed;
        } else {
          normalized["whereClause"] = normalized["conditions"];
          Reflect.deleteProperty(normalized, "conditions");
        }
      } catch {
        normalized["whereClause"] = normalized["conditions"];
        Reflect.deleteProperty(normalized, "conditions");
      }
    }
  } else if (normalized["whereClause"] !== undefined) {
    const wc = normalized["whereClause"];
    if (
      Array.isArray(wc) ||
      isRecord(wc) ||
      isSetInstance(wc) ||
      isMapInstance(wc)
    ) {
      normalized["conditions"] = wc;
      Reflect.deleteProperty(normalized, "whereClause");
    } else if (typeof wc === "string" && normalized["conditions"] === undefined) {
      const trimmedWhere = wc.trim();
      if (
        (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
        (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))
      ) {
        try {
          const parsed = JSON.parse(trimmedWhere) as unknown;
          if (Array.isArray(parsed) || isRecord(parsed)) {
            normalized["conditions"] = parsed;
            Reflect.deleteProperty(normalized, "whereClause");
          }
        } catch {
          /* leave as SQL whereClause */
        }
      }
    }
  }

  if (isSetInstance(normalized["conditions"])) {
    normalized["conditions"] = Array.from(normalized["conditions"]);
  }
  if (isMapInstance(normalized["conditions"])) {
    normalized["conditions"] = mapToCleanRecord(normalized["conditions"]);
  }

  if (isRecord(normalized["conditions"])) {
    const cond = normalized["conditions"];
    normalized["conditions"] =
      ("column" in cond || "field" in cond || "col" in cond) &&
      ("operator" in cond || "op" in cond || "value" in cond || "val" in cond)
        ? [cond]
        : expandCodeModeConditionRecord(cond);
  }

  if (Array.isArray(normalized["conditions"])) {
    normalized["conditions"] = normalized["conditions"].flatMap(
      (item: unknown) => {
        if (!isRecord(item)) return [item];
        const hasExplicitCondField =
          "column" in item ||
          "field" in item ||
          "col" in item ||
          "operator" in item ||
          "op" in item ||
          "value" in item ||
          "val" in item;
        if (!hasExplicitCondField && Object.keys(item).length > 0) {
          return expandCodeModeConditionRecord(item);
        }
        const copy: Record<string, unknown> = { ...item };
        if (copy["column"] === undefined)
          copy["column"] = copy["field"] ?? copy["col"];
        if (copy["operator"] === undefined && copy["op"] !== undefined)
          copy["operator"] = copy["op"];
        if (copy["value"] === undefined && copy["val"] !== undefined)
          copy["value"] = copy["val"];
        return [copy];
      },
    );
  }
}
