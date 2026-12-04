/**
 * Vector Metadata Target Dotted Fallback Helpers
 *
 * Extracted dotted table/schema/column resolution passes and attached-DB
 * swapped-argument steppers for `resolveVectorMetadataTarget`.
 */

import { resolveVectorColumn } from "./storage.js";
import {
  loadExistingTableCatalog,
  type ExistingTableCatalog,
} from "../core/convenience-dotted-helpers.js";
import {
  catalogHasSchemaTable,
  getAttachedDatabaseNames,
  extractDottedCandidatePairs,
} from "./metadata-target-unqualified.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";

type AdapterReadQueryFn = SqliteAdapter["executeReadQuery"];

export interface MetadataTargetState {
  resolvedTable: { safeTable: string; schema?: string; table: string };
  vc: string | undefined;
  rawVectorCol: string | undefined;
  pragmaResult: Awaited<ReturnType<AdapterReadQueryFn>> | undefined;
}

export function hasMetadataPragmaRows(state: MetadataTargetState): boolean {
  return Boolean(state.pragmaResult?.rows && state.pragmaResult.rows.length > 0);
}

async function applyResolvedTableAndCol(
  adapter: SqliteAdapter,
  state: MetadataTargetState,
  schema: string,
  table: string,
  pragmaResult: Awaited<ReturnType<AdapterReadQueryFn>>,
  colToResolve: string,
): Promise<void> {
  state.resolvedTable = {
    safeTable: `${quoteSingleIdentifier(schema)}.${quoteSingleIdentifier(table)}`,
    schema,
    table,
  };
  state.pragmaResult = pragmaResult;
  const vc = await resolveVectorColumn(adapter, state.resolvedTable, colToResolve);
  state.vc = vc;
  state.rawVectorCol = unquoteIdentifier(vc);
}

async function stepMatchRightSchemaPair(
  adapter: SqliteAdapter,
  state: MetadataTargetState,
  allPairs: readonly [string, string][],
  dbNames: readonly string[],
  catalog: ExistingTableCatalog,
  vectorColumnInput: string,
  idx: number,
): Promise<boolean> {
  const candidates = allPairs
    .slice(idx)
    .map(([candTbl, candRight]) => {
      const matchedSchema = dbNames.find(
        (n) => n.toLowerCase() === candRight.toLowerCase(),
      );
      return matchedSchema !== undefined &&
        catalogHasSchemaTable(catalog, matchedSchema, candTbl)
        ? { matchedSchema, candTbl }
        : null;
    })
    .filter((item): item is { matchedSchema: string; candTbl: string } => item !== null);
  if (candidates.length === 0) return false;
  return candidates.reduce<Promise<boolean>>(async (foundPromise, { matchedSchema, candTbl }) => {
    if (await foundPromise) return true;
    const altPragma = await adapter.executeReadQuery(
      `PRAGMA ${quoteSingleIdentifier(matchedSchema)}.table_xinfo(${quoteSingleIdentifier(candTbl)})`,
    );
    if (altPragma.rows && altPragma.rows.length > 0) {
      await applyResolvedTableAndCol(
        adapter,
        state,
        matchedSchema,
        candTbl,
        altPragma,
        vectorColumnInput,
      );
      return true;
    }
    return false;
  }, Promise.resolve(false));
}

async function stepMatchFixedSchemaPairs(
  adapter: SqliteAdapter,
  state: MetadataTargetState,
  schema: string,
  pairs: readonly [string, string][],
  catalog: ExistingTableCatalog,
  resolveColInput: (candCol: string) => string,
  idx: number,
): Promise<boolean> {
  const candidates = pairs
    .slice(idx)
    .filter(([candTbl]) => catalogHasSchemaTable(catalog, schema, candTbl));
  if (candidates.length === 0) return false;
  return candidates.reduce<Promise<boolean>>(async (foundPromise, [candTbl, candCol]) => {
    if (await foundPromise) return true;
    const altPragma = await adapter.executeReadQuery(
      `PRAGMA ${quoteSingleIdentifier(schema)}.table_xinfo(${quoteSingleIdentifier(candTbl)})`,
    );
    if (altPragma.rows && altPragma.rows.length > 0) {
      await applyResolvedTableAndCol(
        adapter,
        state,
        schema,
        candTbl,
        altPragma,
        resolveColInput(candCol),
      );
      return true;
    }
    return false;
  }, Promise.resolve(false));
}

interface UnqualifiedDottedCheck {
  candTbl: string;
  candCol: string;
  foundDb: string;
}

