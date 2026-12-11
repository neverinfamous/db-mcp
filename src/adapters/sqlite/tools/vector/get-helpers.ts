/**
 * Vector Get & Search Helper Utilities
 *
 * Column existence verification, flexible ID lookup, attached-target swap,
 * custom column remapping, unsafe 64-bit integer text recovery, and row projection.
 */

import { parseVector, getVectorSelectExpression } from "./helpers.js";
import { tryResolveSwappedAttachedStoreTarget } from "./storage.js";
import {
  type VectorGetMutableState,
  tryApplyCustomGetColumns,
} from "./get-custom-col-helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { setSafeOwnProp } from "../../../sqlite-helpers.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";

export { type VectorGetMutableState, tryApplyCustomGetColumns };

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

async function lookupNumericStringIdVariants(
  adapter: SqliteAdapter,
  state: VectorGetMutableState,
  lookupId: string,
  initialRes: Awaited<ReturnType<typeof adapter.executeReadQuery>>,
): Promise<Awaited<ReturnType<typeof adapter.executeReadQuery>>> {
  const trimmedId = lookupId.trim();
  if (
    trimmedId === "" ||
    /^0[xbo]/i.test(trimmedId) ||
    !Number.isFinite(Number(trimmedId))
  ) {
    return initialRes;
  }

  const { sql, vectorColumn, vectorAlias, table, idColumn } = state;
  let res = initialRes;
  const isIntegerLiteral = /^[+-]?\d+$/.test(trimmedId);
  const numId = Number(trimmedId);

  if (!isIntegerLiteral || Number.isSafeInteger(numId)) {
    state.matchedParam = numId;
    res = await adapter.executeReadQuery(sql, [numId]);
    const canonicalStr = String(numId);
    if ((!res.rows || res.rows.length === 0) && canonicalStr !== lookupId) {
      state.matchedParam = canonicalStr;
      res = await adapter.executeReadQuery(sql, [canonicalStr]);
    }
    if ((!res.rows || res.rows.length === 0) && Number.isInteger(numId)) {
      const floatStr = `${canonicalStr}.0`;
      if (floatStr !== lookupId) {
        state.matchedParam = floatStr;
        res = await adapter.executeReadQuery(sql, [floatStr]);
      }
    }
    return res;
  }

  try {
    const bigVal = BigInt(trimmedId);
    if (bigVal >= -9223372036854775808n && bigVal <= 9223372036854775807n) {
      const canonicalInt = bigVal.toString();
      if (canonicalInt !== lookupId) {
        state.matchedParam = canonicalInt;
        res = await adapter.executeReadQuery(sql, [canonicalInt]);
      }
      if (!res.rows || res.rows.length === 0) {
        const castSql = `SELECT *, ${getVectorSelectExpression(vectorColumn)} as ${vectorAlias} FROM ${table} WHERE ${idColumn} = CAST(? AS INTEGER) LIMIT 1`;
        state.matchedParam = canonicalInt;
        state.matchedByCastInt = true;
        res = await adapter.executeReadQuery(castSql, [state.matchedParam]);
      }
    }
  } catch {
    // Not a valid BigInt
  }
  return res;
}

