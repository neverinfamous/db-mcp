/**
 * Vector Metadata Target Resolution
 *
 * Resolve table and vector column targets for count, stats, and dimensions tools,
 * handling literal dotted identifiers and positional schema/table/column swaps.
 */

import {
  resolveVectorTableTarget,
  resolveVectorColumn,
} from "./storage.js";
import {
  getAttachedDatabaseNames,
  extractDottedCandidatePairs,
  resolveUnqualifiedVectorMetadataTarget,
} from "./metadata-target-unqualified.js";
import {
  hasMetadataPragmaRows,
  resolveDottedSchemaMetadataFallback,
  stepSwappedColDottedPairs,
  type MetadataTargetState,
} from "./metadata-target-dotted.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";

async function resolveAttachedSchemaSwappedTarget(
  adapter: SqliteAdapter,
  state: MetadataTargetState,
  vectorColumnInput: string,
  defaultColWhenSwapped: string | undefined,
): Promise<void> {
  const dbNames = await getAttachedDatabaseNames(adapter);
  const matchedSchema = dbNames.find(
    (n) => n.toLowerCase() === state.resolvedTable.table.toLowerCase(),
  );
  if (matchedSchema === undefined) {
    return;
  }
  const candidateTable = unquoteIdentifier(vectorColumnInput.trim());
  const altPragma = await adapter.executeReadQuery(
    `PRAGMA ${quoteSingleIdentifier(matchedSchema)}.table_xinfo(${quoteSingleIdentifier(candidateTable)})`,
  );
  if (altPragma.rows && altPragma.rows.length > 0) {
    state.resolvedTable = {
      safeTable: `${quoteSingleIdentifier(matchedSchema)}.${quoteSingleIdentifier(candidateTable)}`,
      schema: matchedSchema,
      table: candidateTable,
    };
    state.pragmaResult = altPragma;
    state.rawVectorCol = defaultColWhenSwapped;
    state.vc =
      defaultColWhenSwapped !== undefined
        ? quoteSingleIdentifier(defaultColWhenSwapped)
        : undefined;
    return;
  }
  if (vectorColumnInput.includes(".")) {
    const unquotedColFull = unquoteIdentifier(vectorColumnInput.trim());
    const candidatePairs = extractDottedCandidatePairs(unquotedColFull);
    await stepSwappedColDottedPairs(
      adapter,
      state,
      matchedSchema,
      candidatePairs,
      0,
    );
  }
}

async function resolveSwappedColumnAsSchemaFallback(
  adapter: SqliteAdapter,
  state: MetadataTargetState,
  defaultColWhenSwapped: string | undefined,
): Promise<void> {
  const rows = state.pragmaResult?.rows;
  if (!rows) return;
  const colExists = rows.some(
    (r: unknown) =>
      typeof r === "object" &&
      r !== null &&
      "name" in r &&
      typeof r.name === "string" &&
      r.name.toLowerCase() === state.rawVectorCol?.toLowerCase(),
  );
  if (colExists) return;

  const dbNames = await getAttachedDatabaseNames(adapter);
  const matchedSchema = dbNames.find(
    (n) => n.toLowerCase() === state.rawVectorCol?.toLowerCase(),
  );
  if (matchedSchema === undefined) return;

  const altPragma = await adapter.executeReadQuery(
    `PRAGMA ${quoteSingleIdentifier(matchedSchema)}.table_xinfo(${quoteSingleIdentifier(state.resolvedTable.table)})`,
  );
  if (altPragma.rows && altPragma.rows.length > 0) {
    state.resolvedTable = {
      safeTable: `${quoteSingleIdentifier(matchedSchema)}.${quoteSingleIdentifier(state.resolvedTable.table)}`,
      schema: matchedSchema,
      table: state.resolvedTable.table,
    };
    state.pragmaResult = altPragma;
    state.rawVectorCol = defaultColWhenSwapped;
    state.vc =
      defaultColWhenSwapped !== undefined
        ? quoteSingleIdentifier(defaultColWhenSwapped)
        : undefined;
  }
}

