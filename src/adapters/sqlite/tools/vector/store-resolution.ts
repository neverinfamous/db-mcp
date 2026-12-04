/**
 * Vector Store Target & ID Resolution Helpers
 *
 * Resolve swapped attached-database targets, normalize vector IDs for bind
 * parameters, and resolve store target dimensions/columns.
 */

import { resolveVectorColumn } from "./table-resolution.js";
import { validateDimensions } from "./dimensions.js";
import {
  type PragmaQueryFn,
  resolveFromResolvedSchema,
  resolveFromUnqualifiedTable,
  selectSwappedColumnPair,
} from "./store-swap-helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { stripOuterQuotes } from "../../schemas/vector/helpers-coercion.js";

interface StoreTargetState {
  resolvedTable: { safeTable: string; schema?: string; table: string };
  table: string;
  idColumn: string;
  vectorColumn: string;
  rawIdCol: string;
  rawVectorCol: string;
}

async function resolveSwappedSchemaColMatch(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  rawIdCol: string,
  rawVectorCol: string,
  requireVectorColumn: boolean,
  requireIdColumn: boolean,
): Promise<{
  matchedSchema: string;
  candidateTable: string;
  colPair: { nextIdColName: string; nextVecColName: string };
} | null> {
  const dbList = await adapter.executeReadQuery("PRAGMA database_list");
  const dbNames = (dbList.rows ?? [])
    .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
    .filter(Boolean);
  const findDb = (name: string | undefined): string | undefined =>
    name
      ? dbNames.find((n) => n.toLowerCase() === name.toLowerCase())
      : undefined;
  const queryPragma: PragmaQueryFn = (schemaName, tblName) =>
    adapter.executeReadQuery(
      `PRAGMA ${quoteSingleIdentifier(schemaName)}.table_xinfo(${quoteSingleIdentifier(tblName)})`,
    );

  const match =
    resolvedTable.schema !== undefined
      ? await resolveFromResolvedSchema(
          queryPragma,
          findDb,
          resolvedTable,
          rawIdCol,
          rawVectorCol,
        )
      : await resolveFromUnqualifiedTable(
          queryPragma,
          findDb,
          resolvedTable,
          rawIdCol,
          rawVectorCol,
        );
  if (match === null) return null;

  const colPair = selectSwappedColumnPair(
    match,
    requireVectorColumn,
    requireIdColumn,
  );
  if (colPair === null) return null;
  return {
    matchedSchema: match.matchedSchema,
    candidateTable: match.candidateTable,
    colPair,
  };
}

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
    const swappedMatch = await resolveSwappedSchemaColMatch(
      adapter,
      resolvedTable,
      rawIdCol,
      rawVectorCol,
      requireVectorColumn,
      requireIdColumn,
    );
    if (swappedMatch === null) return null;

    const newResolvedTable = {
      safeTable: `${quoteSingleIdentifier(swappedMatch.matchedSchema)}.${quoteSingleIdentifier(swappedMatch.candidateTable)}`,
      schema: swappedMatch.matchedSchema,
      table: swappedMatch.candidateTable,
    };
    const newIdColumn = await resolveVectorColumn(
      adapter,
      newResolvedTable,
      swappedMatch.colPair.nextIdColName,
    );
    const newVectorColumn = await resolveVectorColumn(
      adapter,
      newResolvedTable,
      swappedMatch.colPair.nextVecColName,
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
  isCodeMode = false,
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
  if (isTextCol || typeof rawId !== "string") {
    return { bindId: rawId, useIntCast: false };
  }
  const cleanedId = isCodeMode ? stripOuterQuotes(rawId) : rawId;
  if (!/^[+-]?\d+$/.test(cleanedId)) {
    return { bindId: rawId, useIntCast: false };
  }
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
  return { bindId: rawId, useIntCast: false };
}

async function tryRecoverStoreTargetColumns(
  adapter: SqliteAdapter,
  current: StoreTargetState,
  dims: Awaited<ReturnType<typeof validateDimensions>>,
): Promise<{
  state: StoreTargetState;
  dims: Awaited<ReturnType<typeof validateDimensions>>;
}> {
  if (
    dims.tableExists &&
    !dims.idColExists &&
    dims.vecColExists &&
    dims.hasStandardVectorCol &&
    current.rawIdCol.toLowerCase() === "id" &&
    current.rawVectorCol.toLowerCase() !== "vector"
  ) {
    const next: StoreTargetState = {
      ...current,
      idColumn: current.vectorColumn,
      rawIdCol: current.rawVectorCol,
      vectorColumn: quoteSingleIdentifier("vector"),
      rawVectorCol: "vector",
    };
    const nextDims = await validateDimensions(
      adapter,
      next.table,
      next.table,
      next.rawVectorCol,
      next.rawIdCol,
    );
    return { state: next, dims: nextDims };
  }

  const swapped = await tryResolveSwappedAttachedStoreTarget(
    adapter,
    current.resolvedTable,
    current.rawIdCol,
    current.rawVectorCol,
  );
  if (!swapped) return { state: current, dims };
  if (swapped.rawIdCol.toLowerCase() === swapped.rawVectorCol.toLowerCase()) {
    throw new ValidationError(
      "idColumn and vectorColumn cannot refer to the same column",
      "INVALID_IDENTIFIER",
    );
  }
  const next: StoreTargetState = {
    resolvedTable: swapped.resolvedTable,
    table: swapped.resolvedTable.safeTable,
    idColumn: swapped.idColumn,
    vectorColumn: swapped.vectorColumn,
    rawIdCol: swapped.rawIdCol,
    rawVectorCol: swapped.rawVectorCol,
  };
  const nextDims = await validateDimensions(
    adapter,
    next.table,
    next.table,
    next.rawVectorCol,
    next.rawIdCol,
  );
  return { state: next, dims: nextDims };
}

export async function resolveStoreDimensionsAndColumns(
  adapter: SqliteAdapter,
  inputTable: string,
  state: StoreTargetState,
  isCodeMode = false,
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
  let current = { ...state };
  let hasDimsColumn = false;
  let hasAnyDimsColumn = false;
  let expectedDims: number | undefined;
  let idColType: string | undefined;

  try {
    let dims = await validateDimensions(
      adapter,
      inputTable,
      current.table,
      current.rawVectorCol,
      current.rawIdCol,
    );
    if (
      isCodeMode &&
      (!dims.tableExists || !dims.vecColExists || !dims.idColExists)
    ) {
      ({ state: current, dims } = await tryRecoverStoreTargetColumns(
        adapter,
        current,
        dims,
      ));
    }
    if (isCodeMode && dims.swappedIdAndVecCols === true) {
      current = {
        ...current,
        idColumn: current.vectorColumn,
        rawIdCol: current.rawVectorCol,
        vectorColumn: current.idColumn,
        rawVectorCol: current.rawIdCol,
      };
      dims = await validateDimensions(
        adapter,
        current.table,
        current.table,
        current.rawVectorCol,
        current.rawIdCol,
      );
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
    ...current,
    hasDimsColumn,
    hasAnyDimsColumn,
    ...(expectedDims !== undefined ? { expectedDims } : {}),
    ...(idColType !== undefined ? { idColType } : {}),
  };
}
