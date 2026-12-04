/**
 * Vector Delete Parameter Expansion & Recovery Helpers
 *
 * Normalizes numeric, string, and 64-bit integer IDs into deduplicated
 * parameterized sets and handles Code Mode positional schema/column recovery
 * for `sqlite_vector_delete`.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { resolveVectorColumn } from "./table-resolution.js";
import { tryResolveSwappedAttachedStoreTarget } from "./store-resolution.js";

const MIN_INT64 = -9223372036854775808n;
const MAX_INT64 = 9223372036854775807n;

export interface ExpandedDeleteParams {
  expandedIds: (string | number)[];
  unsafeIntStrings: string[];
  sqlParams: string[];
}

function addExpandedId(
  expIds: (string | number)[],
  seenIds: Set<string>,
  val: string | number,
): void {
  const key = `${typeof val}:${String(val)}`;
  if (!seenIds.has(key)) {
    seenIds.add(key);
    expIds.push(val);
  }
}

function expandFiniteNumericForms(
  numId: number,
  expIds: (string | number)[],
  seenIds: Set<string>,
  includeNumber: boolean,
): void {
  if (includeNumber) addExpandedId(expIds, seenIds, numId);
  const strId = String(numId);
  addExpandedId(expIds, seenIds, strId);
  if (Number.isInteger(numId)) {
    addExpandedId(expIds, seenIds, `${strId}.0`);
  }
}

function expandStringIdVariants(
  id: string,
  expIds: (string | number)[],
  unsafeInts: string[],
  seenIds: Set<string>,
  seenUnsafeInts: Set<string>,
): void {
  const trimmedId = id.trim();
  if (
    trimmedId === "" ||
    /^0[xbo]/i.test(trimmedId) ||
    !Number.isFinite(Number(trimmedId))
  ) {
    return;
  }
  const isIntegerLiteral = /^[+-]?\d+$/.test(trimmedId);
  const numId = Number(trimmedId);
  if (!isIntegerLiteral || Number.isSafeInteger(numId)) {
    expandFiniteNumericForms(numId, expIds, seenIds, true);
    return;
  }
  try {
    const bigVal = BigInt(trimmedId);
    if (bigVal >= MIN_INT64 && bigVal <= MAX_INT64) {
      const canonicalInt = bigVal.toString();
      addExpandedId(expIds, seenIds, canonicalInt);
      if (!seenUnsafeInts.has(canonicalInt)) {
        seenUnsafeInts.add(canonicalInt);
        unsafeInts.push(canonicalInt);
      }
    }
  } catch {
    // Not a valid BigInt
  }
}

/**
 * Expand IDs across exact, stringified, `.0`, and 64-bit integer forms so
 * SQLite INTEGER, REAL, and TEXT columns match reliably via `json_each(?)`.
 */
export function buildExpandedDeleteParams(
  idsList: (string | number)[],
): ExpandedDeleteParams {
  const expIds: (string | number)[] = [];
  const unsafeInts: string[] = [];
  const seenIds = new Set<string>();
  const seenUnsafeInts = new Set<string>();

  for (const id of idsList) {
    if (typeof id === "number" && !Number.isFinite(id)) {
      throw new ValidationError(
        "ids must contain only finite numbers or strings",
        "VALIDATION_ERROR",
      );
    }
    addExpandedId(expIds, seenIds, id);
    if (typeof id === "number") {
      expandFiniteNumericForms(id, expIds, seenIds, false);
    } else if (typeof id === "string") {
      expandStringIdVariants(id, expIds, unsafeInts, seenIds, seenUnsafeInts);
    }
  }

  return {
    expandedIds: expIds,
    unsafeIntStrings: unsafeInts,
    sqlParams:
      unsafeInts.length > 0
        ? [JSON.stringify(expIds), JSON.stringify(unsafeInts)]
        : [JSON.stringify(expIds)],
  };
}

