/**
 * SQLite Anomaly Target Input Resolution Helpers
 *
 * Validates and resolves target tables (including Code Mode attached-DB and
 * dotted table.column positional fallback) for sqlite_detect_query_anomalies.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ErrorResponse } from "../../../../utils/errors/index.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { splitDottedTableColumn } from "../stats/helpers.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { getAttachedDatabaseNames } from "../admin/helpers.js";
import {
  checkTableExistsInSchema,
  resolveValidatedSchemaAndTable,
} from "./indexes.js";

export interface AnomalyTargetResolution {
  error?: ErrorResponse;
  effectiveTable: string;
  effectiveColumn: string | undefined;
  resolvedTarget?: { safeTable: string; schema: string; table: string };
}

function splitDottedTable(ref: string): { table: string; column: string } | null {
  const rawUnq = unquoteIdentifier(ref);
  return (
    splitDottedTableColumn(ref) ??
    (rawUnq !== ref.trim() ? splitDottedTableColumn(rawUnq) : null)
  );
}

async function resolveExplicitSchemaTarget(
  adapter: SqliteAdapter,
  schemaInput: string,
  tableInput: string,
  columnInput: string | undefined,
  isCodeMode: boolean,
): Promise<AnomalyTargetResolution> {
  let effectiveTable = tableInput;
  let effectiveColumn = columnInput;
  let validatedSchema: string;
  let matchedTable: string | undefined;

  try {
    const res = await resolveValidatedSchemaAndTable(
      adapter,
      schemaInput,
      effectiveTable,
      isCodeMode,
    );
    validatedSchema = res.validatedSchema;
    matchedTable = res.matchedTable;
  } catch (err: unknown) {
    if (!isCodeMode) throw err;
    const split = splitDottedTable(effectiveTable);
    if (split === null) throw err;
    try {
      const splitRes = await resolveValidatedSchemaAndTable(
        adapter,
        schemaInput,
        split.table,
        isCodeMode,
      );
      validatedSchema = splitRes.validatedSchema;
      matchedTable = splitRes.matchedTable;
      effectiveTable = split.table;
      effectiveColumn =
        effectiveColumn !== undefined
          ? `${split.column},${effectiveColumn}`
          : split.column;
    } catch {
      throw err;
    }
  }

  const resolvedTable = matchedTable ?? unquoteIdentifier(effectiveTable);
  const safeTable = `${quoteSingleIdentifier(validatedSchema)}.${quoteSingleIdentifier(resolvedTable)}`;
  return {
    effectiveTable: safeTable,
    effectiveColumn,
    resolvedTarget: {
      safeTable,
      schema: validatedSchema,
      table: resolvedTable,
    },
  };
}

async function tryMatchAttachedDbPair(
  adapter: SqliteAdapter,
  matchedDb: string,
  effectiveColumn: string,
): Promise<{
  effectiveTable: string;
  effectiveColumn: string | undefined;
} | null> {
  const candidateTable = `${quoteSingleIdentifier(matchedDb)}.${quoteSingleIdentifier(unquoteIdentifier(effectiveColumn))}`;
  if ((await validateConvenienceTableExists(adapter, candidateTable)) === null) {
    return { effectiveTable: candidateTable, effectiveColumn: undefined };
  }
  const splitCol = splitDottedTable(effectiveColumn);
  if (splitCol === null) return null;

  const candTbl2 = `${quoteSingleIdentifier(matchedDb)}.${quoteSingleIdentifier(unquoteIdentifier(splitCol.table))}`;
  if ((await validateConvenienceTableExists(adapter, candTbl2)) === null) {
    return { effectiveTable: candTbl2, effectiveColumn: splitCol.column };
  }
  return null;
}

async function tryMatchSwappedDbPair(
  adapter: SqliteAdapter,
  effectiveTable: string,
  effectiveColumn: string,
  rawTableUnquoted: string,
  dbNames: string[],
): Promise<{
  effectiveTable: string;
  effectiveColumn: string | undefined;
} | null> {
  const rawColUnquoted = unquoteIdentifier(effectiveColumn).trim();
  const swappedDb = dbNames.find(
    (name) => name.toLowerCase() === rawColUnquoted.toLowerCase(),
  );
  if (swappedDb === undefined) return null;

  const candidateTable = `${quoteSingleIdentifier(swappedDb)}.${quoteSingleIdentifier(rawTableUnquoted)}`;
  if ((await validateConvenienceTableExists(adapter, candidateTable)) === null) {
    return { effectiveTable: candidateTable, effectiveColumn: undefined };
  }
  const splitTbl = splitDottedTable(effectiveTable);
  if (splitTbl === null) return null;

  const candTbl2 = `${quoteSingleIdentifier(swappedDb)}.${quoteSingleIdentifier(unquoteIdentifier(splitTbl.table))}`;
  if ((await validateConvenienceTableExists(adapter, candTbl2)) === null) {
    return { effectiveTable: candTbl2, effectiveColumn: splitTbl.column };
  }
  return null;
}

async function tryRecoverSwappedColumnAsDb(
  adapter: SqliteAdapter,
  rawTableUnquoted: string,
  effectiveColumn: string,
): Promise<AnomalyTargetResolution | null> {
  if (
    effectiveColumn.includes(".") ||
    effectiveColumn.includes(",") ||
    effectiveColumn.trim() === "*"
  ) {
    return null;
  }
  const rawColUnquoted = unquoteIdentifier(effectiveColumn).trim();
  const dbNames = await getAttachedDatabaseNames(adapter);
  const swappedDb = dbNames.find(
    (name) => name.toLowerCase() === rawColUnquoted.toLowerCase(),
  );
  if (swappedDb === undefined) return null;

  const matchedTbl = await checkTableExistsInSchema(
    adapter,
    swappedDb,
    rawTableUnquoted,
  );
  if (matchedTbl === undefined) return null;

  const colCheck = await adapter.executeReadQuery(
    `SELECT 1 FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?) AND hidden != 1 LIMIT 1`,
    [matchedTbl, swappedDb, rawColUnquoted],
  );
  if ((colCheck.rows ?? []).length > 0) return null;

  const safeTable = `${quoteSingleIdentifier(swappedDb)}.${quoteSingleIdentifier(matchedTbl)}`;
  return {
    effectiveTable: safeTable,
    effectiveColumn: undefined,
    resolvedTarget: { safeTable, schema: swappedDb, table: matchedTbl },
  };
}

async function throwIfMissingSchemaForTable(
  adapter: SqliteAdapter,
  rawTableUnquoted: string,
  effectiveColumn: string,
): Promise<void> {
  const colAsTable = unquoteIdentifier(effectiveColumn).trim();
  if (colAsTable === "") return;
  const existsAsTable =
    (await checkTableExistsInSchema(adapter, "main", colAsTable)) ??
    (await checkTableExistsInSchema(adapter, "temp", colAsTable));
  if (existsAsTable !== undefined) {
    await resolveValidatedSchemaAndTable(
      adapter,
      rawTableUnquoted.trim(),
      colAsTable,
      true,
    );
  }
}

async function tryRecoverCodeModeTableError(
  adapter: SqliteAdapter,
  effectiveTable: string,
  effectiveColumn: string | undefined,
  rawTableUnquoted: string,
  tableValidationErr: ErrorResponse,
): Promise<{
  effectiveTable: string;
  effectiveColumn: string | undefined;
  tableValidationErr: ErrorResponse | null;
}> {
  if (effectiveColumn !== undefined) {
    const dbNames = await getAttachedDatabaseNames(adapter);
    const matchedDb = !effectiveTable.trim().includes(".")
      ? dbNames.find(
          (name) => name.toLowerCase() === rawTableUnquoted.trim().toLowerCase(),
        )
      : undefined;
    const recovered =
      matchedDb !== undefined
        ? await tryMatchAttachedDbPair(adapter, matchedDb, effectiveColumn)
        : !effectiveColumn.includes(".") && !effectiveColumn.includes(",")
          ? await tryMatchSwappedDbPair(
              adapter,
              effectiveTable,
              effectiveColumn,
              rawTableUnquoted,
              dbNames,
            )
          : null;
    if (recovered !== null) {
      return {
        effectiveTable: recovered.effectiveTable,
        effectiveColumn: recovered.effectiveColumn,
        tableValidationErr: null,
      };
    }
    if (
      matchedDb === undefined &&
      !effectiveTable.trim().includes(".") &&
      !effectiveColumn.includes(".") &&
      !effectiveColumn.includes(",")
    ) {
      await throwIfMissingSchemaForTable(
        adapter,
        rawTableUnquoted,
        effectiveColumn,
      );
    }
  }
  return { effectiveTable, effectiveColumn, tableValidationErr };
}

async function tryRecoverDottedSplitOnError(
  adapter: SqliteAdapter,
  effectiveTable: string,
  effectiveColumn: string | undefined,
): Promise<{
  effectiveTable: string;
  effectiveColumn: string | undefined;
  resolved: boolean;
}> {
  const split = splitDottedTable(effectiveTable);
  if (
    split !== null &&
    (await validateConvenienceTableExists(adapter, split.table, true)) === null
  ) {
    return {
      effectiveTable: split.table,
      effectiveColumn:
        effectiveColumn !== undefined
          ? `${split.column},${effectiveColumn}`
          : split.column,
      resolved: true,
    };
  }
  return { effectiveTable, effectiveColumn, resolved: false };
}

/**
 * Validate and resolve the target table for detectQueryAnomalies, including
 * attached-DB (schema, table) positional fallback.
 */
