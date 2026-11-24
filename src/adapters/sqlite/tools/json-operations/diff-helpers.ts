/**
 * JSON Diff Helpers
 *
 * Path validation, numeric token parsing, deep equality, and row value/ID extraction
 * helpers for sqlite_json_diff.
 */

import { ValidationError } from "../../../../utils/errors/index.js";
import { validateJsonPath } from "../../../../utils/index.js";
import { splitTopLevelCommaPaths } from "../../schemas/json.js";

export { splitTopLevelCommaPaths };

export function validateJsonDiffPath(path: string, paramName: string): void {
  validateJsonPath(path, paramName);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (unquotedPath.includes("[*]")) {
    throw new ValidationError(
      "SQLite json_extract does not support wildcard '[*]' paths. Use sqlite_json_each or specify an array index like $[0].",
      "INVALID_JSON_PATH",
    );
  }
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      "SQLite json_extract does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.",
      "INVALID_JSON_PATH",
    );
  }
  if (unquotedPath.includes("[#]")) {
    throw new ValidationError(
      "SQLite json_extract does not support '[#]' append paths. Use $[#-1] to reference the last element of an array.",
      "INVALID_JSON_PATH",
    );
  }
}

/** Private sentinel preventing JSON objects containing `__mcp_raw_num__` from matching raw numeric tokens. */
class RawNumericToken {
  constructor(public readonly canonical: string) {}
}

interface NumericTokenResult {
  parsed: unknown;
  compareVal: unknown;
  isCustom: boolean;
}

function parseScientificNumericToken(
  trimmed: string,
  numVal: unknown,
  sciMatch: RegExpExecArray,
): NumericTokenResult {
  const sign = sciMatch[1] ?? "";
  const intDigits = sciMatch[2] ?? "";
  const fracDigits = sciMatch[3] ?? "";
  const exp = sciMatch[4] !== undefined ? Number(sciMatch[4]) : 0;
  const allDigits = intDigits + fracDigits;
  if (/^0+$/.test(allDigits)) {
    return { parsed: 0, compareVal: 0, isCustom: false };
  }

  const decPos = intDigits.length + exp;
  const fracAfterShift =
    decPos >= allDigits.length ? "" : allDigits.slice(Math.max(0, decPos));
  if (
    decPos > 0 &&
    decPos - allDigits.length <= 100 &&
    /^0*$/.test(fracAfterShift)
  ) {
    const rawIntDigits = (
      decPos >= allDigits.length
        ? allDigits + "0".repeat(decPos - allDigits.length)
        : allDigits.slice(0, decPos)
    ).replace(/^0+(?=\d)/, "");
    const exactIntStr =
      (sign === "-" && rawIntDigits !== "0" ? "-" : "") + rawIntDigits;
    if (
      typeof numVal === "number" &&
      Number.isSafeInteger(numVal) &&
      String(numVal) === exactIntStr
    ) {
      const norm = Object.is(numVal, -0) ? 0 : numVal;
      return { parsed: norm, compareVal: norm, isCustom: false };
    }
    try {
      return {
        parsed: trimmed,
        compareVal: BigInt(exactIntStr),
        isCustom: true,
      };
    } catch {
      return { parsed: trimmed, compareVal: trimmed, isCustom: true };
    }
  }

  const firstNonZero = allDigits.search(/[1-9]/);
  const sigDigits = allDigits.slice(firstNonZero).replace(/0+$/, "");
  const sciExp = decPos - firstNonZero - 1;
  const canonicalSig =
    sigDigits.length === 1
      ? sigDigits
      : `${sigDigits[0] ?? ""}.${sigDigits.slice(1)}`;
  const canonicalSci = `${sign}${canonicalSig}e${String(sciExp)}`;
  if (
    typeof numVal !== "number" ||
    !Number.isFinite(numVal) ||
    numVal === 0 ||
    sigDigits.length > 15 ||
    !Number.isSafeInteger(Math.trunc(numVal))
  ) {
    return {
      parsed: trimmed,
      compareVal: new RawNumericToken(canonicalSci),
      isCustom: true,
    };
  }

  const norm = Object.is(numVal, -0) ? 0 : numVal;
  return { parsed: norm, compareVal: norm, isCustom: false };
}