export interface VectorDeleteMutableState {
  resolvedTable: { safeTable: string; schema?: string; table: string };
  table: string;
  idColumn: string;
  rawIdCol: string;
  activeIds: (string | number)[];
  expandedIds: (string | number)[];
  unsafeIntStrings: string[];
  sqlParams: string[];
  resolvedSchemaFromIds: boolean;
  resolvedIdColFromIds: boolean;
}

export function applyRebuiltDeleteParams(
  state: VectorDeleteMutableState,
  nextIds: (string | number)[],
): void {
  state.activeIds = nextIds;
  const rebuilt = buildExpandedDeleteParams(nextIds);
  state.expandedIds = rebuilt.expandedIds;
  state.unsafeIntStrings = rebuilt.unsafeIntStrings;
  state.sqlParams = rebuilt.sqlParams;
}

export async function tryResolveAttachedDeleteSwap(
  adapter: SqliteAdapter,
  state: VectorDeleteMutableState,
): Promise<boolean> {
  const swapped = await tryResolveSwappedAttachedStoreTarget(
    adapter,
    state.resolvedTable,
    state.rawIdCol,
    "vector",
    false,
  );
  if (!swapped) return false;
  state.resolvedTable = swapped.resolvedTable;
  state.table = swapped.resolvedTable.safeTable;
  state.idColumn = swapped.idColumn;
  state.rawIdCol = swapped.rawIdCol;
  return true;
}

export async function verifyDeleteIdColumnExists(
  adapter: SqliteAdapter,
  state: VectorDeleteMutableState,
): Promise<void> {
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
    return;
  }
  const cols = pragma.rows.map((r) => String(r["name"]));
  if (cols.some((c) => c.toLowerCase() === state.rawIdCol.toLowerCase())) {
    return;
  }
  if (["rowid", "_rowid_", "oid"].includes(state.rawIdCol.toLowerCase())) {
    try {
      await adapter.executeReadQuery(`SELECT rowid FROM ${state.table} LIMIT 0`);
      return;
    } catch {
      // Fall through to COLUMN_NOT_FOUND
    }
  }
  throw new ResourceNotFoundError(
    `Column '${state.rawIdCol}' not found in table '${state.resolvedTable.table}'`,
    "COLUMN_NOT_FOUND",
    { resourceType: "column", resourceName: state.rawIdCol },
  );
}

export async function tryResolveLeadingAttachedSchemaFromIds(
  adapter: SqliteAdapter,
  state: VectorDeleteMutableState,
): Promise<boolean> {
  if (
    state.resolvedSchemaFromIds ||
    state.resolvedTable.schema !== undefined ||
    state.rawIdCol.toLowerCase() !== "id" ||
    state.activeIds.length < 2 ||
    typeof state.activeIds[0] !== "string"
  ) {
    return false;
  }
  const firstIdRaw = unquoteIdentifier(state.activeIds[0].trim()).trim();
  if (firstIdRaw === "") return false;
  try {
    const dbList = await adapter.executeReadQuery("PRAGMA database_list");
    const dbNames = (dbList.rows ?? [])
      .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
      .filter(Boolean);
    const findDb = (name: string): string | undefined =>
      dbNames.find((n) => n.toLowerCase() === name.toLowerCase());

    const dbFromTable = findDb(state.resolvedTable.table);
    const dbFromFirstId =
      firstIdRaw.toLowerCase() !== "main" && firstIdRaw.toLowerCase() !== "temp"
        ? findDb(firstIdRaw)
        : undefined;
    let targetSchema: string | undefined;
    let targetTable: string | undefined;
    if (dbFromTable !== undefined) {
      const check = await adapter.executeReadQuery(
        `PRAGMA ${quoteSingleIdentifier(dbFromTable)}.table_xinfo(${quoteSingleIdentifier(firstIdRaw)})`,
      );
      if (check.rows && check.rows.length > 0) {
        targetSchema = dbFromTable;
        targetTable = firstIdRaw;
      }
    }
    if (targetSchema === undefined && dbFromFirstId !== undefined) {
      const check = await adapter.executeReadQuery(
        `PRAGMA ${quoteSingleIdentifier(dbFromFirstId)}.table_xinfo(${quoteSingleIdentifier(state.resolvedTable.table)})`,
      );
      if (check.rows && check.rows.length > 0) {
        targetSchema = dbFromFirstId;
        targetTable = state.resolvedTable.table;
      }
    }
    if (targetSchema === undefined || targetTable === undefined) {
      return false;
    }
    state.resolvedSchemaFromIds = true;
    state.resolvedTable = {
      safeTable: `${quoteSingleIdentifier(targetSchema)}.${quoteSingleIdentifier(targetTable)}`,
      schema: targetSchema,
      table: targetTable,
    };
    state.table = state.resolvedTable.safeTable;
    applyRebuiltDeleteParams(state, state.activeIds.slice(1));
    return true;
  } catch {
    return false;
  }
}