export async function resolveAnomalyTargetInput(
  adapter: SqliteAdapter,
  tableInput: string,
  columnInput: string | undefined,
  schemaInput?: string,
  isCodeMode = false,
): Promise<AnomalyTargetResolution> {
  if (schemaInput !== undefined) {
    return await resolveExplicitSchemaTarget(
      adapter,
      schemaInput,
      tableInput,
      columnInput,
      isCodeMode,
    );
  }

  let effectiveTable = tableInput;
  let effectiveColumn = columnInput;
  const rawTableUnquoted = unquoteIdentifier(effectiveTable);
  if (rawTableUnquoted.trim() === "") quoteSingleIdentifier("");

  let tableValidationErr = await validateConvenienceTableExists(
    adapter,
    effectiveTable,
    isCodeMode,
  );
  if (isCodeMode && tableValidationErr !== null) {
    const recovered = await tryRecoverCodeModeTableError(
      adapter,
      effectiveTable,
      effectiveColumn,
      rawTableUnquoted,
      tableValidationErr,
    );
    effectiveTable = recovered.effectiveTable;
    effectiveColumn = recovered.effectiveColumn;
    tableValidationErr = recovered.tableValidationErr;
  }

  if (isCodeMode && tableValidationErr === null && effectiveColumn !== undefined) {
    const swapped = await tryRecoverSwappedColumnAsDb(
      adapter,
      rawTableUnquoted,
      effectiveColumn,
    );
    if (swapped !== null) return swapped;
  }

  if (
    tableValidationErr !== null &&
    rawTableUnquoted !== effectiveTable.trim() &&
    rawTableUnquoted.includes(".") &&
    !rawTableUnquoted.startsWith(".") &&
    (await validateConvenienceTableExists(adapter, rawTableUnquoted, isCodeMode)) ===
      null
  ) {
    effectiveTable = rawTableUnquoted;
    tableValidationErr = null;
  }

  if (isCodeMode && tableValidationErr !== null) {
    const dotted = await tryRecoverDottedSplitOnError(
      adapter,
      effectiveTable,
      effectiveColumn,
    );
    effectiveTable = dotted.effectiveTable;
    effectiveColumn = dotted.effectiveColumn;
    if (dotted.resolved) tableValidationErr = null;
  }

  if (tableValidationErr !== null) {
    return { error: tableValidationErr, effectiveTable, effectiveColumn };
  }
  const resolvedTarget = await resolveConvenienceTableTarget(
    adapter,
    effectiveTable,
    isCodeMode,
  );
  return { effectiveTable, effectiveColumn, resolvedTarget };
}
