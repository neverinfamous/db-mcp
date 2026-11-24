/**
 * Code Mode Container, Positional Tuple, & Dotted Shorthand Helpers for Regex Tools
 *
 * Cycle-free helpers (no imports from `tools/` or `codemode/`) extracted from
 * `regex-preprocess.ts` to keep all schema modules <= 500 lines.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { copySafeOwnRegexProps } from "./regex-direct-preprocess.js";
import {
  hasDirtyCodeModeValue,
  isMapInstance,
  isRegExpValue,
  isSetInstance,
} from "./regex-dirty-guards.js";

export {
  hasDirtyCodeModeValue,
  isMapInstance,
  isRegExpValue,
  isSetInstance,
};

const HAS_COLUMN_OPT_KEYS = [
  "column", "columnName", "column_name", "col", "field",
  "columns", "columnNames", "cols", "fields",
] as const;

export function splitUnquotedBySep(input: string, sep: "." | ","): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (input[i + 1] === inQuote) {
          current += input[i + 1] ?? "";
          i++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
      current += ch;
    } else if (ch === sep) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
}

export function mapToCleanRecord(
  m: Map<unknown, unknown>,
): Record<string, unknown> {
  const rec: Record<string, unknown> = {};
  for (const [k, v] of m.entries()) {
    const key = typeof k === "string" ? k : String(k);
    if (key !== "__proto__") {
      Object.defineProperty(rec, key, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return rec;
}

const isWhereStringLocal = (v: string): boolean => {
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

function mapPositionalRegexTuple(
  args: unknown[],
  canonicalMethod: "regexExtract" | "regexMatch",
  coerceBool: (v: unknown) => unknown,
): Record<string, unknown> {
  const isExtract = canonicalMethod === "regexExtract";
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 && isPlainZeroArgObject(last) && isRecord(last);
  const posArgs = hasTrailingOpts ? args.slice(0, -1) : args;
  const out: Record<string, unknown> = hasTrailingOpts
    ? copySafeOwnRegexProps(last)
    : {};

  if (posArgs.length === 2 && HAS_COLUMN_OPT_KEYS.some((k) => k in out)) {
    if (out["schema"] === undefined) out["schema"] = posArgs[0];
    if (out["table"] === undefined) out["table"] = posArgs[1];
    return out;
  }
  if (posArgs[0] !== undefined && out["table"] === undefined) {
    out["table"] = posArgs[0];
  }
  if (posArgs[1] !== undefined && out["column"] === undefined) {
    out["column"] = posArgs[1];
  }
  if (posArgs[2] !== undefined && out["pattern"] === undefined) {
    out["pattern"] = posArgs[2];
  }
  const restKeys = isExtract
    ? ["groupIndex", "flags", "conditions", "limit", "offset", "includeRowData"]
    : ["flags", "invertMatch", "conditions", "limit", "offset", "includeRowData"];
  for (let i = 3; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined || arg === null) continue;
    if (typeof arg === "boolean" || typeof coerceBool(arg) === "boolean") {
      const targetKey =
        !isExtract && out["invertMatch"] === undefined
          ? "invertMatch"
          : "includeRowData";
      if (out[targetKey] === undefined) out[targetKey] = arg;
    } else if (typeof arg === "number" || typeof arg === "bigint") {
      const targetKey =
        isExtract &&
        out["groupIndex"] === undefined &&
        out["conditions"] === undefined
          ? "groupIndex"
          : out["limit"] === undefined
            ? "limit"
            : "offset";
      if (out[targetKey] === undefined) out[targetKey] = arg;
    } else if (
      Array.isArray(arg) ||
      isRecord(arg) ||
      isSetInstance(arg) ||
      isMapInstance(arg)
    ) {
      if (out["conditions"] === undefined) out["conditions"] = arg;
    } else if (typeof arg === "string") {
      const targetKey =
        isWhereStringLocal(arg) && out["conditions"] === undefined
          ? "conditions"
          : out["flags"] === undefined
            ? "flags"
            : "conditions";
      if (out[targetKey] === undefined) {
        out[targetKey] = arg;
      } else {
        const fb = restKeys.find((k) => out[k] === undefined);
        if (fb !== undefined) out[fb] = arg;
      }
    }
  }
  return out;
}

function extractRegexTableContainerTarget(
  params: Record<string, unknown>,
):
  | { kind: "map"; unwrapped: unknown }
  | { kind: "tuple"; tupleArr?: unknown[]; extraProps?: Record<string, unknown> } {
  const tblKey = ["table", "tableName", "table_name", "tbl"].find(
    (k) => k in params,
  );
  if (tblKey === undefined) return { kind: "tuple" };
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
    return {
      kind: "tuple",
      tupleArr: arr,
      ...(hasRest ? { extraProps: rest } : {}),
    };
  }
  if (isMapInstance(tblVal)) {
    const mapObj = mapToCleanRecord(tblVal);
    return {
      kind: "map",
      unwrapped: hasRest ? { ...mapObj, ...rest } : mapObj,
    };
  }
  return { kind: "tuple" };
}

export function unwrapCodeModeRegexContainer(
  params: unknown,
  canonicalMethod: "regexExtract" | "regexMatch",
  coerceBool: (v: unknown) => unknown,
): { unwrapped: unknown; isPositionalTuple: boolean } {
  if (isMapInstance(params)) {
    return { unwrapped: mapToCleanRecord(params), isPositionalTuple: false };
  }
  let tupleArr: unknown[] | undefined;
  let extraProps: Record<string, unknown> | undefined;
  if (Array.isArray(params)) {
    tupleArr = params;
  } else if (isSetInstance(params)) {
    tupleArr = Array.from(params);
  } else if (isRecord(params)) {
    const extracted = extractRegexTableContainerTarget(params);
    if (extracted.kind === "map") {
      return { unwrapped: extracted.unwrapped, isPositionalTuple: false };
    }
    tupleArr = extracted.tupleArr;
    extraProps = extracted.extraProps;
  }
  if (tupleArr === undefined) {
    return { unwrapped: params, isPositionalTuple: false };
  }
  const mergeExtra = (res: unknown): unknown =>
    extraProps !== undefined && isRecord(res) ? { ...res, ...extraProps } : res;
  if (tupleArr.length === 0) {
    return { unwrapped: mergeExtra({}), isPositionalTuple: true };
  }
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapInstance(single)) {
      return {
        unwrapped: mergeExtra(mapToCleanRecord(single)),
        isPositionalTuple: true,
      };
    }
    if (Array.isArray(single) || isSetInstance(single)) {
      const inner = unwrapCodeModeRegexContainer(
        single,
        canonicalMethod,
        coerceBool,
      );
      return { unwrapped: mergeExtra(inner.unwrapped), isPositionalTuple: true };
    }
    if (isRecord(single)) {
      return {
        unwrapped: mergeExtra(copySafeOwnRegexProps(single)),
        isPositionalTuple: true,
      };
    }
    return { unwrapped: mergeExtra({ table: single }), isPositionalTuple: true };
  }
  return {
    unwrapped: mapPositionalRegexTuple(
      extraProps !== undefined ? [...tupleArr, extraProps] : tupleArr,
      canonicalMethod,
      coerceBool,
    ),
    isPositionalTuple: true,
  };
}

function splitUnquotedTableDots(rawTblTrimmed: string): string[] {
  let dotParts = splitUnquotedBySep(rawTblTrimmed, ".").filter((p) => p !== "");
  if (
    dotParts.length === 1 &&
    unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
  ) {
    dotParts = splitUnquotedBySep(
      unquoteIdentifier(rawTblTrimmed),
      ".",
    ).filter((p) => p !== "");
  }
  return dotParts;
}

function shiftRegexPatternFromTableDot(out: Record<string, unknown>): void {
  const isPatternEmptyOrTyped =
    out["pattern"] === undefined ||
    out["pattern"] === null ||
    typeof out["pattern"] === "number" ||
    typeof out["pattern"] === "bigint" ||
    typeof out["pattern"] === "boolean";
  if (
    !isPatternEmptyOrTyped ||
    typeof out["table"] !== "string" ||
    out["column"] === undefined ||
    out["column"] === null
  ) {
    return;
  }
  const dotParts = splitUnquotedTableDots(out["table"].trim());
  const explicitSchema =
    typeof out["schema"] === "string"
      ? unquoteIdentifier(out["schema"].trim()).toLowerCase()
      : "";
  const firstPartLower = dotParts[0]
    ? unquoteIdentifier(dotParts[0]).toLowerCase()
    : "";
  const isSchemaQualified =
    dotParts.length === 2 &&
    (["main", "temp"].includes(firstPartLower) ||
      (explicitSchema !== "" && firstPartLower === explicitSchema));
  if (
    isSchemaQualified ||
    (dotParts.length !== 2 && dotParts.length !== 3) ||
    !dotParts[0] ||
    !dotParts[1]
  ) {
    return;
  }
  if (
    (typeof out["pattern"] === "number" ||
      typeof out["pattern"] === "bigint") &&
    (out["groupIndex"] === undefined || out["groupIndex"] === null)
  ) {
    out["groupIndex"] = out["pattern"];
  } else if (
    typeof out["pattern"] === "boolean" &&
    (out["invertMatch"] === undefined || out["invertMatch"] === null)
  ) {
    out["invertMatch"] = out["pattern"];
  }
  const shiftedPattern = out["column"];
  out["table"] =
    dotParts.length === 2 ? dotParts[0] : `${dotParts[0]}.${dotParts[1]}`;
  out["column"] = dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
  if (
    shiftedPattern !== null &&
    typeof shiftedPattern === "object" &&
    isRegExpValue(shiftedPattern)
  ) {
    out["pattern"] = shiftedPattern.source;
    const rxFlags = shiftedPattern.flags;
    if (
      rxFlags !== "" &&
      (out["flags"] === undefined ||
        out["flags"] === null ||
        (typeof out["flags"] === "string" && out["flags"].trim() === ""))
    ) {
      out["flags"] = rxFlags;
    }
  } else {
    out["pattern"] = shiftedPattern;
  }
}

export function applyCodeModeDottedShorthands(
  out: Record<string, unknown>,
  isPositionalTuple: boolean,
): void {
  if (isPositionalTuple) {
    shiftRegexPatternFromTableDot(out);
  }
  if (out["table"] === undefined || out["table"] === null) {
    let candidateCol: string | undefined;
    if (typeof out["column"] === "string" && out["column"].trim() !== "") {
      candidateCol = out["column"].trim();
    } else if (
      typeof out["columns"] === "string" &&
      out["columns"].trim() !== ""
    ) {
      candidateCol = splitUnquotedBySep(out["columns"].trim(), ",")[0];
    }
    if (candidateCol?.includes(".")) {
      let dotParts = splitUnquotedBySep(candidateCol, ".");
      const wasOuter =
        dotParts.length === 1 &&
        unquoteIdentifier(candidateCol) !== candidateCol;
      if (wasOuter) {
        dotParts = splitUnquotedBySep(unquoteIdentifier(candidateCol), ".");
      }
      if (dotParts.length === 2 && dotParts[0] && dotParts[1]) {
        out["table"] = dotParts[0];
        if (wasOuter && typeof out["column"] === "string") {
          out["column"] = dotParts[1];
        }
      } else if (dotParts.length >= 3 && dotParts.every((p) => p !== "")) {
        out["table"] = dotParts.slice(0, -1).join(".");
        if (
          (wasOuter || dotParts.length >= 4) &&
          typeof out["column"] === "string"
        ) {
          out["column"] = dotParts[dotParts.length - 1];
        }
      }
    }
  }
  if (
    (out["column"] === undefined || out["column"] === null) &&
    typeof out["table"] === "string" &&
    out["table"].includes(".")
  ) {
    const tblParts = splitUnquotedTableDots(out["table"].trim());
    if (
      tblParts.length === 2 &&
      tblParts[0] &&
      tblParts[1] &&
      !["main", "temp"].includes(unquoteIdentifier(tblParts[0]).toLowerCase())
    ) {
      out["table"] = tblParts[0];
      out["column"] = tblParts[1];
    } else if (tblParts.length >= 3 && tblParts.every((p) => p !== "")) {
      out["table"] = tblParts.slice(0, -1).join(".");
      out["column"] = tblParts[tblParts.length - 1];
    }
  }
}
