/**
 * Vector Get Custom Column Remapping Helpers
 *
 * Extracted from `get-helpers.ts` to keep functions short and files well under 500 lines.
 */

import { getVectorSelectExpression } from "./helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";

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

function setGetColumnsAndSql(
  state: VectorGetMutableState,
  rawIdCol: string,
  rawVectorCol: string,
): void {
  state.rawIdCol = rawIdCol;
  state.rawVectorCol = rawVectorCol;
  state.idColumn = quoteSingleIdentifier(rawIdCol);
  state.vectorColumn = quoteSingleIdentifier(rawVectorCol);
  state.sql = `SELECT *, ${getVectorSelectExpression(state.vectorColumn)} as ${state.vectorAlias} FROM ${state.table} WHERE ${state.idColumn} = ? LIMIT 1`;
}

function trySwapStringLookupColumns(
  state: VectorGetMutableState,
  cols: string[],
  hasImplicitRowid: boolean,
  pragmaRows: Record<string, unknown>[],
): boolean {
  if (typeof state.lookupId !== "string") return false;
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
    const row = pragmaRows.find(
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
    hasIdOrRowidCol(state.rawIdCol) &&
    !hasCol(state.rawVectorCol) &&
    hasCol(state.lookupId) &&
    state.lookupId.toLowerCase() !== state.rawIdCol.toLowerCase()
  ) {
    const nextId = state.rawVectorCol;
    const c1 = findCol(state.rawIdCol);
    const c2 = findCol(state.lookupId);
    const swap = shouldSwapColOrder(c1, c2);
    setGetColumnsAndSql(state, swap ? c2 : c1, swap ? c1 : c2);
    state.lookupId = nextId;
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
    const swap = shouldSwapColOrder(c1, c2);
    setGetColumnsAndSql(state, swap ? c2 : c1, swap ? c1 : c2);
    state.lookupId = nextId;
    return true;
  }
  return false;
}

async function loadCustomGetPragmaContext(
  adapter: SqliteAdapter,
  state: VectorGetMutableState,
): Promise<
  | {
      pragmaRows: Record<string, unknown>[];
      cols: string[];
      hasImplicitRowid: boolean;
    }
  | undefined
> {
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
    return undefined;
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
  return { pragmaRows: pragma.rows, cols, hasImplicitRowid };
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
    const pragmaCtx = await loadCustomGetPragmaContext(adapter, state);
    if (pragmaCtx === undefined) {
      return false;
    }
    const { pragmaRows, cols, hasImplicitRowid } = pragmaCtx;
    const hasCol = (name: string): boolean =>
      cols.some((c) => c.toLowerCase() === name.toLowerCase());
    const hasIdOrRowidCol = (name: string): boolean =>
      hasCol(name) ||
      (hasImplicitRowid &&
        ["rowid", "_rowid_", "oid"].includes(name.toLowerCase()));
    const findCol = (name: string): string =>
      cols.find((c) => c.toLowerCase() === name.toLowerCase()) ?? name;

    if (
      canRemapDefaultId &&
      hasCol(state.rawVectorCol) &&
      hasCol("vector") &&
      (!hasIdOrRowidCol(state.rawIdCol) ||
        state.rawVectorCol.toLowerCase() !== "vector")
    ) {
      state.triedDefaultIdRemap = true;
      setGetColumnsAndSql(
        state,
        findCol(state.rawVectorCol),
        findCol("vector"),
      );
      return true;
    }

    if (
      trySwapStringLookupColumns(state, cols, hasImplicitRowid, pragmaRows)
    ) {
      return true;
    }

    if (
      canSwapExistingCols &&
      hasCol(state.rawIdCol) &&
      hasCol(state.rawVectorCol)
    ) {
      state.triedCustomColSwap = true;
      setGetColumnsAndSql(
        state,
        findCol(state.rawVectorCol),
        findCol(state.rawIdCol),
      );
      return true;
    }
  } catch {
    // Ignore pragma errors
  }
  return false;
}