export function parseNumericTokenForDiff(
  rawSource: string,
  numVal: unknown,
): NumericTokenResult {
  const trimmed = rawSource.trim();
  if (/^-?\d+$/.test(trimmed)) {
    if (typeof numVal === "number" && Number.isSafeInteger(numVal)) {
      const norm = Object.is(numVal, -0) ? 0 : numVal;
      return { parsed: norm, compareVal: norm, isCustom: false };
    }
    try {
      return {
        parsed: trimmed,
        compareVal: BigInt(trimmed),
        isCustom: true,
      };
    } catch {
      return { parsed: trimmed, compareVal: trimmed, isCustom: true };
    }
  }
  if (/^-?\d+\.0+$/.test(trimmed)) {
    if (typeof numVal === "number" && Number.isSafeInteger(numVal)) {
      const norm = Object.is(numVal, -0) ? 0 : numVal;
      return { parsed: norm, compareVal: norm, isCustom: false };
    }
    const intPart = trimmed.slice(0, trimmed.indexOf("."));
    try {
      return {
        parsed: trimmed,
        compareVal: BigInt(intPart),
        isCustom: true,
      };
    } catch {
      return { parsed: trimmed, compareVal: trimmed, isCustom: true };
    }
  }
  const sciMatch = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(trimmed);
  if (sciMatch) {
    return parseScientificNumericToken(trimmed, numVal, sciMatch);
  }
  if (typeof numVal !== "number" || !Number.isFinite(numVal)) {
    const canonical = trimmed
      .toLowerCase()
      .replace(/\.0+e/, "e")
      .replace(/(\.\d*?[1-9])0+e/, "$1e")
      .replace(/e\+/, "e");
    return {
      parsed: trimmed,
      compareVal: new RawNumericToken(canonical),
      isCustom: true,
    };
  }
  const norm = Object.is(numVal, -0) ? 0 : numVal;
  return { parsed: norm, compareVal: norm, isCustom: false };
}

export function parseJsonForDiff(str: string): {
  parsed: unknown;
  compareVal: unknown;
} {
  let hasCustomNum = false;
  const compareVal: unknown = JSON.parse(
    str,
    (_key: string, val: unknown, context?: { source?: string }) => {
      if (typeof val === "number" && context?.source !== undefined) {
        const token = parseNumericTokenForDiff(context.source, val);
        if (token.isCustom) {
          hasCustomNum = true;
        }
        return token.compareVal;
      }
      return val;
    },
  );
  const parsed: unknown = hasCustomNum
    ? JSON.parse(
        str,
        (_key: string, val: unknown, context?: { source?: string }) => {
          if (typeof val === "number" && context?.source !== undefined) {
            return parseNumericTokenForDiff(context.source, val).parsed;
          }
          return val;
        },
      )
    : compareVal;
  return { parsed, compareVal };
}

export function isDeepEqual(a: unknown, b: unknown): boolean {
  const stack = [{ a, b }];

  while (stack.length > 0) {
    const popped = stack.pop();
    if (!popped) continue;
    const { a: currA, b: currB } = popped;

    if (currA === currB) continue;

    if (typeof currA === "bigint" && typeof currB === "number") {
      if (Number.isInteger(currB) && currA === BigInt(currB)) continue;
      return false;
    }
    if (typeof currA === "number" && typeof currB === "bigint") {
      if (Number.isInteger(currA) && BigInt(currA) === currB) continue;
      return false;
    }

    if (currA instanceof RawNumericToken || currB instanceof RawNumericToken) {
      if (
        currA instanceof RawNumericToken &&
        currB instanceof RawNumericToken &&
        currA.canonical === currB.canonical
      ) {
        continue;
      }
      return false;
    }

    if (
      typeof currA !== "object" ||
      currA === null ||
      typeof currB !== "object" ||
      currB === null
    ) {
      return false;
    }

    if (Array.isArray(currA)) {
      if (!Array.isArray(currB) || currA.length !== currB.length) return false;
      for (let i = 0; i < currA.length; i++) {
        stack.push({ a: currA[i], b: currB[i] });
      }
      continue;
    }

    if (Array.isArray(currB)) return false;

    const entriesA: [string, unknown][] = Object.entries(currA);
    const entriesB: [string, unknown][] = Object.entries(currB);

    if (entriesA.length !== entriesB.length) return false;

    const mapB = new Map(entriesB);
    for (const [key, valueA] of entriesA) {
      if (!mapB.has(key)) return false;
      stack.push({ a: valueA, b: mapB.get(key) });
    }
  }

  return true;
}