async function loadInitialMetadataPragmaState(
  adapter: SqliteAdapter,
  tableInput: string,
  vectorColumnInput: string,
  isCodeMode: boolean,
): Promise<MetadataTargetState> {
  const resolvedTable = await resolveVectorTableTarget(
    adapter,
    tableInput,
    isCodeMode,
  );
  const initialVc = await resolveVectorColumn(
    adapter,
    resolvedTable,
    vectorColumnInput,
  );
  const state: MetadataTargetState = {
    resolvedTable,
    vc: initialVc,
    rawVectorCol: unquoteIdentifier(initialVc),
    pragmaResult: undefined,
  };
  const schemaPrefix = resolvedTable.schema
    ? `${quoteSingleIdentifier(resolvedTable.schema)}.`
    : "";
  try {
    state.pragmaResult = await adapter.executeReadQuery(
      `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(resolvedTable.table)})`,
    );
  } catch {
    // Fall through to fallback resolution below
  }
  return state;
}

async function applyMetadataDottedFallbackIfNeeded(
  adapter: SqliteAdapter,
  state: MetadataTargetState,
  vectorColumnInput: string,
  defaultColWhenSwapped: string | undefined,
): Promise<void> {
  if (
    hasMetadataPragmaRows(state) ||
    (state.resolvedTable.schema === undefined &&
      !state.resolvedTable.table.includes("."))
  ) {
    return;
  }
  let originalSchema = state.resolvedTable.schema;
  let originalTable = state.resolvedTable.table;
  if (originalSchema === undefined && originalTable.includes(".")) {
    const splitOuter = parseTableReference(originalTable);
    if (
      splitOuter.schema !== undefined &&
      splitOuter.schema.trim() !== "" &&
      splitOuter.table.trim() !== ""
    ) {
      originalSchema = splitOuter.schema;
      originalTable = splitOuter.table;
    }
  }
  if (originalSchema === undefined) {
    return;
  }
  try {
    await resolveDottedSchemaMetadataFallback(
      adapter,
      state,
      originalSchema,
      originalTable,
      vectorColumnInput,
      defaultColWhenSwapped,
    );
  } catch {
    // Fall through to let downstream query report TABLE_NOT_FOUND
  }
}

export async function resolveVectorMetadataTarget(
  adapter: SqliteAdapter,
  tableInput: string,
  vectorColumnInput: string | undefined,
  defaultColWhenSwapped: string | undefined,
  isCodeMode = false,
): Promise<{
  resolvedTable: { safeTable: string; schema?: string; table: string };
  vectorColumn: string | undefined;
  rawVectorCol: string | undefined;
  pragmaRows: Record<string, unknown>[] | undefined;
}> {
  if (vectorColumnInput === undefined) {
    const resolvedTable = await resolveVectorTableTarget(
      adapter,
      tableInput,
      isCodeMode,
    );
    return resolveUnqualifiedVectorMetadataTarget(
      adapter,
      resolvedTable,
      isCodeMode,
    );
  }

  const state = await loadInitialMetadataPragmaState(
    adapter,
    tableInput,
    vectorColumnInput,
    isCodeMode,
  );

  if (isCodeMode) {
    await applyMetadataDottedFallbackIfNeeded(
      adapter,
      state,
      vectorColumnInput,
      defaultColWhenSwapped,
    );
  }

  if (
    isCodeMode &&
    !hasMetadataPragmaRows(state) &&
    state.resolvedTable.schema === undefined
  ) {
    try {
      await resolveAttachedSchemaSwappedTarget(
        adapter,
        state,
        vectorColumnInput,
        defaultColWhenSwapped,
      );
    } catch {
      // Fall through to standard TABLE_NOT_FOUND
    }
  } else if (
    isCodeMode &&
    hasMetadataPragmaRows(state) &&
    (state.resolvedTable.schema === undefined ||
      state.resolvedTable.table.includes("."))
  ) {
    try {
      await resolveSwappedColumnAsSchemaFallback(
        adapter,
        state,
        defaultColWhenSwapped,
      );
    } catch {
      // Fall through to standard COLUMN_NOT_FOUND
    }
  }

  return {
    resolvedTable: state.resolvedTable,
    vectorColumn: state.vc,
    rawVectorCol: state.rawVectorCol,
    pragmaRows: state.pragmaResult?.rows,
  };
}
