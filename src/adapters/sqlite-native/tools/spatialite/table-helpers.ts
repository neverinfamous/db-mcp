/**
 * SpatiaLite Table Creation Helpers
 */

import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { collapseSpacesAroundDots } from "../../../../utils/sql-comments.js";
import { isRecord } from "../../../../utils/type-guards.js";
export {
  verifyExistingSpatialTable,
  type SpatialTableVerificationParams,
} from "./table-verify-helpers.js";

export const RESERVED_SPATIAL_COLUMNS = new Set([
  "id",
  "rowid",
  "_rowid_",
  "oid",
]);

export function normalizeSpatialTableName(raw: string): string {
  let trimmed = collapseSpacesAroundDots(raw.trim());
  const outerUnquoted = unquoteIdentifier(trimmed);
  if (outerUnquoted !== trimmed && outerUnquoted.trim() !== "") {
    trimmed = collapseSpacesAroundDots(outerUnquoted.trim());
  }
  const parsedRef = parseTableReference(trimmed);
  if (parsedRef.schema !== undefined) {
    if (parsedRef.schema.trim().toLowerCase() === "main") {
      const tbl = parsedRef.table.trim();
      const unquotedTbl = unquoteIdentifier(tbl);
      return unquotedTbl !== tbl && unquotedTbl.trim() !== ""
        ? unquotedTbl
        : tbl;
    }
    return trimmed;
  }
  const unquoted = unquoteIdentifier(trimmed);
  if (unquoted !== trimmed && unquoted.trim() !== "") {
    return unquoted;
  }
  return trimmed;
}

function quoteIfDottedSegment(ident: string): string {
  return ident.includes(".") || ident.startsWith(".")
    ? `"${ident.replace(/"/g, '""')}"`
    : ident;
}

