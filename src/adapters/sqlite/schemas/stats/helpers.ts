/**
 * Advanced Stats Schema Helpers
 */

import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";

export const applySchemaQualification = (obj: Record<string, unknown>): void => {
  obj["table"] = unwrapSingleStringTarget(obj["table"]);
  obj["column"] = unwrapSingleStringTarget(obj["column"]);
  const schemaCandidate = unwrapSingleStringTarget(
    obj["schema"] ?? obj["database"] ?? obj["db"] ?? obj["alias"],
  );
  if (
    typeof schemaCandidate === "string" &&
    schemaCandidate.trim() !== "" &&
    typeof obj["table"] === "string" &&
    obj["table"].trim() !== ""
  ) {
    const parsedTbl = parseTableReference(obj["table"]);
    const cleanSchema = unquoteIdentifier(schemaCandidate.trim());
    const schemaPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchema)
      ? cleanSchema
      : quoteSingleIdentifier(cleanSchema);
    const rawTbl = obj["table"].trim();
    if (parsedTbl.schema === undefined || parsedTbl.schema === "") {
      const tblPart = rawTbl.startsWith(".")
        ? quoteSingleIdentifier(unquoteIdentifier(rawTbl))
        : rawTbl;
      obj["table"] = `${schemaPart}.${tblPart}`;
    } else if (parsedTbl.schema.toLowerCase() !== cleanSchema.toLowerCase()) {
      obj["table"] = `${schemaPart}.${quoteSingleIdentifier(unquoteIdentifier(rawTbl))}`;
    }
  }
};

const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_INT64_BIG = -9223372036854775808n;
const MAX_INT64_BIG = 9223372036854775807n;

export const coerceDefaultValue = (val: unknown): unknown => {
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (val >= MIN_SAFE_BIG && val <= MAX_SAFE_BIG) {
      return Number(val);
    }
    if (val >= MIN_INT64_BIG && val <= MAX_INT64_BIG) {
      return String(val);
    }
    return val;
  }
  return val;
};

const unwrapSingleScalar = (val: unknown): unknown => {
  if (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") {
    const arr = Array.from(val as Iterable<unknown>);
    return arr.length === 1 ? arr[0] : val;
  }
  if (Array.isArray(val) && val.length === 1) {
    return val[0];
  }
  return val;
};

export const coerceNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleScalar(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (val >= MIN_SAFE_BIG && val <= MAX_SAFE_BIG) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") return undefined;
    if (/^0[xbo]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

export const coerceOptionalNumber = (val: unknown): unknown =>
  val === null ? undefined : coerceNumber(val);

export const coerceExpectedMean = (val: unknown): unknown => {
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isFinite(num) ? num : val;
  }
  return coerceNumber(val);
};

export const appendOrderDirection = (orderBy: unknown, dir: unknown): unknown => {
  if (
    typeof orderBy !== "string" ||
    typeof dir !== "string" ||
    !/^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i.test(
      dir.trim(),
    )
  ) {
    return orderBy;
  }
  const trimmedOrder = orderBy.trim();
  if (trimmedOrder === "") return orderBy;
  const maskedOrder = trimmedOrder.replace(
    /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
    "col",
  );
  if (
    maskedOrder.includes(",") ||
    /\S+\s+(?:asc|desc)(?:\s+nulls\s+(?:first|last))?\s*$/i.test(maskedOrder)
  ) {
    return orderBy;
  }
  const upperDir = dir.trim().replace(/\s+/g, " ").toUpperCase();
  if (/\S+\s+nulls\s+(?:first|last)\s*$/i.test(maskedOrder)) {
    if (/^(?:asc|desc)$/i.test(upperDir)) {
      return trimmedOrder.replace(
        /\s+(nulls\s+(?:first|last))\s*$/i,
        ` ${upperDir} $1`,
      );
    }
    return orderBy;
  }
  return `${trimmedOrder} ${upperDir}`;
};

const OUTLIER_METHOD_MAP: Record<string, string> = {
  iqr: "iqr",
  interquartile: "iqr",
  interquartile_range: "iqr",
  zscore: "zscore",
  "z-score": "zscore",
  z_score: "zscore",
};

export const coerceOutlierMethod = (rawVal: unknown): unknown => {
  const val = unwrapSingleScalar(rawVal);
  if (val === null) return undefined;
  if (typeof val === "string") {
    const normalized = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    if (normalized === "") return undefined;
    return OUTLIER_METHOD_MAP[normalized] ?? val;
  }
  return val;
};

const DEGREE_MAP: Record<string, number> = {
  linear: 1,
  quadratic: 2,
  polynomial_2: 2,
  poly2: 2,
  cubic: 3,
  polynomial_3: 3,
  poly3: 3,
};

export const coerceDegree = (rawVal: unknown): unknown => {
  const val = unwrapSingleScalar(rawVal);
  if (typeof val === "string") {
    const normalized = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    if (normalized in DEGREE_MAP) {
      return DEGREE_MAP[normalized];
    }
  }
  return coerceOptionalNumber(val);
};

export const splitLastUnquotedDot = (
  raw: string,
): { table: string; column: string } | null => {
  const trimmed = raw.trim();
  let quoteChar: string | null = null;
  let lastDotIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
    } else if (ch === ".") {
      lastDotIdx = i;
    }
  }
  if (
    lastDotIdx <= 0 ||
    lastDotIdx >= trimmed.length - 1
  )
    return null;
  const tablePart = trimmed.slice(0, lastDotIdx).trim();
  const columnPart = trimmed.slice(lastDotIdx + 1).trim();
  if (
    tablePart === "" ||
    columnPart === "" ||
    /^(?:""|''|``|\[\])$/.test(tablePart) ||
    /^(?:""|''|``|\[\])$/.test(columnPart)
  ) {
    return null;
  }
  return { table: tablePart, column: columnPart };
};

export const unwrapSingleStringTarget = (val: unknown): unknown => {
  if (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") {
    const arr = Array.from(val as Iterable<unknown>);
    return arr.length === 1 && typeof arr[0] === "string" ? arr[0] : val;
  }
  if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
    return val[0];
  }
  return val;
};

export const normalizeWindowClauseList = (val: unknown): unknown => {
  let curr = val;
  if (curr instanceof Set || Object.prototype.toString.call(curr) === "[object Set]") {
    curr = Array.from(curr as Iterable<unknown>);
  }
  if (Array.isArray(curr) && curr.every((v) => typeof v === "string")) {
    return curr.join(", ");
  }
  if (typeof curr === "string") {
    const trimmed = curr.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (
          Array.isArray(parsed) &&
          parsed.length > 0 &&
          parsed.every((v) => typeof v === "string")
        ) {
          return parsed.join(", ");
        }
      } catch {
        // Keep raw bracketed identifier
      }
    }
  }
  return curr;
};
