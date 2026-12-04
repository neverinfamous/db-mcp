/**
 * Advanced Stats Schema Helpers
 */

import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  maskSqlQuotedSegments,
  splitTrailingOrderByModifier,
} from "../../../../utils/sql-comments.js";
import { isSetLike } from "../schema-container-guards.js";

export const unwrapTableAndSchemaTargets = (
  obj: Record<string, unknown>,
): void => {
  const unpackedTbl = isSetLike(obj["table"])
    ? Array.from(obj["table"])
    : obj["table"];
  if (
    obj["schema"] === undefined &&
    obj["database"] === undefined &&
    obj["db"] === undefined &&
    obj["alias"] === undefined &&
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    const t0 = unpackedTbl[0].trim();
    const t1 = unpackedTbl[1].trim();
    const u0 = unquoteIdentifier(t0).trim().toLowerCase();
    const u1 = unquoteIdentifier(t1).trim().toLowerCase();
    if (["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)) {
      obj["schema"] = t1;
      obj["table"] = t0;
    } else {
      obj["schema"] = t0;
      obj["table"] = t1;
    }
  }
  for (const k of ["table", "column", "schema", "database", "db", "alias"]) {
    if (obj[k] !== undefined) obj[k] = unwrapSingleStringTarget(obj[k]);
  }
};

export const applySchemaQualification = (obj: Record<string, unknown>): void => {
  unwrapTableAndSchemaTargets(obj);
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
  if (isSetLike(val)) {
    const arr = Array.from(val);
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
  if (typeof orderBy !== "string" || typeof dir !== "string") {
    return orderBy;
  }
  const cleanDir = dir
    .trim()
    .replace(/^["'`]|["'`]$/g, "")
    .trim();
  if (
    !/^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i.test(
      cleanDir,
    )
  ) {
    return orderBy;
  }
  const trimmedOrder = orderBy.trim();
  if (trimmedOrder === "") return orderBy;
  const maskedOrder = maskSqlQuotedSegments(trimmedOrder, "col");
  const { base: orderBase, modifier: orderMod } = splitTrailingOrderByModifier(maskedOrder);
  const hasOrderMod = orderBase.length > 0 && orderMod !== "";
  const modUpper = orderMod.trimStart().toUpperCase();
  if (
    maskedOrder.includes(",") ||
    (hasOrderMod && (modUpper.startsWith("ASC ") || modUpper.startsWith("DESC ")))
  ) {
    return orderBy;
  }
  const upperDir = cleanDir.replace(/\s+/g, " ").toUpperCase();
  if (hasOrderMod && (modUpper === "ASC" || modUpper === "DESC")) {
    if (/^NULLS\s+(?:FIRST|LAST)$/i.test(upperDir)) {
      return `${trimmedOrder} ${upperDir}`;
    }
    return orderBy;
  }
  if (hasOrderMod && modUpper.startsWith("NULLS")) {
    if (/^(?:ASC|DESC)$/i.test(upperDir)) {
      const rawSplit = splitTrailingOrderByModifier(trimmedOrder);
      return `${rawSplit.base} ${upperDir} ${rawSplit.modifier.trimStart()}`;
    }
    return orderBy;
  }
  return `${trimmedOrder} ${upperDir}`;
};

const OUTLIER_METHOD_MAP: ReadonlyMap<string, string> = new Map([
  ["iqr", "iqr"],
  ["interquartile", "iqr"],
  ["interquartile_range", "iqr"],
  ["zscore", "zscore"],
  ["z-score", "zscore"],
  ["z_score", "zscore"],
]);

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
    return OUTLIER_METHOD_MAP.get(normalized) ?? val;
  }
  return val;
};

const DEGREE_MAP: ReadonlyMap<string, number> = new Map([
  ["linear", 1],
  ["quadratic", 2],
  ["polynomial_2", 2],
  ["poly2", 2],
  ["cubic", 3],
  ["polynomial_3", 3],
  ["poly3", 3],
]);

export const coerceDegree = (rawVal: unknown): unknown => {
  const val = unwrapSingleScalar(rawVal);
  if (typeof val === "string") {
    const normalized = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    const mapped = DEGREE_MAP.get(normalized);
    if (mapped !== undefined) {
      return mapped;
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
  if (isSetLike(val)) {
    const arr = Array.from(val);
    return arr.length === 1 && typeof arr[0] === "string" ? arr[0] : val;
  }
  if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
    return val[0];
  }
  return val;
};

export const normalizeWindowClauseList = (val: unknown): unknown => {
  const curr = isSetLike(val) ? Array.from(val) : val;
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