export async function runGetLookup(
  adapter: SqliteAdapter,
  state: VectorGetMutableState,
): Promise<Awaited<ReturnType<typeof adapter.executeReadQuery>>> {
  state.matchedByCastInt = false;
  state.matchedParam = state.lookupId;
  const { sql, lookupId } = state;
  let res = await adapter.executeReadQuery(sql, [lookupId]);
  if (res.rows && res.rows.length > 0) return res;

  if (typeof lookupId === "number") {
    state.matchedParam = String(lookupId);
    res = await adapter.executeReadQuery(sql, [state.matchedParam]);
    if ((!res.rows || res.rows.length === 0) && Number.isInteger(lookupId)) {
      state.matchedParam = `${String(lookupId)}.0`;
      res = await adapter.executeReadQuery(sql, [state.matchedParam]);
    }
    return res;
  }

  if (typeof lookupId === "string") {
    return lookupNumericStringIdVariants(adapter, state, lookupId, res);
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

function applyRecoveredColumnsToRow(
  row: Record<string, unknown>,
  textRow: Record<string, unknown> | undefined,
  unsafeIntCols: string[],
): void {
  if (!textRow) return;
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

function applyRecoveredTextColumns(
  rows: Record<string, unknown>[],
  rowIndices: WeakMap<Record<string, unknown>, number>,
  textRows: Record<string, unknown>[],
  unsafeIntCols: string[],
): void {
  for (const row of rows) {
    const rowIdx = rowIndices.get(row);
    const textRow = rowIdx !== undefined ? textRows[rowIdx] : undefined;
    applyRecoveredColumnsToRow(row, textRow, unsafeIntCols);
  }
}

function applyRecoveredTextColumnsByRowid(
  unsafeRows: Record<string, unknown>[],
  rowIds: WeakMap<Record<string, unknown>, number | bigint | string>,
  textRows: Record<string, unknown>[],
  unsafeIntCols: string[],
): void {
  const byRowid = new Map<string, Record<string, unknown>>();
  for (const tr of textRows) {
    const rid = tr["__mcp_rec_rowid__"];
    if (
      typeof rid === "number" ||
      typeof rid === "bigint" ||
      (typeof rid === "string" && /^-?\d+$/.test(rid))
    ) {
      byRowid.set(String(rid), tr);
    }
  }
  for (const row of unsafeRows) {
    const rid = rowIds.get(row);
    const textRow = rid !== undefined ? byRowid.get(String(rid)) : undefined;
    applyRecoveredColumnsToRow(row, textRow, unsafeIntCols);
  }
}

async function recoverUnsafeIntColumnsByRowids(
  adapter: SqliteAdapter,
  table: string,
  ridCol: string,
  selectTextCols: string,
  unsafeRows: Record<string, unknown>[],
  rowIds: WeakMap<Record<string, unknown>, number | bigint | string>,
  targetRowIds: (number | bigint | string)[],
  unsafeIntCols: string[],
): Promise<void> {
  const CHUNK_SIZE = 500;
  const batches: (number | bigint | string)[][] = [];
  for (let i = 0; i < targetRowIds.length; i += CHUNK_SIZE) {
    batches.push(targetRowIds.slice(i, i + CHUNK_SIZE));
  }
  const results = await Promise.all(
    batches.map(async (batch) => {
      const placeholders = batch
        .map((rid) => (typeof rid === "bigint" || typeof rid === "string" ? "CAST(? AS INTEGER)" : "?"))
        .join(", ");
      const params = batch.map((rid) =>
        typeof rid === "bigint" || typeof rid === "string" ? String(rid) : rid,
      );
      const res = await adapter.executeReadQuery(
        `SELECT CASE WHEN typeof(${ridCol}) = 'integer' AND (${ridCol} > 9007199254740991 OR ${ridCol} < -9007199254740991) THEN CAST(${ridCol} AS TEXT) ELSE ${ridCol} END AS __mcp_rec_rowid__, ${selectTextCols} FROM ${table} WHERE ${ridCol} IN (${placeholders})`,
        params,
      );
      return res.rows ?? [];
    }),
  );
  const allTextRows = results.flat();
  applyRecoveredTextColumnsByRowid(unsafeRows, rowIds, allTextRows, unsafeIntCols);
}

function collectUnsafeIntFields(
  rows: Record<string, unknown>[],
  vectorAlias: string,
  expectedVectorCol: string,
): { unsafeIntColSet: Set<string>; unsafeRows: Record<string, unknown>[] } {
  const unsafeIntColSet = new Set<string>();
  const unsafeRows: Record<string, unknown>[] = [];
  for (const row of rows) {
    let rowHasUnsafe = false;
    for (const k in row) {
      if (!Object.hasOwn(row, k)) continue;
      const v = row[k];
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
        rowHasUnsafe = true;
      }
    }
    if (rowHasUnsafe) unsafeRows.push(row);
  }
  return { unsafeIntColSet, unsafeRows };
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
  rowIds?: WeakMap<Record<string, unknown>, number | bigint | string>,
  ridCol?: string,
): Promise<void> {
  const { unsafeIntColSet, unsafeRows } = collectUnsafeIntFields(
    rows, vectorAlias, expectedVectorCol,
  );
  if (unsafeIntColSet.size === 0) return;

  try {
    const unsafeIntCols = Array.from(unsafeIntColSet);
    const selectTextCols = unsafeIntCols
      .map((col, idx) => `CAST(${quoteSingleIdentifier(col)} AS TEXT) AS __mcp_u_${String(idx)}`)
      .join(", ");

    if (rowIds !== undefined && ridCol !== undefined) {
      const targetRowIdSet = new Set<number | bigint | string>();
      let allHaveRowId = true;
      for (const row of unsafeRows) {
        const rid = rowIds.get(row);
        if (rid === undefined) {
          allHaveRowId = false;
          break;
        }
        targetRowIdSet.add(rid);
      }
      if (allHaveRowId && targetRowIdSet.size > 0) {
        await recoverUnsafeIntColumnsByRowids(
          adapter, table, ridCol, selectTextCols, unsafeRows,
          rowIds, Array.from(targetRowIdSet), unsafeIntCols,
        );
        return;
      }
    }

    // [INVARIANT] Fallback for WITHOUT ROWID tables: match the main query's
    // SELECT column footprint so SQLite uses a consistent scan order.
    const selectClause =
      baseSelectClause !== undefined
        ? `${baseSelectClause}, ${selectTextCols}`
        : selectTextCols;
    const textRes = await adapter.executeReadQuery(
      `SELECT ${selectClause} FROM ${table}${whereClausePart}`,
      queryParams,
    );
    applyRecoveredTextColumns(
      rows,
      rowIndices,
      textRes.rows ?? [],
      unsafeIntCols,
    );
  } catch {
    // Fall back to row values as-is
  }
}

function findKeyInsensitive(
  row: Record<string, unknown>,
  lowerTarget: string,
): string | undefined {
  for (const k in row) {
    if (Object.hasOwn(row, k) && k.toLowerCase() === lowerTarget) {
      return k;
    }
  }
  return undefined;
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
      const colKey = findKeyInsensitive(row, expectedCol.toLowerCase());
      if (colKey) {
        if (
          expectedCol.toLowerCase() === expectedVectorCol &&
          row[vectorAlias] !== undefined
        ) {
          setSafeOwnProp(filtered, colKey, parseVector(row[vectorAlias]));
        } else {
          setSafeOwnProp(filtered, colKey, row[colKey]);
        }
      }
    }
    if (includeVector) {
      const vecKey = findKeyInsensitive(row, expectedVectorCol);
      const targetKey = vecKey ?? rawVectorCol;
      if (
        (!Object.hasOwn(filtered, targetKey) ||
          filtered[targetKey] === undefined) &&
        row[vectorAlias] !== undefined
      ) {
        setSafeOwnProp(filtered, targetKey, parseVector(row[vectorAlias]));
      }
    }
    filtered["_similarity"] = row._similarity;
    if (row._distance !== undefined) {
      filtered["_distance"] = row._distance;
    }
    return filtered;
  }

  if (includeVector || explicitVectorInWildcard) {
    const res: Record<string, unknown> = {};
    let vecKey: string | undefined;
    for (const k in row) {
      if (!Object.hasOwn(row, k) || k === vectorAlias) continue;
      if (vecKey === undefined && k.toLowerCase() === expectedVectorCol) {
        vecKey = k;
      }
      setSafeOwnProp(res, k, row[k]);
    }
    if (vecKey && row[vectorAlias] !== undefined) {
      setSafeOwnProp(res, vecKey, parseVector(row[vectorAlias]));
    }
    return res;
  }

  const unquotedLower = unquoteIdentifier(rawVectorCol).toLowerCase();
  const out: Record<string, unknown> = {};
  for (const k in row) {
    if (
      !Object.hasOwn(row, k) ||
      k === vectorAlias ||
      k.toLowerCase() === unquotedLower
    ) {
      continue;
    }
    setSafeOwnProp(out, k, row[k]);
  }
  return out;
}