function splitTopLevelUnquotedDots(raw: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && raw[i + 1] === quoteChar) {
          current += raw[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
}

function resolveDottedParts(
  raw: string,
  isTblSchemaPrefix: boolean,
  rawTblSchema: string,
): { tableName: string; colName: string } | null {
  let trimmed = collapseSpacesAroundDots(raw.trim());
  const outerUnquoted = unquoteIdentifier(trimmed);
  if (outerUnquoted !== trimmed && outerUnquoted.trim() !== "") {
    trimmed = collapseSpacesAroundDots(outerUnquoted.trim());
  }
  const dotParts = splitTopLevelUnquotedDots(trimmed).filter((p) => p !== "");
  if (dotParts.length === 3) {
    const [p0, p1, p2] = dotParts;
    if (p0 !== undefined && p1 !== undefined && p2 !== undefined) {
      const cleanSchema = unquoteIdentifier(p0).trim();
      const cleanTbl = unquoteIdentifier(p1).trim();
      const cleanCol = unquoteIdentifier(p2).trim();
      if (cleanSchema !== "" && cleanTbl !== "" && cleanCol !== "") {
        const effectiveSchema =
          isTblSchemaPrefix && rawTblSchema !== "main"
            ? rawTblSchema
            : cleanSchema;
        return {
          tableName: `${effectiveSchema}.${quoteIfDottedSegment(cleanTbl)}`,
          colName: quoteIfDottedSegment(cleanCol),
        };
      }
    }
  } else if (dotParts.length === 2) {
    const [p0, p1] = dotParts;
    if (p0 !== undefined && p1 !== undefined) {
      const cleanTbl = unquoteIdentifier(p0).trim();
      const cleanCol = unquoteIdentifier(p1).trim();
      if (cleanTbl !== "" && cleanCol !== "") {
        const quotedTbl = quoteIfDottedSegment(cleanTbl);
        return {
          tableName: isTblSchemaPrefix
            ? `${rawTblSchema}.${quotedTbl}`
            : quotedTbl,
          colName: quoteIfDottedSegment(cleanCol),
        };
      }
    }
  }
  return null;
}

function isSetValue(val: unknown): val is Set<unknown> {
  return (
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
  );
}

function unwrapSingleToken(val: unknown): unknown {
  if (isSetValue(val)) {
    const arr = Array.from(val);
    return arr.length === 1 ? unwrapSingleToken(arr[0]) : val;
  }
  if (Array.isArray(val)) {
    return val.length === 1 ? unwrapSingleToken(val[0]) : val;
  }
  return val;
}

function extractFirstAdditionalColumnName(rawAddCols: unknown): string | undefined {
  let firstColCandidate: unknown;
  if (Array.isArray(rawAddCols)) {
    const arr: unknown[] = rawAddCols;
    firstColCandidate = arr[0];
  } else if (isSetValue(rawAddCols)) {
    firstColCandidate = Array.from(rawAddCols)[0];
  } else if (typeof rawAddCols === "string") {
    firstColCandidate = rawAddCols.split(",")[0];
  } else if (isRecord(rawAddCols)) {
    firstColCandidate =
      rawAddCols["name"] ??
      rawAddCols["column"] ??
      rawAddCols["col"] ??
      rawAddCols["field"] ??
      Object.keys(rawAddCols)[0];
  }

  if (typeof firstColCandidate === "string") {
    return firstColCandidate.trim().split(/\s+/)[0];
  }
  if (Array.isArray(firstColCandidate)) {
    const nested: unknown[] = firstColCandidate;
    return typeof nested[0] === "string" ? nested[0].trim() : undefined;
  }
  if (
    isRecord(firstColCandidate) &&
    typeof firstColCandidate["name"] === "string"
  ) {
    return firstColCandidate["name"];
  }
  return undefined;
}

export function deriveTableNameFromGeometryColumn(
  aliased: Record<string, unknown>,
  rawSchema: unknown,
): void {
  for (const key of ["tableName", "geometryColumn"] as const) {
    const unwrapped = unwrapSingleToken(aliased[key]);
    if (typeof unwrapped === "string") {
      aliased[key] = unwrapped;
    }
  }
  const rawTblVal = aliased["tableName"];
  const rawTblSchema =
    typeof rawTblVal === "string"
      ? unquoteIdentifier(rawTblVal.trim()).trim().toLowerCase()
      : "";
  const isTblSchemaPrefix =
    rawSchema === undefined &&
    (rawTblSchema === "main" || rawTblSchema === "temp") &&
    ((typeof aliased["geometryColumn"] === "string" &&
      aliased["geometryColumn"].includes(".")) ||
      aliased["additionalColumns"] !== undefined);
  const hasTableName =
    typeof rawTblVal === "string" &&
    rawTblVal.trim() !== "" &&
    !isTblSchemaPrefix;
  if (!hasTableName && typeof aliased["geometryColumn"] === "string") {
    const resolved = resolveDottedParts(
      aliased["geometryColumn"],
      isTblSchemaPrefix,
      rawTblSchema,
    );
    if (resolved !== null) {
      aliased["tableName"] = resolved.tableName;
      aliased["geometryColumn"] = resolved.colName;
      return;
    }
  }
  if (!hasTableName && aliased["additionalColumns"] !== undefined) {
    const rawColName = extractFirstAdditionalColumnName(
      aliased["additionalColumns"],
    );
    if (typeof rawColName === "string" && rawColName.includes(".")) {
      const resolved = resolveDottedParts(
        rawColName,
        isTblSchemaPrefix,
        rawTblSchema,
      );
      if (resolved !== null) {
        aliased["tableName"] = resolved.tableName;
      }
    }
  }
}

export function normalizeSpatialColumnName(
  raw: string,
  tableName: string,
): string {
  let trimmed = collapseSpacesAroundDots(raw.trim());
  const outerUnquoted = unquoteIdentifier(trimmed);
  if (outerUnquoted !== trimmed && outerUnquoted.trim() !== "") {
    trimmed = collapseSpacesAroundDots(outerUnquoted.trim());
  }
  const parsedRef = parseTableReference(trimmed);
  if (parsedRef.schema !== undefined) {
    if (parsedRef.schema.trim().toLowerCase() === "main") {
      const innerRef = parseTableReference(parsedRef.table.trim());
      if (innerRef.schema?.trim().toLowerCase() === tableName.toLowerCase()) {
        const col = innerRef.table.trim();
        const unquotedCol = unquoteIdentifier(col);
        return unquotedCol !== col && unquotedCol.trim() !== ""
          ? unquotedCol
          : col;
      }
    }
    if (parsedRef.schema.trim().toLowerCase() === tableName.toLowerCase()) {
      const col = parsedRef.table.trim();
      const unquotedCol = unquoteIdentifier(col);
      return unquotedCol !== col && unquotedCol.trim() !== ""
        ? unquotedCol
        : col;
    }
  }
  const unquoted = unquoteIdentifier(trimmed);
  if (unquoted !== trimmed && unquoted.trim() !== "") {
    return unquoted;
  }
  return trimmed;
}