async function stepUnqualifiedDottedChecks(
  adapter: SqliteAdapter,
  state: MetadataTargetState,
  checks: readonly UnqualifiedDottedCheck[],
  vectorColumnInput: string,
  defaultColWhenSwapped: string | undefined,
  idx: number,
): Promise<boolean> {
  if (idx >= checks.length) return false;
  const item = checks[idx];
  if (!item) return false;
  const altPragma = await adapter.executeReadQuery(
    `PRAGMA ${quoteSingleIdentifier(item.foundDb)}.table_xinfo(${quoteSingleIdentifier(item.candTbl)})`,
  );
  if (altPragma.rows && altPragma.rows.length > 0) {
    const colToResolve =
      defaultColWhenSwapped === undefined ||
      state.rawVectorCol?.toLowerCase() === defaultColWhenSwapped.toLowerCase()
        ? item.candCol
        : vectorColumnInput;
    await applyResolvedTableAndCol(
      adapter,
      state,
      item.foundDb,
      item.candTbl,
      altPragma,
      colToResolve,
    );
    return true;
  }
  return stepUnqualifiedDottedChecks(
    adapter,
    state,
    checks,
    vectorColumnInput,
    defaultColWhenSwapped,
    idx + 1,
  );
}

function buildUnqualifiedSchemaChecks(
  allPairs: readonly [string, string][],
  dbNames: readonly string[],
  catalog: ExistingTableCatalog,
): UnqualifiedDottedCheck[] {
  const searchSchemas = [
    "temp",
    "main",
    ...dbNames.filter(
      (n) => n.toLowerCase() !== "temp" && n.toLowerCase() !== "main",
    ),
  ];
  const validDbs = searchSchemas
    .map((s) => dbNames.find((n) => n.toLowerCase() === s.toLowerCase()))
    .filter((n): n is string => n !== undefined);
  const checks: UnqualifiedDottedCheck[] = [];
  for (const [candTbl, candCol] of allPairs) {
    for (const foundDb of validDbs) {
      if (catalogHasSchemaTable(catalog, foundDb, candTbl)) {
        checks.push({ candTbl, candCol, foundDb });
      }
    }
  }
  return checks;
}

export async function resolveDottedSchemaMetadataFallback(
  adapter: SqliteAdapter,
  state: MetadataTargetState,
  originalSchema: string,
  originalTable: string,
  vectorColumnInput: string,
  defaultColWhenSwapped: string | undefined,
): Promise<void> {
  const fullDotted = `${originalSchema}.${originalTable}`;
  const allPairs = extractDottedCandidatePairs(fullDotted);
  const [dbNames, catalog] = await Promise.all([
    getAttachedDatabaseNames(adapter),
    loadExistingTableCatalog(adapter),
  ]);
  const schemaFromResolved = dbNames.find(
    (n) => n.toLowerCase() === originalSchema.toLowerCase(),
  );
  const schemaFromVecCol =
    state.rawVectorCol !== undefined
      ? dbNames.find(
          (n) => n.toLowerCase() === state.rawVectorCol?.toLowerCase(),
        )
      : undefined;

  if (
    await stepMatchRightSchemaPair(
      adapter,
      state,
      allPairs,
      dbNames,
      catalog,
      vectorColumnInput,
      0,
    )
  ) {
    return;
  }

  if (schemaFromVecCol !== undefined) {
    const matched = await stepMatchFixedSchemaPairs(
      adapter,
      state,
      schemaFromVecCol,
      allPairs,
      catalog,
      (candCol) => candCol,
      0,
    );
    if (matched) return;
  }

  if (schemaFromResolved !== undefined && originalTable.includes(".")) {
    const candidatePairs = extractDottedCandidatePairs(originalTable);
    const matched = await stepMatchFixedSchemaPairs(
      adapter,
      state,
      schemaFromResolved,
      candidatePairs,
      catalog,
      (candCol) =>
        defaultColWhenSwapped === undefined ||
        state.rawVectorCol?.toLowerCase() ===
          defaultColWhenSwapped.toLowerCase()
          ? candCol
          : vectorColumnInput,
      0,
    );
    if (matched) return;
  }

  if (schemaFromResolved === undefined) {
    await stepUnqualifiedDottedChecks(
      adapter,
      state,
      buildUnqualifiedSchemaChecks(allPairs, dbNames, catalog),
      vectorColumnInput,
      defaultColWhenSwapped,
      0,
    );
  }
}

export async function stepSwappedColDottedPairs(
  adapter: SqliteAdapter,
  state: MetadataTargetState,
  matchedSchema: string,
  candidatePairs: readonly [string, string][],
  idx: number,
): Promise<boolean> {
  if (idx >= candidatePairs.length) return false;
  const catalog = await loadExistingTableCatalog(adapter);
  return stepMatchFixedSchemaPairs(
    adapter,
    state,
    matchedSchema,
    candidatePairs,
    catalog,
    (candCol) => candCol,
    idx,
  );
}
