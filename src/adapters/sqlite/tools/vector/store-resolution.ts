/**
 * Vector Store Target & ID Resolution Helpers
 *
 * Resolve swapped attached-database targets, normalize vector IDs for bind
 * parameters, and resolve store target dimensions/columns.
 */

import { resolveVectorColumn } from "./table-resolution.js";
import { validateDimensions } from "./dimensions.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { stripOuterQuotes } from "../../schemas/vector/helpers-coercion.js";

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

export async function tryResolveSwappedAttachedStoreTarget(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  rawIdCol: string,
  rawVectorCol: string,
  requireVectorColumn = true,
  requireIdColumn = true,
): Promise<{
  resolvedTable: { safeTable: string; schema?: string; table: string };
  idColumn: string;
  vectorColumn: string;
  rawIdCol: string;
  rawVectorCol: string;
} | null> {
  if (
    resolvedTable.schema === "" ||
    (resolvedTable.schema === undefined &&
      rawVectorCol.toLowerCase() === "vector" &&
      rawIdCol.toLowerCase() === "id")
  ) {
    return null;
  }
  try {
    const dbList = await adapter.executeReadQuery("PRAGMA database_list");
    const dbNames = (dbList.rows ?? [])
      .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
      .filter(Boolean);
    const findDb = (name: string | undefined): string | undefined =>
      name ? dbNames.find((n) => n.toLowerCase() === name.toLowerCase()) : undefined;
    const queryPragma = (
      schemaName: string,
      tblName: string,
    ): ReturnType<typeof adapter.executeReadQuery> =>
      adapter.executeReadQuery(
        `PRAGMA ${quoteSingleIdentifier(schemaName)}.table_xinfo(${quoteSingleIdentifier(tblName)})`,
      );

    let matchedSchema: string | undefined;
    let candidateTable = "";
    let remainingCol = "";
    let altPragma: Awaited<ReturnType<typeof adapter.executeReadQuery>> | undefined;

    if (resolvedTable.schema !== undefined) {
      const schemaFromResolved = findDb(resolvedTable.schema);
      if (schemaFromResolved !== undefined && resolvedTable.table.includes(".")) {
        const subParsed = parseTableReference(resolvedTable.table);
        if (subParsed.schema?.trim() && subParsed.table.trim()) {
          const checkPragma = await queryPragma(schemaFromResolved, subParsed.schema);
          if (checkPragma.rows && checkPragma.rows.length > 0) {
            matchedSchema = schemaFromResolved;
            candidateTable = subParsed.schema;
            altPragma = checkPragma;
            remainingCol = subParsed.table;
          }
        }
      } else if (schemaFromResolved === undefined && !resolvedTable.table.includes(".")) {
        for (const searchSchema of ["temp", "main"]) {
          const foundDb = findDb(searchSchema);
          if (foundDb === undefined) continue;
          const checkPragma = await queryPragma(foundDb, resolvedTable.schema);
          if (checkPragma.rows && checkPragma.rows.length > 0) {
            matchedSchema = foundDb;
            candidateTable = resolvedTable.schema;
            altPragma = checkPragma;
            remainingCol = resolvedTable.table;
            break;
          }
        }
      }
    } else {
      matchedSchema = findDb(resolvedTable.table);
      if (matchedSchema !== undefined) {
        candidateTable = rawIdCol.toLowerCase() === "id" ? rawVectorCol : rawIdCol;
        altPragma = await queryPragma(matchedSchema, candidateTable);
        if (altPragma.rows && altPragma.rows.length > 0) {
          remainingCol = rawIdCol.toLowerCase() === "id" ? "vector" : rawVectorCol;
        } else if (rawVectorCol.toLowerCase() !== candidateTable.toLowerCase()) {
          altPragma = await queryPragma(matchedSchema, rawVectorCol);
          if (altPragma.rows && altPragma.rows.length > 0) {
            candidateTable = rawVectorCol;
            remainingCol = rawIdCol;
          }
        }
        if (
          (!altPragma?.rows || altPragma.rows.length === 0) &&
          (rawIdCol.includes(".") || rawVectorCol.includes("."))
        ) {
          for (const colCandidate of [rawIdCol, rawVectorCol]) {
            if (!colCandidate.includes(".")) continue;
            const parsedCol = parseTableReference(colCandidate.trim());
            if (parsedCol.schema?.trim() && parsedCol.table.trim()) {
              const checkPragma = await queryPragma(matchedSchema, parsedCol.schema);
              if (checkPragma.rows && checkPragma.rows.length > 0) {
                candidateTable = parsedCol.schema;
                altPragma = checkPragma;
                const stripPrefix = (col: string): string => {
                  if (!col.includes(".")) return col;
                  const p = parseTableReference(col.trim());
                  return p.schema?.toLowerCase() === candidateTable.toLowerCase() &&
                    p.table.trim() !== ""
                    ? p.table
                    : col;
                };
                rawIdCol = stripPrefix(rawIdCol);
                rawVectorCol = stripPrefix(rawVectorCol);
                remainingCol = rawIdCol.toLowerCase() !== "id" ? rawIdCol : rawVectorCol;
                break;
              }
            }
          }
        }
      } else {
        const schemaFromId = rawIdCol.toLowerCase() !== "id" ? findDb(rawIdCol) : undefined;
        const schemaFromVec =
          rawVectorCol.toLowerCase() !== "vector" ? findDb(rawVectorCol) : undefined;
        const candidateSchema = schemaFromId ?? schemaFromVec;
        if (candidateSchema !== undefined) {
          const checkPragma = await queryPragma(candidateSchema, resolvedTable.table);
          if (checkPragma.rows && checkPragma.rows.length > 0) {
            matchedSchema = candidateSchema;
            candidateTable = resolvedTable.table;
            altPragma = checkPragma;
            remainingCol = schemaFromId !== undefined ? rawVectorCol : rawIdCol;
          }
        }
      }
    }

    if (matchedSchema === undefined || !altPragma?.rows || altPragma.rows.length === 0) {
      return null;
    }
    const newResolvedTable = {
      safeTable: `${quoteSingleIdentifier(matchedSchema)}.${quoteSingleIdentifier(candidateTable)}`,
      schema: matchedSchema,
      table: candidateTable,
    };
    const isDistinctCol = (col: string, defName: string): boolean => {
      const lower = col.toLowerCase();
      return (
        lower !== defName &&
        lower !== matchedSchema.toLowerCase() &&
        lower !== candidateTable.toLowerCase() &&
        lower !== remainingCol.toLowerCase()
      );
    };
    const preservedIdCol = isDistinctCol(rawIdCol, "id") ? rawIdCol : "id";
    const preservedVecCol = isDistinctCol(rawVectorCol, "vector")
      ? rawVectorCol
      : "vector";
    let nextIdColName = preservedIdCol;
    let nextVecColName =
      remainingCol.toLowerCase() === "id" ? preservedVecCol : remainingCol;
    if (
      remainingCol.toLowerCase() !== "id" &&
      remainingCol.toLowerCase() !== "vector"
    ) {
      const colLower = remainingCol.toLowerCase();
      const hasColInPragma = (name: string): boolean =>
        Boolean(
          altPragma?.rows?.some(
            (r) => typeof r["name"] === "string" && r["name"].toLowerCase() === name,
          ),
        );
      const matchedRow = altPragma.rows.find(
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
        nextIdColName = remainingCol;
        nextVecColName = preservedVecCol;
      } else if (
        preservedIdCol === "id" &&
        preservedVecCol !== "vector" &&
        hasColInPragma(preservedVecCol.toLowerCase())
      ) {
        nextIdColName = preservedVecCol;
        nextVecColName = remainingCol;
      }
    }
    const targetVecExists =
      !requireVectorColumn ||
      altPragma.rows.some(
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
      altPragma.rows.some(
        (r) => typeof r["name"] === "string" && r["name"].toLowerCase() === nextIdLower,
      );
    if (!targetVecExists || !targetIdExists) {
      return null;
    }
    const newIdColumn = await resolveVectorColumn(adapter, newResolvedTable, nextIdColName);
    const newVectorColumn = await resolveVectorColumn(
      adapter,
      newResolvedTable,
      nextVecColName,
    );
    return {
      resolvedTable: newResolvedTable,
      idColumn: newIdColumn,
      vectorColumn: newVectorColumn,
      rawIdCol: unquoteIdentifier(newIdColumn),
      rawVectorCol: unquoteIdentifier(newVectorColumn),
    };
  } catch {
    return null;
  }
}

export function normalizeVectorStoreId(
  rawId: string | number,
  idColType: string | undefined,
  isCodeMode = true,
): { bindId: string | number; useIntCast: boolean } {
  const upperType = (idColType ?? "").toUpperCase();
  const isTextCol =
    upperType.includes("TEXT") ||
    upperType.includes("CHAR") ||
    upperType.includes("CLOB");
  const isIntCol = upperType === "INTEGER" || upperType === "INT";

  if (isTextCol && typeof rawId === "number") {
    return { bindId: String(rawId), useIntCast: false };
  }
  if (!isTextCol && typeof rawId === "string") {
    const cleanedId = isCodeMode ? stripOuterQuotes(rawId) : rawId;
    if (/^[+-]?\d+$/.test(cleanedId)) {
      try {
        const b = BigInt(cleanedId);
        if (b >= -9223372036854775808n && b <= 9223372036854775807n) {
          if (
            b < BigInt(Number.MIN_SAFE_INTEGER) ||
            b > BigInt(Number.MAX_SAFE_INTEGER)
          ) {
            return { bindId: b.toString(), useIntCast: true };
          }
          if (isIntCol) {
            return { bindId: Number(b), useIntCast: false };
          }
        }
      } catch {
        // Not a valid BigInt — bind as-is
      }
    }
  }
  return { bindId: rawId, useIntCast: false };
}

export async function resolveStoreDimensionsAndColumns(
  adapter: SqliteAdapter,
  inputTable: string,
  state: {
    resolvedTable: { safeTable: string; schema?: string; table: string };
    table: string;
    idColumn: string;
    vectorColumn: string;
    rawIdCol: string;
    rawVectorCol: string;
  },
  isCodeMode = true,
): Promise<{
  resolvedTable: { safeTable: string; schema?: string; table: string };
  table: string;
  idColumn: string;
  vectorColumn: string;
  rawIdCol: string;
  rawVectorCol: string;
  hasDimsColumn: boolean;
  hasAnyDimsColumn: boolean;
  expectedDims?: number;
  idColType?: string;
}> {
  let { resolvedTable, table, idColumn, vectorColumn, rawIdCol, rawVectorCol } =
    state;
  let hasDimsColumn = false;
  let hasAnyDimsColumn = false;
  let expectedDims: number | undefined;
  let idColType: string | undefined;

  try {
    let dims = await validateDimensions(adapter, inputTable, table, rawVectorCol, rawIdCol);
    if (isCodeMode && (!dims.tableExists || !dims.vecColExists || !dims.idColExists)) {
      if (
        dims.tableExists &&
        !dims.idColExists &&
        dims.vecColExists &&
        dims.hasStandardVectorCol &&
        rawIdCol.toLowerCase() === "id" &&
        rawVectorCol.toLowerCase() !== "vector"
      ) {
        idColumn = vectorColumn;
        rawIdCol = rawVectorCol;
        vectorColumn = quoteSingleIdentifier("vector");
        rawVectorCol = "vector";
        dims = await validateDimensions(adapter, table, table, rawVectorCol, rawIdCol);
      } else {
        const swapped = await tryResolveSwappedAttachedStoreTarget(
          adapter,
          resolvedTable,
          rawIdCol,
          rawVectorCol,
        );
        if (swapped) {
          resolvedTable = swapped.resolvedTable;
          table = resolvedTable.safeTable;
          idColumn = swapped.idColumn;
          vectorColumn = swapped.vectorColumn;
          rawIdCol = swapped.rawIdCol;
          rawVectorCol = swapped.rawVectorCol;
          if (rawIdCol.toLowerCase() === rawVectorCol.toLowerCase()) {
            throw new ValidationError(
              "idColumn and vectorColumn cannot refer to the same column",
              "INVALID_IDENTIFIER",
            );
          }
          dims = await validateDimensions(adapter, table, table, rawVectorCol, rawIdCol);
        }
      }
    }
    if (isCodeMode && dims.swappedIdAndVecCols === true) {
      const prevIdCol = idColumn;
      const prevRawId = rawIdCol;
      idColumn = vectorColumn;
      rawIdCol = rawVectorCol;
      vectorColumn = prevIdCol;
      rawVectorCol = prevRawId;
      dims = await validateDimensions(adapter, table, table, rawVectorCol, rawIdCol);
    }
    hasAnyDimsColumn = dims.hasDimsColumn;
    hasDimsColumn = dims.hasDimsColumn && !dims.isDimsGenerated;
    expectedDims = dims.expectedDims;
    idColType = dims.idColType;
  } catch (err: unknown) {
    if (err instanceof ValidationError) {
      throw err;
    }
  }

  return {
    resolvedTable,
    table,
    idColumn,
    vectorColumn,
    rawIdCol,
    rawVectorCol,
    hasDimsColumn,
    hasAnyDimsColumn,
    ...(expectedDims !== undefined ? { expectedDims } : {}),
    ...(idColType !== undefined ? { idColType } : {}),
  };
}
