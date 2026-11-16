/**
 * Vector Get & Search Helper Utilities
 *
 * Column existence verification, flexible ID lookup, attached-target swap,
 * custom column remapping,unsafe 64-bit integer text recovery, and row projection.
 */

import { parseVector, getVectorSelectExpression } from "./helpers.js";
import { tryResolveSwappedAttachedStoreTarget } from "./storage.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";

export interface VectorGetMutableState {
  resolvedTable: { safeTable: string; schema?: string; table: string };
  table: string;
  idColumn: string;
  vectorColumn: string;
  rawIdCol: string;
  rawVectorCol: string;
  vectorAlias: string;
  sql: string;
  lookupId: string | number;
  matchedParam: string | number;
  matchedByCastInt: boolean;
  triedCustomColSwap?: boolean;
  triedDefaultIdRemap?: boolean;
}

export async function checkColumnsExist(
  adapter: SqliteAdapter,
  state: VectorGetMutableState,
): Promise<void> {
  const { resolvedTable, table, rawVectorCol, rawIdCol } = state;
  const schemaPrefix = resolvedTable.schema
    ? `${quoteSingleIdentifier(resolvedTable.schema)}.`
    : "";
  const pragma = await adapter.executeReadQuery(
    `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
  );
  if (
    pragma.rows &&
    pragma.rows.length > 0 &&
    pragma.rows[0]?.["name"] !== undefined
  ) {
    const cols = pragma.rows.map((r) => String(r["name"]));
    const vecExists = cols.some(
      (c) => c.toLowerCase() === rawVectorCol.toLowerCase(),
    );
    if (!vecExists) {
      const availableCols = cols.join(", ");
      throw new ValidationError(
        `Column '${rawVectorCol}' not found or contains NULL. Available columns: ${availableCols}`,
      );
    }
    const idInCols = cols.some(
      (c) => c.toLowerCase() === rawIdCol.toLowerCase(),
    );
    if (!idInCols) {
      if (["rowid", "_rowid_", "oid"].includes(rawIdCol.toLowerCase())) {
        try {
          await adapter.executeReadQuery(`SELECT rowid FROM ${table} LIMIT 0`);
        } catch {
          throw new ResourceNotFoundError(
            `Column '${rawIdCol}' not found in table '${resolvedTable.table}'`,
            "COLUMN_NOT_FOUND",
            { resourceType: "column", resourceName: rawIdCol },
          );
        }
      } else {
        throw new ResourceNotFoundError(
          `Column '${rawIdCol}' not found in table '${resolvedTable.table}'`,
          "COLUMN_NOT_FOUND",
          { resourceType: "column", resourceName: rawIdCol },
        );
      }
    }
  }
}

export async function runGetLookup(
  adapter: SqliteAdapter,
  state: VectorGetMutableState,
): Promise<Awaited<ReturnType<typeof adapter.executeReadQuery>>> {
  state.matchedByCastInt = false;
  state.matchedParam = state.lookupId;
  const { sql, lookupId, vectorColumn, vectorAlias, table, idColumn } = state;
  let res = await adapter.executeReadQuery(sql, [lookupId]);
  if ((!res.rows || res.rows.length === 0) && typeof lookupId === "number") {
    state.matchedParam = String(lookupId);
    res = await adapter.executeReadQuery(sql, [state.matchedParam]);
    if ((!res.rows || res.rows.length === 0) && Number.isInteger(lookupId)) {
      state.matchedParam = `${String(lookupId)}.0`;
      res = await adapter.executeReadQuery(sql, [state.matchedParam]);
    }
  } else if (
    (!res.rows || res.rows.length === 0) &&
    typeof lookupId === "string"
  ) {
    const trimmedId = lookupId.trim();
    if (
      trimmedId !== "" &&
      !/^0[xbo]/i.test(trimmedId) &&
      Number.isFinite(Number(trimmedId))
    ) {
      const isIntegerLiteral = /^[+-]?\d+$/.test(trimmedId);
      const numId = Number(trimmedId);
      if (!isIntegerLiteral || Number.isSafeInteger(numId)) {
        state.matchedParam = numId;
        res = await adapter.executeReadQuery(sql, [numId]);
        const canonicalStr = String(numId);
        if (
          (!res.rows || res.rows.length === 0) &&
          canonicalStr !== lookupId
        ) {
          state.matchedParam = canonicalStr;
          res = await adapter.executeReadQuery(sql, [canonicalStr]);
        }
        if (
          (!res.rows || res.rows.length === 0) &&
          Number.isInteger(numId)
        ) {
          const floatStr = `${canonicalStr}.0`;
          if (floatStr !== lookupId) {
            state.matchedParam = floatStr;
            res = await adapter.executeReadQuery(sql, [floatStr]);
          }
        }
      } else {
        try {
          const bigVal = BigInt(trimmedId);
          if (
            bigVal >= -9223372036854775808n &&
            bigVal <= 9223372036854775807n
          ) {
            const canonicalInt = bigVal.toString();
            if (canonicalInt !== lookupId) {
              state.matchedParam = canonicalInt;
              res = await adapter.executeReadQuery(sql, [canonicalInt]);
            }
            if (!res.rows || res.rows.length === 0) {
              const castSql = `SELECT *, ${getVectorSelectExpression(vectorColumn)} as ${vectorAlias} FROM ${table} WHERE ${idColumn} = CAST(? AS INTEGER) LIMIT 1`;
              state.matchedParam = canonicalInt;
              state.matchedByCastInt = true;
              res = await adapter.executeReadQuery(castSql, [
                state.matchedParam,
              ]);
            }
          }
        } catch {
          // Not a valid BigInt
        }
      }
    }
  }
  return res;
}

export async function tryApplySwappedTarget(
  adapter: SqliteAdapter,
  state: VectorGetMutableState,
): Promise<boolean> {
  let swapped = await tryResolveSwappedAttachedStoreTarget(
    adapter,
    state.resolvedTable,
    state.rawIdCol,
    state.rawVectorCol,
  );
  let swappedLookupWithVec = false;
  if (!swapped && typeof state.lookupId === "string") {
    swapped = await tryResolveSwappedAttachedStoreTarget(
      adapter,
      state.resolvedTable,
      state.rawIdCol,
      state.lookupId,
    );
    if (swapped) {
      swappedLookupWithVec = true;
    }
  }
  if (!swapped) return false;
  if (swappedLookupWithVec) {
    state.lookupId = state.rawVectorCol;
  }
  state.resolvedTable = swapped.resolvedTable;
  state.table = state.resolvedTable.safeTable;
  state.idColumn = swapped.idColumn;
  state.vectorColumn = swapped.vectorColumn;
  state.rawIdCol = swapped.rawIdCol;
  state.rawVectorCol = swapped.rawVectorCol;
  if (state.rawIdCol.toLowerCase() === state.rawVectorCol.toLowerCase()) {
    throw new ValidationError(
      "idColumn and vectorColumn cannot refer to the same column",
      "INVALID_IDENTIFIER",
    );
  }
  state.sql = `SELECT *, ${getVectorSelectExpression(state.vectorColumn)} as ${state.vectorAlias} FROM ${state.table} WHERE ${state.idColumn} = ? LIMIT 1`;
  return true;
}

export async function tryApplyCustomGetColumns(
  adapter: SqliteAdapter,
  state: VectorGetMutableState,
): Promise<boolean> {
  const canRemapDefaultId =
    !state.triedDefaultIdRemap &&
    state.rawIdCol.toLowerCase() === "id" &&
    state.rawVectorCol.toLowerCase() !== "vector";
  const canRemapStringId = typeof state.lookupId === "string";
  const canSwapExistingCols =
    !state.triedCustomColSwap &&
    state.rawIdCol.toLowerCase() !== "id" &&
    state.rawIdCol.toLowerCase() !== state.rawVectorCol.toLowerCase();
  if (!canRemapDefaultId && !canRemapStringId && !canSwapExistingCols) {
    return false;
  }
  try {
    const schemaPrefix = state.resolvedTable.schema
      ? `${quoteSingleIdentifier(state.resolvedTable.schema)}.`
      : "";
    const pragma = await adapter.executeReadQuery(
      `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(state.resolvedTable.table)})`,
    );
    if (
      !pragma.rows ||
      pragma.rows.length === 0 ||
      pragma.rows[0]?.["name"] === undefined
    ) {
      return false;
    }
    const cols = pragma.rows.map((r) => String(r["name"]));
    let hasImplicitRowid = false;
    if (
      ["rowid", "_rowid_", "oid"].includes(state.rawIdCol.toLowerCase()) &&
      !cols.some((c) => c.toLowerCase() === state.rawIdCol.toLowerCase())
    ) {
      try {
        await adapter.executeReadQuery(
          `SELECT rowid FROM ${state.table} LIMIT 0`,
        );
        hasImplicitRowid = true;
      } catch {
        hasImplicitRowid = false;
      }
    }
    const hasCol = (name: string): boolean =>
      cols.some((c) => c.toLowerCase() === name.toLowerCase());
    const hasIdOrRowidCol = (name: string): boolean =>
      hasCol(name) ||
      (hasImplicitRowid &&
        ["rowid", "_rowid_", "oid"].includes(name.toLowerCase()));
    const findCol = (name: string): string =>
      cols.find((c) => c.toLowerCase() === name.toLowerCase()) ?? name;
    const isPkCol = (name: string): boolean => {
      if (
        hasImplicitRowid &&
        ["rowid", "_rowid_", "oid"].includes(name.toLowerCase())
      ) {
        return true;
      }
      const row = pragma.rows?.find(
        (r) =>
          typeof r["name"] === "string" &&
          r["name"].toLowerCase() === name.toLowerCase(),
      );
      return row !== undefined && Number(row["pk"]) > 0;
    };
    const shouldSwapColOrder = (
      idCandidate: string,
      vecCandidate: string,
    ): boolean =>
      (isPkCol(vecCandidate) && !isPkCol(idCandidate)) ||
      idCandidate.toLowerCase() === "vector" ||
      vecCandidate.toLowerCase() === "id";

    if (
      canRemapDefaultId &&
      hasCol(state.rawVectorCol) &&
      hasCol("vector") &&
      (!hasIdOrRowidCol(state.rawIdCol) ||
        state.rawVectorCol.toLowerCase() !== "vector")
    ) {
      state.triedDefaultIdRemap = true;
      state.rawIdCol = findCol(state.rawVectorCol);
      state.rawVectorCol = findCol("vector");
      state.idColumn = quoteSingleIdentifier(state.rawIdCol);
      state.vectorColumn = quoteSingleIdentifier(state.rawVectorCol);
      state.sql = `SELECT *, ${getVectorSelectExpression(state.vectorColumn)} as ${state.vectorAlias} FROM ${state.table} WHERE ${state.idColumn} = ? LIMIT 1`;
      return true;
    }

    if (typeof state.lookupId === "string") {
      if (
        hasIdOrRowidCol(state.rawIdCol) &&
        !hasCol(state.rawVectorCol) &&
        hasCol(state.lookupId) &&
        state.lookupId.toLowerCase() !== state.rawIdCol.toLowerCase()
      ) {
        const nextId = state.rawVectorCol;
        const c1 = findCol(state.rawIdCol);
        const c2 = findCol(state.lookupId);
        if (shouldSwapColOrder(c1, c2)) {
          state.rawIdCol = c2;
          state.rawVectorCol = c1;
        } else {
          state.rawIdCol = c1;
          state.rawVectorCol = c2;
        }
        state.idColumn = quoteSingleIdentifier(state.rawIdCol);
        state.vectorColumn = quoteSingleIdentifier(state.rawVectorCol);
        state.lookupId = nextId;
        state.sql = `SELECT *, ${getVectorSelectExpression(state.vectorColumn)} as ${state.vectorAlias} FROM ${state.table} WHERE ${state.idColumn} = ? LIMIT 1`;
        return true;
      }
      if (
        !hasIdOrRowidCol(state.rawIdCol) &&
        hasCol(state.rawVectorCol) &&
        hasCol(state.lookupId) &&
        state.lookupId.toLowerCase() !== state.rawVectorCol.toLowerCase()
      ) {
        const nextId = state.rawIdCol;
        const c1 = findCol(state.rawVectorCol);
        const c2 = findCol(state.lookupId);
        if (shouldSwapColOrder(c1, c2)) {
          state.rawIdCol = c2;
          state.rawVectorCol = c1;
        } else {
          state.rawIdCol = c1;
          state.rawVectorCol = c2;
        }
        state.idColumn = quoteSingleIdentifier(state.rawIdCol);
        state.vectorColumn = quoteSingleIdentifier(state.rawVectorCol);
        state.lookupId = nextId;
        state.sql = `SELECT *, ${getVectorSelectExpression(state.vectorColumn)} as ${state.vectorAlias} FROM ${state.table} WHERE ${state.idColumn} = ? LIMIT 1`;
        return true;
      }
    }

    if (
      canSwapExistingCols &&
      hasCol(state.rawIdCol) &&
      hasCol(state.rawVectorCol)
    ) {
      state.triedCustomColSwap = true;
      const nextIdCol = findCol(state.rawVectorCol);
      const nextVecCol = findCol(state.rawIdCol);
      state.rawIdCol = nextIdCol;
      state.rawVectorCol = nextVecCol;
      state.idColumn = quoteSingleIdentifier(state.rawIdCol);
      state.vectorColumn = quoteSingleIdentifier(state.rawVectorCol);
      state.sql = `SELECT *, ${getVectorSelectExpression(state.vectorColumn)} as ${state.vectorAlias} FROM ${state.table} WHERE ${state.idColumn} = ? LIMIT 1`;
      return true;
    }
  } catch {
    // Ignore pragma errors
  }
  return false;
}

export async function recoverUnsafeIntTextColumns(
  adapter: SqliteAdapter,
  table: string,
  whereClausePart: string,
  queryParams: unknown[],
  rows: Record<string, unknown>[],
  rowIndices: WeakMap<Record<string, unknown>, number>,
  vectorAlias: string,
  expectedVectorCol: string,
  baseSelectClause?: string,
): Promise<void> {
  const unsafeIntColSet = new Set<string>();
  for (const row of rows) {
    for (const [k, v] of Object.entries(row)) {
      if (
        k !== vectorAlias &&
        k !== "_similarity" &&
        k !== "_distance" &&
        k.toLowerCase() !== expectedVectorCol &&
        typeof v === "number" &&
        Number.isInteger(v) &&
        !Number.isSafeInteger(v)
      ) {
        unsafeIntColSet.add(k);
      }
    }
  }
  if (unsafeIntColSet.size === 0) return;

  try {
    const unsafeIntCols = Array.from(unsafeIntColSet);
    const selectTextCols = unsafeIntCols
      .map(
        (col, idx) =>
          `CAST(${quoteSingleIdentifier(col)} AS TEXT) AS __mcp_u_${String(idx)}`,
      )
      .join(", ");
    // [INVARIANT] Match the main query's SELECT column footprint so SQLite
    // cannot pick a covering index scan in a different row order.
    const selectClause =
      baseSelectClause !== undefined
        ? `${baseSelectClause}, ${selectTextCols}`
        : selectTextCols;
    const textRes = await adapter.executeReadQuery(
      `SELECT ${selectClause} FROM ${table}${whereClausePart}`,
      queryParams,
    );
    const textRows = textRes.rows ?? [];
    for (const row of rows) {
      const rowIdx = rowIndices.get(row);
      const textRow = rowIdx !== undefined ? textRows[rowIdx] : undefined;
      if (textRow) {
        for (let idx = 0; idx < unsafeIntCols.length; idx++) {
          const colName = unsafeIntCols[idx];
          const textVal = textRow[`__mcp_u_${String(idx)}`];
          if (
            colName !== undefined &&
            typeof row[colName] === "number" &&
            !Number.isSafeInteger(row[colName]) &&
            typeof textVal === "string"
          ) {
            row[colName] = textVal;
          }
        }
      }
    }
  } catch {
    // Fall back to row values as-is
  }
}

export function projectSearchResultRow(
  row: Record<string, unknown> & { _similarity: number; _distance?: number },
  resolvedReturnCols: string[] | undefined,
  includeVector: boolean,
  explicitVectorInWildcard: boolean,
  vectorAlias: string,
  rawVectorCol: string,
): Record<string, unknown> {
  const expectedVectorCol = rawVectorCol.toLowerCase();
  if (resolvedReturnCols) {
    const filtered: Record<string, unknown> = {};
    for (const expectedCol of resolvedReturnCols) {
      const colKey = Object.keys(row).find(
        (k) => k.toLowerCase() === expectedCol.toLowerCase(),
      );
      if (colKey) {
        if (
          expectedCol.toLowerCase() === expectedVectorCol &&
          row[vectorAlias] !== undefined
        ) {
          filtered[colKey] = parseVector(row[vectorAlias]);
        } else {
          filtered[colKey] = row[colKey];
        }
      }
    }
    if (includeVector) {
      const vecKey = Object.keys(row).find(
        (k) => k.toLowerCase() === expectedVectorCol,
      );
      const targetKey = vecKey ?? rawVectorCol;
      if (filtered[targetKey] === undefined && row[vectorAlias] !== undefined) {
        filtered[targetKey] = parseVector(row[vectorAlias]);
      }
    }
    filtered["_similarity"] = row._similarity;
    if (row._distance !== undefined) {
      filtered["_distance"] = row._distance;
    }
    return filtered;
  }

  if (includeVector || explicitVectorInWildcard) {
    const res = Object.fromEntries(
      Object.entries(row).filter(([k]) => k !== vectorAlias),
    );
    const vecKey = Object.keys(res).find(
      (k) => k.toLowerCase() === expectedVectorCol,
    );
    if (vecKey && row[vectorAlias] !== undefined) {
      res[vecKey] = parseVector(row[vectorAlias]);
    }
    return res;
  }

  const vectorKey = Object.keys(row).find(
    (k) => k !== vectorAlias && k.toLowerCase() === unquoteIdentifier(rawVectorCol).toLowerCase(),
  );
  return Object.fromEntries(
    Object.entries(row).filter(([k]) => k !== vectorAlias && k !== vectorKey),
  );
}