async function matchDeleteCandidateColumn(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  cols: string[],
  candidateInput: string,
): Promise<{ quoted: string; raw: string } | null> {
  const trimmed = candidateInput.trim();
  if (trimmed === "") return null;
  try {
    const quotedCandidate = await resolveVectorColumn(
      adapter,
      resolvedTable,
      trimmed,
    );
    const rawCandidate = unquoteIdentifier(quotedCandidate);
    const rawCandidateLower = rawCandidate.toLowerCase();
    if (
      rawCandidateLower === "id" ||
      rawCandidateLower === "vector" ||
      rawCandidateLower === "dimensions"
    ) {
      return null;
    }
    const colExists =
      cols.some((c) => c.toLowerCase() === rawCandidateLower) ||
      ["rowid", "_rowid_", "oid"].includes(rawCandidateLower);
    if (!colExists) return null;
    return { quoted: quotedCandidate, raw: rawCandidate };
  } catch {
    return null;
  }
}

export async function tryResolveLeadingIdColFromIds(
  adapter: SqliteAdapter,
  state: VectorDeleteMutableState,
): Promise<boolean> {
  if (
    state.resolvedIdColFromIds ||
    state.rawIdCol.toLowerCase() !== "id" ||
    state.activeIds.length < 2
  ) {
    return false;
  }
  const firstElem = state.activeIds[0];
  const lastElem = state.activeIds[state.activeIds.length - 1];
  const isNonNumericStr = (v: unknown): v is string =>
    typeof v === "string" &&
    v.trim() !== "" &&
    !Number.isFinite(Number(v.trim()));
  if (
    !isNonNumericStr(firstElem) &&
    !(state.activeIds.length === 2 && isNonNumericStr(lastElem))
  ) {
    return false;
  }
  try {
    const schemaPrefix = state.resolvedTable.schema
      ? `${quoteSingleIdentifier(state.resolvedTable.schema)}.`
      : "";
    const pragma = await adapter.executeReadQuery(
      `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(state.resolvedTable.table)})`,
    );
    if (!pragma.rows || pragma.rows.length === 0) return false;
    const cols = pragma.rows
      .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
      .filter(Boolean);

    if (isNonNumericStr(firstElem)) {
      const matchedFirst = await matchDeleteCandidateColumn(
        adapter,
        state.resolvedTable,
        cols,
        firstElem,
      );
      if (matchedFirst) {
        state.resolvedIdColFromIds = true;
        state.idColumn = matchedFirst.quoted;
        state.rawIdCol = matchedFirst.raw;
        applyRebuiltDeleteParams(state, state.activeIds.slice(1));
        return true;
      }
    }

    if (state.activeIds.length === 2 && isNonNumericStr(lastElem)) {
      const matchedLast = await matchDeleteCandidateColumn(
        adapter,
        state.resolvedTable,
        cols,
        lastElem,
      );
      if (matchedLast) {
        state.resolvedIdColFromIds = true;
        state.idColumn = matchedLast.quoted;
        state.rawIdCol = matchedLast.raw;
        applyRebuiltDeleteParams(state, state.activeIds.slice(0, 1));
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}
