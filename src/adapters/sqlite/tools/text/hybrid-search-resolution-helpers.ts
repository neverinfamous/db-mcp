/**
 * Hybrid Search Resolution Helpers
 *
 * Extracted helpers for attached-DB disambiguation, positional parameter swap
 * detection, and vector/FTS column validation in sqlite_hybrid_search.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import type { HybridSearchInput } from "../../schemas/text.js";
import {
  buildAttachedCandidateTable,
  formatRegexTable,
  getTableColumnSet,
  resolveBareColumnName,
  validateColumnExists,
  validateTableExists,
} from "./helpers.js";
import { verifyFts5Table } from "./fts-utils.js";
import { findFirstExistingTable } from "./advanced-search-resolution-helpers.js";

export interface HybridTableCheck {
  schema: string;
  table: string;
}

export interface HybridResolutionState {
  input: HybridSearchInput;
  rawVectorCol: string | undefined;
  rawQuery: string;
  rawFtsTable: string | undefined;
  hasVector: boolean;
  isPositionalVectorCol: boolean;
  mergedSchemaTableFromVecCol: boolean;
}

function parseEffectiveHybridTableRef(rawTable: string): {
  schema?: string;
  table: string;
} {
  let parsed = parseTableReference(rawTable);
  const trimmed = rawTable.trim();
  if (parsed.schema === undefined && unquoteIdentifier(trimmed) !== trimmed) {
    const inner = parseTableReference(unquoteIdentifier(trimmed));
    if (inner.schema !== undefined && inner.schema !== "") {
      parsed = inner;
    }
  }
  return parsed;
}

async function resolveHybridDottedTable(
  adapter: SqliteAdapter,
  state: HybridResolutionState,
  parsedTbl: { schema: string; table: string },
  err: unknown,
): Promise<HybridTableCheck> {
  const dbList = await adapter.executeReadQuery(
    "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
    [parsedTbl.table],
  );
  if ((dbList.rows ?? []).length > 0) {
    const swappedTable = buildAttachedCandidateTable(
      parsedTbl.table,
      parsedTbl.schema,
    );
    const swappedCheck = await validateTableExists(adapter, swappedTable);
    state.input.table = swappedTable;
    return swappedCheck;
  }
  if (state.input.schema !== undefined) {
    throw err;
  }
  const innerParsed = parsedTbl.table.includes(".")
    ? parseTableReference(parsedTbl.table)
    : undefined;
  const cleanVecColSchema =
    state.rawVectorCol !== undefined
      ? unquoteIdentifier(state.rawVectorCol.trim())
      : "";
  const dbListVecCol =
    innerParsed === undefined && cleanVecColSchema !== ""
      ? await adapter.executeReadQuery(
          "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
          [cleanVecColSchema],
        )
      : { rows: [] };
  const isVecColAttachedSchema = (dbListVecCol.rows ?? []).length > 0;
  const innerSchema =
    innerParsed?.schema !== undefined && innerParsed.schema !== ""
      ? innerParsed.schema
      : undefined;
  const candidateTableRef =
    innerParsed !== undefined && innerSchema !== undefined
      ? buildAttachedCandidateTable(parsedTbl.schema, innerSchema)
      : isVecColAttachedSchema
        ? buildAttachedCandidateTable(cleanVecColSchema, parsedTbl.schema)
        : parsedTbl.schema;
  const candidateColName =
    innerParsed !== undefined && innerSchema !== undefined
      ? innerParsed.table
      : parsedTbl.table;
  const candidateTblCheck = await validateTableExists(adapter, candidateTableRef);
  const candidateCols = await getTableColumnSet(adapter, candidateTblCheck);
  if (!candidateCols.has(candidateColName.toLowerCase())) {
    throw err;
  }
  state.input.table = candidateTableRef;
  if (
    !isVecColAttachedSchema &&
    state.rawVectorCol !== undefined &&
    state.rawQuery.trim() === ""
  ) {
    state.rawQuery = state.rawVectorCol.replaceAll("\x00", "");
  }
  state.rawVectorCol = candidateColName;
  return candidateTblCheck;
}

async function resolveHybridVecColFallback(
  adapter: SqliteAdapter,
  state: HybridResolutionState,
  err: unknown,
): Promise<HybridTableCheck> {
  const rawVecCol = state.rawVectorCol;
  if (rawVecCol === undefined) {
    throw err;
  }
  if (rawVecCol.includes(".")) {
    const parsedCol = parseTableReference(rawVecCol);
    if (parsedCol.schema !== undefined && parsedCol.table !== "") {
      try {
        const candidateTable = buildAttachedCandidateTable(
          state.input.table,
          parsedCol.schema,
        );
        const check = await validateTableExists(adapter, candidateTable);
        state.input.table = candidateTable;
        state.rawVectorCol = parsedCol.table;
        return check;
      } catch {
        // Fall through to schema + table candidate check
      }
    }
  }
  const match = await findFirstExistingTable(adapter, [
    buildAttachedCandidateTable(state.input.table, rawVecCol),
    buildAttachedCandidateTable(rawVecCol, state.input.table),
  ]);
  if (match === undefined) {
    throw err;
  }
  state.input.table =
    match.tableCheck.schema !== ""
      ? buildAttachedCandidateTable(match.tableCheck.schema, match.tableCheck.table)
      : match.candidateTable;
  state.mergedSchemaTableFromVecCol = true;
  return match.tableCheck;
}

export async function resolveHybridTableFallback(
  adapter: SqliteAdapter,
  state: HybridResolutionState,
): Promise<HybridTableCheck> {
  try {
    return await validateTableExists(adapter, state.input.table);
  } catch (err: unknown) {
    const parsedTbl = parseEffectiveHybridTableRef(state.input.table);
    if (parsedTbl.schema !== undefined && parsedTbl.schema !== "") {
      try {
        return await resolveHybridDottedTable(
          adapter,
          state,
          { schema: parsedTbl.schema, table: parsedTbl.table },
          err,
        );
      } catch {
        throw err;
      }
    }
    if (state.input.schema !== undefined) {
      throw err;
    }
    if (state.rawVectorCol !== undefined) {
      return resolveHybridVecColFallback(adapter, state, err);
    }
    if (state.rawQuery !== "") {
      const match = await findFirstExistingTable(adapter, [
        buildAttachedCandidateTable(state.input.table, state.rawQuery),
        buildAttachedCandidateTable(state.rawQuery, state.input.table),
      ]);
      if (match !== undefined) {
        state.input.table =
          match.tableCheck.schema !== ""
            ? buildAttachedCandidateTable(
                match.tableCheck.schema,
                match.tableCheck.table,
              )
            : match.candidateTable;
        state.rawQuery = "";
        return match.tableCheck;
      }
    }
    throw err;
  }
}

export async function resolveAttachedVecColSchemaSwap(
  adapter: SqliteAdapter,
  state: HybridResolutionState,
  initialCheck: HybridTableCheck,
  initialTable: string,
  initialValidCols: Set<string>,
): Promise<{
  tableCheck: HybridTableCheck;
  table: string;
  validColumns: Set<string>;
}> {
  const result = {
    tableCheck: initialCheck,
    table: initialTable,
    validColumns: initialValidCols,
  };
  if (
    state.input.schema !== undefined ||
    state.mergedSchemaTableFromVecCol ||
    state.rawVectorCol === undefined ||
    parseTableReference(state.input.table).schema !== undefined
  ) {
    return result;
  }
  const resolvedBareVec = resolveBareColumnName(
    state.rawVectorCol,
    result.tableCheck.table,
    result.validColumns,
    result.tableCheck.schema,
  );
  if (result.validColumns.has(resolvedBareVec.toLowerCase())) {
    return result;
  }
  const cleanVecSchema = unquoteIdentifier(state.rawVectorCol.trim());
  if (cleanVecSchema.toLowerCase() === result.tableCheck.schema.toLowerCase()) {
    state.input.table = buildAttachedCandidateTable(
      result.tableCheck.schema,
      result.tableCheck.table,
    );
    result.table = formatRegexTable(state.input.table, result.tableCheck);
    state.mergedSchemaTableFromVecCol = true;
    return result;
  }
  if (cleanVecSchema === "") {
    return result;
  }
  try {
    const dbListVec = await adapter.executeReadQuery(
      "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
      [cleanVecSchema],
    );
    if ((dbListVec.rows ?? []).length > 0) {
      const candidateTbl = buildAttachedCandidateTable(
        cleanVecSchema,
        result.tableCheck.table,
      );
      result.tableCheck = await validateTableExists(adapter, candidateTbl);
      state.input.table = candidateTbl;
      result.table = formatRegexTable(state.input.table, result.tableCheck);
      result.validColumns = await getTableColumnSet(adapter, result.tableCheck);
      state.mergedSchemaTableFromVecCol = true;
    }
  } catch {
    // Keep original tableCheck
  }
  return result;
}

export function applyMergedSchemaVecColShift(
  state: HybridResolutionState,
  tableCheck: HybridTableCheck,
  validColumns: Set<string>,
): void {
  if (!state.mergedSchemaTableFromVecCol) {
    return;
  }
  const isQueryValidCol =
    state.rawQuery.trim() !== "" &&
    validColumns.has(
      resolveBareColumnName(
        state.rawQuery,
        tableCheck.table,
        validColumns,
        tableCheck.schema,
      ).toLowerCase(),
    );
  if (state.rawFtsTable !== undefined) {
    if (isQueryValidCol) {
      state.rawVectorCol = state.rawQuery;
      state.rawQuery = state.rawFtsTable.replaceAll("\x00", "");
      state.rawFtsTable = undefined;
    } else {
      state.rawVectorCol = undefined;
    }
    return;
  }
  if (state.hasVector && isQueryValidCol) {
    state.rawVectorCol = state.rawQuery;
    state.rawQuery = "";
    return;
  }
  state.rawVectorCol = undefined;
}

export async function resolvePositionalVecColOrFtsSwap(
  adapter: SqliteAdapter,
  state: HybridResolutionState,
  tableCheck: HybridTableCheck,
  validColumns: Set<string>,
): Promise<void> {
  if (!state.isPositionalVectorCol || state.rawVectorCol === undefined) {
    return;
  }
  const candidateCol = resolveBareColumnName(
    state.rawVectorCol,
    tableCheck.table,
    validColumns,
    tableCheck.schema,
  );
  if (
    validColumns.has(candidateCol.toLowerCase()) ||
    state.rawQuery.trim() === ""
  ) {
    return;
  }
  const swapCandidate = resolveBareColumnName(
    state.rawQuery,
    tableCheck.table,
    validColumns,
    tableCheck.schema,
  );
  if (validColumns.has(swapCandidate.toLowerCase())) {
    const prevVectorCol = state.rawVectorCol;
    state.rawVectorCol = state.rawQuery;
    state.rawQuery = prevVectorCol.replaceAll("\x00", "");
    return;
  }
  if (!state.hasVector && state.rawFtsTable === undefined) {
    try {
      const ftsCandidateCheck = await validateTableExists(
        adapter,
        state.rawQuery,
      );
      await verifyFts5Table(adapter, state.rawQuery, ftsCandidateCheck);
      state.rawFtsTable = state.rawQuery;
      state.rawQuery = state.rawVectorCol.replaceAll("\x00", "");
      state.rawVectorCol = undefined;
    } catch {
      // Keep original assignment so validateColumnExists reports COLUMN_NOT_FOUND
    }
  }
}

export async function resolveEffectiveVectorColumn(
  adapter: SqliteAdapter,
  state: HybridResolutionState,
  tableCheck: HybridTableCheck,
  validColumns: Set<string>,
): Promise<string | undefined> {
  const defaultVecCol = validColumns.has("embedding")
    ? "embedding"
    : validColumns.has("vector")
      ? "vector"
      : validColumns.has("vec")
        ? "vec"
        : undefined;

  if (state.rawVectorCol !== undefined) {
    if (
      state.isPositionalVectorCol &&
      state.hasVector &&
      state.rawQuery.trim() === "" &&
      !validColumns.has(
        resolveBareColumnName(
          state.rawVectorCol,
          tableCheck.table,
          validColumns,
          tableCheck.schema,
        ).toLowerCase(),
      ) &&
      defaultVecCol !== undefined
    ) {
      state.rawQuery = state.rawVectorCol.replaceAll("\x00", "");
      state.rawVectorCol = defaultVecCol;
    }
    return validateColumnExists(adapter, state.input.table, state.rawVectorCol);
  }
  if (state.hasVector && defaultVecCol !== undefined) {
    state.rawVectorCol = defaultVecCol;
    return defaultVecCol;
  }
  return undefined;
}