export function parseDiffSideValue(
  pType: unknown,
  pVal: unknown,
  intText: unknown,
): { parsed: unknown; compareVal: unknown } {
  let valParsed: unknown = pVal;
  let compareVal: unknown = pVal;
  if (pType === null) {
    valParsed = undefined;
    compareVal = undefined;
  } else if (pType === "null") {
    valParsed = null;
    compareVal = null;
  } else if (pType === "true") {
    valParsed = true;
    compareVal = true;
  } else if (pType === "false") {
    valParsed = false;
    compareVal = false;
  } else if (pType === "integer" || pType === "real") {
    if (typeof intText === "string") {
      const token = parseNumericTokenForDiff(intText, pVal);
      valParsed = token.parsed;
      compareVal = token.compareVal;
    } else {
      const norm = typeof pVal === "number" && Object.is(pVal, -0) ? 0 : pVal;
      valParsed = norm;
      compareVal = norm;
    }
  } else if (pType === "object" || pType === "array") {
    if (typeof pVal === "string") {
      try {
        const parsedObj = parseJsonForDiff(pVal);
        valParsed = parsedObj.parsed;
        compareVal = parsedObj.compareVal;
      } catch {
        valParsed = pVal;
        compareVal = pVal;
      }
    } else {
      compareVal = valParsed;
    }
  }
  return { parsed: valParsed, compareVal };
}

export function extractDiffRowId(
  row: Record<string, unknown>,
  pkColumns: string[],
): number | string | undefined {
  const rawRowid = row["__mcp_rowid__"];
  if (
    rawRowid !== undefined &&
    rawRowid !== null &&
    ((typeof rawRowid === "number" && Number.isFinite(rawRowid)) ||
      typeof rawRowid === "bigint" ||
      typeof rawRowid === "string")
  ) {
    return typeof rawRowid === "number"
      ? rawRowid
      : typeof rawRowid === "bigint"
        ? rawRowid > BigInt(Number.MAX_SAFE_INTEGER) ||
          rawRowid < BigInt(Number.MIN_SAFE_INTEGER)
          ? String(rawRowid)
          : Number(rawRowid)
        : rawRowid;
  }
  if (pkColumns.length > 0) {
    if (pkColumns.length === 1) {
      const pkVal = row["__mcp_pk_0__"];
      if (pkVal !== null && pkVal !== undefined) {
        return typeof pkVal === "number" || typeof pkVal === "string"
          ? pkVal
          : typeof pkVal === "bigint" || typeof pkVal === "boolean"
            ? String(pkVal)
            : JSON.stringify(pkVal);
      }
      return undefined;
    }
    const parts = pkColumns.map((_, idx) => row[`__mcp_pk_${idx}__`]);
    if (parts.some((p) => p !== null && p !== undefined)) {
      return parts
        .map((p) =>
          p === null || p === undefined
            ? ""
            : typeof p === "string" ||
                typeof p === "number" ||
                typeof p === "bigint" ||
                typeof p === "boolean"
              ? String(p)
              : JSON.stringify(p),
        )
        .join("-");
    }
    return undefined;
  }
  if (row["__mcp_id__"] !== undefined && row["__mcp_id__"] !== null) {
    const rawId = row["__mcp_id__"];
    return typeof rawId === "number" || typeof rawId === "string"
      ? rawId
      : typeof rawId === "bigint" || typeof rawId === "boolean"
        ? String(rawId)
        : JSON.stringify(rawId);
  }
  return undefined;
}
