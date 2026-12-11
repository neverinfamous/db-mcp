/**
 * Text Concat Tool Helpers
 *
 * Unscoped attached-DB/dotted-column disambiguation and row formatting
 * for `sqlite_text_concat`.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { stringifyWithBigInt } from "../../../../utils/json-stringify.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  validateTableExists,
  validateColumnExists,
  validateColumnsExist,
  resolveTextSchemaTarget,
  extractRowId,
  truncateSurrogateSafe,
  buildAttachedCandidateTable,
} from "./helpers.js";
import { resolveDirectConcatTarget } from "./regex-target.js";

export interface ConcatMutableTarget {
  effectiveTable: string;
  effectiveColumns: string[];
}

function parseDottedConcatTable(
  effectiveTable: string,
): ReturnType<typeof parseTableReference> {
  let parsedTbl = parseTableReference(effectiveTable);
  if (
    parsedTbl.schema === undefined &&
    unquoteIdentifier(effectiveTable.trim()) !== effectiveTable.trim()
  ) {
    const innerTbl = parseTableReference(
      unquoteIdentifier(effectiveTable.trim()),
    );
    if (innerTbl.schema !== undefined && innerTbl.schema !== "") {
      parsedTbl = innerTbl;
    }
  }
  return parsedTbl;
}

async function resolveNoSchemaFirstColConcat(
  adapter: SqliteAdapter,
  state: ConcatMutableTarget,
  firstCol: string,
  origErr: unknown,
): Promise<{ schema: string; table: string }> {
  if (firstCol.includes(".")) {
    const rawFirstCol = firstCol.trim();
    const unquotedFirstCol = unquoteIdentifier(rawFirstCol);
    const parsedFirstCol = parseTableReference(
      unquotedFirstCol !== rawFirstCol &&
        parseTableReference(rawFirstCol).schema === undefined
        ? unquotedFirstCol
        : rawFirstCol,
    );
    if (
      parsedFirstCol.schema !== undefined &&
      parsedFirstCol.schema !== "" &&
      parsedFirstCol.table !== ""
    ) {
      const candidateTable = buildAttachedCandidateTable(
        unquoteIdentifier(state.effectiveTable.trim()),
        parsedFirstCol.schema,
      );
      try {
        const resolved = await validateTableExists(adapter, candidateTable);
        state.effectiveTable = candidateTable;
        return resolved;
      } catch {
        // Fall through to multi-column / error handling
      }
    }
  }

  if (state.effectiveColumns.length < 2) {
    throw origErr;
  }

  const candidateTable = buildAttachedCandidateTable(
    unquoteIdentifier(state.effectiveTable.trim()),
    unquoteIdentifier(firstCol.trim()),
  );
  try {
    const resolved = await validateTableExists(adapter, candidateTable);
    state.effectiveTable = candidateTable;
    state.effectiveColumns = state.effectiveColumns.slice(1);
    return resolved;
  } catch {
    try {
      const cleanFirstCol = unquoteIdentifier(firstCol.trim());
      const dbList = await adapter.executeReadQuery(
        "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
        [cleanFirstCol],
      );
      if ((dbList.rows ?? []).length > 0) {
        const swappedTable = buildAttachedCandidateTable(
          cleanFirstCol,
          unquoteIdentifier(state.effectiveTable.trim()),
        );
        const resolved = await validateTableExists(adapter, swappedTable);
        state.effectiveTable = swappedTable;
        state.effectiveColumns = state.effectiveColumns.slice(1);
        return resolved;
      }
    } catch {
      throw origErr;
    }
  }
  throw origErr;
}

async function resolveWithSchemaPrefixConcat(
  adapter: SqliteAdapter,
  state: ConcatMutableTarget,
  parsedTbl: { schema: string; table: string },
  origErr: unknown,
): Promise<{ schema: string; table: string }> {
  try {
    const dbList = await adapter.executeReadQuery(
      "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
      [parsedTbl.table],
    );
    if ((dbList.rows ?? []).length > 0) {
      const swappedTable = buildAttachedCandidateTable(
        parsedTbl.table,
        parsedTbl.schema,
      );
      const resolved = await validateTableExists(adapter, swappedTable);
      state.effectiveTable = swappedTable;
      return resolved;
    }
  } catch {
    // Fall through to qualified column check
  }

  try {
    const innerParsed = parseTableReference(parsedTbl.table);
    const candidateTable =
      innerParsed.schema !== undefined && innerParsed.schema !== ""
        ? buildAttachedCandidateTable(parsedTbl.schema, innerParsed.schema)
        : parsedTbl.schema;
    const candidateFirstCol =
      innerParsed.schema !== undefined && innerParsed.schema !== ""
        ? innerParsed.table
        : parsedTbl.table;
    const resolved = await validateTableExists(adapter, candidateTable);
    await validateColumnExists(adapter, candidateTable, candidateFirstCol);
    state.effectiveTable = candidateTable;
    state.effectiveColumns = [candidateFirstCol, ...state.effectiveColumns];
    return resolved;
  } catch {
    throw origErr;
  }
}

async function resolveUnscopedConcatTable(
  adapter: SqliteAdapter,
  state: ConcatMutableTarget,
): Promise<{ schema: string; table: string }> {
  try {
    return await validateTableExists(adapter, state.effectiveTable);
  } catch (err: unknown) {
    const parsedTbl = parseDottedConcatTable(state.effectiveTable);
    const firstCol = state.effectiveColumns[0];
    if (parsedTbl.schema === undefined && firstCol !== undefined) {
      return resolveNoSchemaFirstColConcat(adapter, state, firstCol, err);
    }
    if (parsedTbl.schema !== undefined && parsedTbl.schema !== "") {
      return resolveWithSchemaPrefixConcat(
        adapter,
        state,
        { schema: parsedTbl.schema, table: parsedTbl.table },
        err,
      );
    }
    throw err;
  }
}

export async function resolveConcatTargetAndCols(
  adapter: SqliteAdapter,
  params: unknown,
  input: { table: string; columns: string[]; schema?: string | undefined },
  state: ConcatMutableTarget,
  isCodeMode: boolean,
): Promise<{
  tableCheck: { schema: string; table: string };
  resolvedCols: string[];
}> {
  if (!isCodeMode) {
    const resolved = await resolveDirectConcatTarget(adapter, params, input);
    state.effectiveTable = resolved.table;
    state.effectiveColumns = resolved.columns;
    return { tableCheck: resolved.tableCheck, resolvedCols: resolved.resolvedCols };
  }

  let tableCheck = await resolveTextSchemaTarget(
    adapter,
    input.schema,
    input.schema !== undefined
      ? () => validateTableExists(adapter, state.effectiveTable)
      : () => resolveUnscopedConcatTable(adapter, state),
  );
  try {
    const resolvedCols = await validateColumnsExist(
      adapter,
      state.effectiveTable,
      state.effectiveColumns,
    );
    return { tableCheck, resolvedCols };
  } catch (colErr: unknown) {
    const parsedTbl = parseTableReference(state.effectiveTable);
    const firstCol = state.effectiveColumns[0];
    if (
      parsedTbl.schema !== undefined ||
      firstCol === undefined ||
      state.effectiveColumns.length < 2
    ) {
      throw colErr;
    }
    try {
      const cleanFirstCol = unquoteIdentifier(firstCol.trim());
      const dbList = await adapter.executeReadQuery(
        "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
        [cleanFirstCol],
      );
      if ((dbList.rows ?? []).length === 0) {
        throw colErr;
      }
      const swappedTable = buildAttachedCandidateTable(
        cleanFirstCol,
        unquoteIdentifier(state.effectiveTable.trim()),
      );
      tableCheck = await validateTableExists(adapter, swappedTable);
      const resolvedCols = await validateColumnsExist(
        adapter,
        swappedTable,
        state.effectiveColumns.slice(1),
      );
      state.effectiveTable = swappedTable;
      state.effectiveColumns = state.effectiveColumns.slice(1);
      return { tableCheck, resolvedCols };
    } catch {
      throw colErr;
    }
  }
}

const UTF8_DECODER = new TextDecoder();

function formatConcatCellValue(val: unknown): string | undefined {
  if (val === null || val === undefined) {
    return undefined;
  }
  let strVal: string;
  if (typeof val === "string") {
    strVal = val;
  } else if (
    val instanceof Uint8Array ||
    (typeof Buffer !== "undefined" && Buffer.isBuffer(val))
  ) {
    const slice = val.length > 300000 ? val.subarray(0, 300000) : val;
    strVal = UTF8_DECODER.decode(slice);
  } else if (typeof val === "object") {
    try {
      strVal = stringifyWithBigInt(val, 2);
    } catch {
      strVal = "[unserializable]";
    }
  } else {
    strVal =
      typeof val === "number" || typeof val === "boolean"
        ? String(val)
        : typeof val === "bigint"
          ? val.toString()
          : "";
  }
  return strVal.length > 10000 ? truncateSurrogateSafe(strVal, 10000) : strVal;
}

export function buildConcatOutputRows(
  rows: Record<string, unknown>[],
  colInfo: { colName: string; colAlias: string }[],
  separator: string,
): { rowid: number | string; value: string }[] {
  return rows.map((r, i) => {
    const parts: string[] = [];
    for (const c of colInfo) {
      const val = r[c.colAlias] !== undefined ? r[c.colAlias] : r[c.colName];
      const formatted = formatConcatCellValue(val);
      if (formatted !== undefined) {
        parts.push(formatted);
      }
    }
    const joined = parts.join(separator);
    const finalVal =
      joined.length > 10000 ? truncateSurrogateSafe(joined, 10000) : joined;
    return { rowid: extractRowId(r, i), value: finalVal };
  });
}
