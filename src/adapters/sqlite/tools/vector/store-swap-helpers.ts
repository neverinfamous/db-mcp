/**
 * Swapped Attached Store Target Helpers
 *
 * Extracted from `store-resolution.ts` to keep functions short and files well under 500 lines.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { parseTableReference } from "../../../../utils/index.js";

const PK_ID_SUFFIXES = [
  ".id",
  "_id",
  ".pk",
  "_pk",
  ".key",
  "_key",
  ".uuid",
  "_uuid",
];
const PK_ID_NAMES = new Set(["id", "rowid", "_rowid_", "oid", "pk", "key", "uuid"]);

export interface SwappedTargetMatch {
  matchedSchema: string;
  candidateTable: string;
  remainingCol: string;
  altPragma: Awaited<ReturnType<SqliteAdapter["executeReadQuery"]>>;
  rawIdCol: string;
  rawVectorCol: string;
}

export type PragmaQueryFn = (
  schemaName: string,
  tblName: string,
) => ReturnType<SqliteAdapter["executeReadQuery"]>;

export async function resolveFromResolvedSchema(
  queryPragma: PragmaQueryFn,
  findDb: (name: string | undefined) => string | undefined,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  rawIdCol: string,
  rawVectorCol: string,
): Promise<SwappedTargetMatch | null> {
  if (resolvedTable.schema === undefined) return null;
  const schemaFromResolved = findDb(resolvedTable.schema);
  if (schemaFromResolved !== undefined && resolvedTable.table.includes(".")) {
    const subParsed = parseTableReference(resolvedTable.table);
    if (!subParsed.schema?.trim() || !subParsed.table.trim()) return null;
    const checkPragma = await queryPragma(schemaFromResolved, subParsed.schema);
    if (!checkPragma.rows || checkPragma.rows.length === 0) return null;
    return {
      matchedSchema: schemaFromResolved,
      candidateTable: subParsed.schema,
      altPragma: checkPragma,
      remainingCol: subParsed.table,
      rawIdCol,
      rawVectorCol,
    };
  }
  if (schemaFromResolved !== undefined || resolvedTable.table.includes(".")) {
    return null;
  }
  const resolvedSchema = resolvedTable.schema;
  return ["temp", "main"].reduce<Promise<SwappedTargetMatch | null>>(
    async (accPromise, searchSchema) => {
      const found = await accPromise;
      if (found !== null) return found;
      const foundDb = findDb(searchSchema);
      if (foundDb === undefined) return null;
      const checkPragma = await queryPragma(foundDb, resolvedSchema);
      if (!checkPragma.rows || checkPragma.rows.length === 0) return null;
      return {
        matchedSchema: foundDb,
        candidateTable: resolvedSchema,
        altPragma: checkPragma,
        remainingCol: resolvedTable.table,
        rawIdCol,
        rawVectorCol,
      };
    },
    Promise.resolve(null),
  );
}

async function resolveDottedColumnsMatch(
  queryPragma: PragmaQueryFn,
  matchedSchema: string,
  rawIdCol: string,
  rawVectorCol: string,
): Promise<SwappedTargetMatch | null> {
  if (!rawIdCol.includes(".") && !rawVectorCol.includes(".")) return null;
  return [rawIdCol, rawVectorCol].reduce<Promise<SwappedTargetMatch | null>>(
    async (accPromise, colCandidate) => {
      const found = await accPromise;
      if (found !== null || !colCandidate.includes(".")) return found;
      const parsedCol = parseTableReference(colCandidate.trim());
      if (!parsedCol.schema?.trim() || !parsedCol.table.trim()) return null;
      const checkPragma = await queryPragma(matchedSchema, parsedCol.schema);
      if (!checkPragma.rows || checkPragma.rows.length === 0) return null;
      const candidateTable = parsedCol.schema;
      const stripPrefix = (col: string): string => {
        if (!col.includes(".")) return col;
        const p = parseTableReference(col.trim());
        return p.schema?.toLowerCase() === candidateTable.toLowerCase() &&
          p.table.trim() !== ""
          ? p.table
          : col;
      };
      const nextId = stripPrefix(rawIdCol);
      const nextVec = stripPrefix(rawVectorCol);
      return {
        matchedSchema,
        candidateTable,
        altPragma: checkPragma,
        remainingCol: nextId.toLowerCase() !== "id" ? nextId : nextVec,
        rawIdCol: nextId,
        rawVectorCol: nextVec,
      };
    },
    Promise.resolve(null),
  );
}

export async function resolveFromUnqualifiedTable(
  queryPragma: PragmaQueryFn,
  findDb: (name: string | undefined) => string | undefined,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  rawIdCol: string,
  rawVectorCol: string,
): Promise<SwappedTargetMatch | null> {
  const matchedSchema = findDb(resolvedTable.table);
  if (matchedSchema !== undefined) {
    let candidateTable =
      rawIdCol.toLowerCase() === "id" ? rawVectorCol : rawIdCol;
    let altPragma = await queryPragma(matchedSchema, candidateTable);
    if (altPragma.rows && altPragma.rows.length > 0) {
      return {
        matchedSchema,
        candidateTable,
        altPragma,
        remainingCol: rawIdCol.toLowerCase() === "id" ? "vector" : rawVectorCol,
        rawIdCol,
        rawVectorCol,
      };
    }
    if (rawVectorCol.toLowerCase() !== candidateTable.toLowerCase()) {
      altPragma = await queryPragma(matchedSchema, rawVectorCol);
      if (altPragma.rows && altPragma.rows.length > 0) {
        candidateTable = rawVectorCol;
        return {
          matchedSchema,
          candidateTable,
          altPragma,
          remainingCol: rawIdCol,
          rawIdCol,
          rawVectorCol,
        };
      }
    }
    return resolveDottedColumnsMatch(
      queryPragma,
      matchedSchema,
      rawIdCol,
      rawVectorCol,
    );
  }

  const schemaFromId =
    rawIdCol.toLowerCase() !== "id" ? findDb(rawIdCol) : undefined;
  const schemaFromVec =
    rawVectorCol.toLowerCase() !== "vector" ? findDb(rawVectorCol) : undefined;
  const candidateSchema = schemaFromId ?? schemaFromVec;
  if (candidateSchema === undefined) return null;

  const checkPragma = await queryPragma(candidateSchema, resolvedTable.table);
  if (!checkPragma.rows || checkPragma.rows.length === 0) return null;
  return {
    matchedSchema: candidateSchema,
    candidateTable: resolvedTable.table,
    altPragma: checkPragma,
    remainingCol: schemaFromId !== undefined ? rawVectorCol : rawIdCol,
    rawIdCol,
    rawVectorCol,
  };
}

function verifySelectedPairInPragmaRows(
  rows: Record<string, unknown>[],
  nextIdColName: string,
  nextVecColName: string,
  requireVectorColumn: boolean,
  requireIdColumn: boolean,
): boolean {
  const targetVecExists =
    !requireVectorColumn ||
    rows.some(
      (r) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === nextVecColName.toLowerCase(),
    );
  const nextIdLower = nextIdColName.toLowerCase();
  const targetIdExists =
    !requireIdColumn ||
    nextIdLower === "rowid" ||
    nextIdLower === "_rowid_" ||
    nextIdLower === "oid" ||
    rows.some(
      (r) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === nextIdLower,
    );
  return targetVecExists && targetIdExists;
}

export function selectSwappedColumnPair(
  match: SwappedTargetMatch,
  requireVectorColumn: boolean,
  requireIdColumn: boolean,
): { nextIdColName: string; nextVecColName: string } | null {
  const rows = match.altPragma.rows;
  if (!rows || rows.length === 0) return null;

  const isDistinctCol = (col: string, defName: string): boolean => {
    const lower = col.toLowerCase();
    return (
      lower !== defName &&
      lower !== match.matchedSchema.toLowerCase() &&
      lower !== match.candidateTable.toLowerCase() &&
      lower !== match.remainingCol.toLowerCase()
    );
  };
  const preservedIdCol = isDistinctCol(match.rawIdCol, "id")
    ? match.rawIdCol
    : "id";
  const preservedVecCol = isDistinctCol(match.rawVectorCol, "vector")
    ? match.rawVectorCol
    : "vector";
  let nextIdColName = preservedIdCol;
  let nextVecColName =
    match.remainingCol.toLowerCase() === "id"
      ? preservedVecCol
      : match.remainingCol;

  const colLower = match.remainingCol.toLowerCase();
  if (colLower !== "id" && colLower !== "vector") {
    const hasColInPragma = (name: string): boolean =>
      rows.some(
        (r) => typeof r["name"] === "string" && r["name"].toLowerCase() === name,
      );
    const matchedRow = rows.find(
      (r) => typeof r["name"] === "string" && r["name"].toLowerCase() === colLower,
    );
    const hasVectorCol = hasColInPragma("vector");
    const hasIdCol = hasColInPragma("id");
    const isPkOrId =
      (matchedRow !== undefined && Number(matchedRow["pk"]) > 0) ||
      (matchedRow !== undefined &&
        !hasIdCol &&
        hasVectorCol &&
        preservedIdCol === "id" &&
        preservedVecCol === "vector") ||
      PK_ID_NAMES.has(colLower) ||
      PK_ID_SUFFIXES.some((s) => colLower.endsWith(s));
    if (
      (!requireVectorColumn && matchedRow !== undefined) ||
      (isPkOrId &&
        preservedIdCol === "id" &&
        (hasVectorCol || !hasIdCol || preservedVecCol !== "vector") &&
        colLower !== "vector")
    ) {
      nextIdColName = match.remainingCol;
      nextVecColName = preservedVecCol;
    } else if (
      preservedIdCol === "id" &&
      preservedVecCol !== "vector" &&
      hasColInPragma(preservedVecCol.toLowerCase())
    ) {
      nextIdColName = preservedVecCol;
      nextVecColName = match.remainingCol;
    }
  }

  if (
    !verifySelectedPairInPragmaRows(
      rows,
      nextIdColName,
      nextVecColName,
      requireVectorColumn,
      requireIdColumn,
    )
  ) {
    return null;
  }
  return { nextIdColName, nextVecColName };
}
