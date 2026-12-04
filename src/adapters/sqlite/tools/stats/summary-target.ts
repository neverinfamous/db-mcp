/**
 * Explicit Schema Target Resolution for sqlite_stats_summary
 *
 * Validates explicit `schema`/`database`/`db`/`alias` parameters (`DATABASE_NOT_FOUND`,
 * `INVALID_IDENTIFIER`, cross-schema `TABLE_NOT_FOUND`) and resolves dotted `table.column`
 * column lists against the requested SQLite database schema.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "../admin/helpers.js";
import { checkTableExistsInSchema } from "../performance/indexes.js";
import { findFirstSequential } from "./async-helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import {
  resolveDottedTableAndColumn,
  splitDottedTableColumn,
  validateColumnsExist,
  validateTableExists,
} from "./helpers.js";
import { SummaryPostPreprocessSchema } from "../../schemas/stats.js";

export function fmtIdentifierPart(raw: string): string {
  const clean = unquoteIdentifier(raw.trim());
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clean)
    ? clean
    : quoteSingleIdentifier(clean);
}

async function assertNoSummaryCrossSchemaConflict(
  adapter: SqliteAdapter,
  initialTable: string,
  rawSchema: string,
): Promise<void> {
  const parsedTbl = parseTableReference(initialTable);
  if (
    parsedTbl.schema === undefined ||
    parsedTbl.schema === "" ||
    parsedTbl.schema.toLowerCase() === rawSchema.toLowerCase()
  ) {
    return;
  }
  const dbNames = await getAttachedDatabaseNames(adapter);
  const tblPrefixDb = dbNames.find(
    (d) => d.toLowerCase() === parsedTbl.schema?.toLowerCase(),
  );
  const explicitDb = dbNames.find(
    (d) => d.toLowerCase() === rawSchema.toLowerCase(),
  );
  if (tblPrefixDb !== undefined && explicitDb === undefined) {
    const existsInPrefixDb = await checkTableExistsInSchema(
      adapter,
      tblPrefixDb,
      parsedTbl.table,
    );
    if (existsInPrefixDb !== undefined) {
      throw new ResourceNotFoundError(
        `Table '${initialTable}' does not exist in schema '${rawSchema}'`,
        "TABLE_NOT_FOUND",
      );
    }
  }
}

export async function resolveSummaryExplicitSchemaTarget(
  adapter: SqliteAdapter,
  schemaInput: string,
  initialTable: string,
  initialColumns: string[] | undefined,
  isCodeMode = false,
): Promise<{
  tableName: string;
  outputTableName: string;
  tableCheck: { schema: string; table: string };
  effectiveColumns: string[] | undefined;
}> {
  const rawSchema = validateAdminSchemaIdentifier(schemaInput);
  await assertNoSummaryCrossSchemaConflict(adapter, initialTable, rawSchema);

  let tableName = initialTable;
  let effectiveColumns = initialColumns;
  let tableCheck: { schema: string; table: string };

  try {
    const explicitTarget = await resolveExplicitStatsSchemaTarget(
      adapter,
      schemaInput,
      tableName,
      effectiveColumns === undefined ? undefined : "__has_cols__",
      isCodeMode,
    );
    tableName = explicitTarget.effectiveTable;
    tableCheck = explicitTarget.tableCheck;
    if (
      isCodeMode &&
      effectiveColumns === undefined &&
      explicitTarget.effectiveColumn !== undefined
    ) {
      effectiveColumns = [explicitTarget.effectiveColumn];
    }
  } catch (schemaErr: unknown) {
    if (
      !isCodeMode ||
      effectiveColumns === undefined ||
      !tableName.includes(".") ||
      !(schemaErr instanceof ResourceNotFoundError) ||
      schemaErr.code !== "TABLE_NOT_FOUND"
    ) {
      throw schemaErr;
    }
    const split =
      (await resolveDottedWithOptionalSchema(adapter, tableName, schemaInput)) ??
      splitDottedTableColumn(tableName) ??
      splitDottedTableColumn(unquoteIdentifier(tableName));
    if (split === null) throw schemaErr;
    const splitTarget = await resolveExplicitStatsSchemaTarget(
      adapter,
      schemaInput,
      split.table,
      split.column,
      true,
    );
    tableName = splitTarget.effectiveTable;
    tableCheck = splitTarget.tableCheck;
    effectiveColumns = [split.column, ...effectiveColumns];
  }

  const outputTableName =
    tableCheck.schema.toLowerCase() === "main"
      ? tableCheck.table
      : `${fmtIdentifierPart(tableCheck.schema)}.${fmtIdentifierPart(tableCheck.table)}`;
  return { tableName, outputTableName, tableCheck, effectiveColumns };
}

interface SummaryRecoveredTarget {
  tableName: string;
  effectiveColumns: string[] | undefined;
  tableCheck: { schema: string; table: string };
}

async function tryValidateSummaryTable(
  adapter: SqliteAdapter,
  table: string,
  cols?: string[],
): Promise<{ schema: string; table: string } | undefined> {
  try {
    const check = await validateTableExists(adapter, table);
    if (cols !== undefined) {
      const nonWildcard = cols.filter((c) => c !== "*");
      if (nonWildcard.length > 0) {
        await validateColumnsExist(adapter, table, nonWildcard);
      }
    }
    return check;
  } catch {
    return undefined;
  }
}

async function recoverSummaryCsvList(
  adapter: SqliteAdapter,
  tableName: string,
): Promise<SummaryRecoveredTarget | undefined> {
  const parsedCols = SummaryPostPreprocessSchema.shape.columns.safeParse(tableName);
  const items = parsedCols.data ?? [];
  const firstDotted = items.find(
    (item) => item.includes(".") || unquoteIdentifier(item).includes("."),
  );
  if (firstDotted === undefined) return undefined;

  const splitItem =
    (await resolveDottedTableAndColumn(adapter, firstDotted)) ??
    splitDottedTableColumn(firstDotted) ??
    splitDottedTableColumn(unquoteIdentifier(firstDotted));
  if (splitItem === null) return undefined;

  const check = await tryValidateSummaryTable(adapter, splitItem.table);
  return check !== undefined
    ? {
        tableName: splitItem.table,
        effectiveColumns: parsedCols.data,
        tableCheck: check,
      }
    : undefined;
}

async function recoverSummarySplitWithColumns(
  adapter: SqliteAdapter,
  split: { table: string; column: string },
  effectiveColumns: string[] | undefined,
): Promise<SummaryRecoveredTarget | undefined> {
  if (effectiveColumns === undefined) {
    const check = await tryValidateSummaryTable(adapter, split.table);
    return check !== undefined
      ? { tableName: split.table, effectiveColumns: [split.column], tableCheck: check }
      : undefined;
  }

  const directCheck = await tryValidateSummaryTable(adapter, split.table, [
    ...(split.column === "*" ? [] : [split.column]),
    ...effectiveColumns,
  ]);
  if (directCheck !== undefined) {
    return {
      tableName: split.table,
      effectiveColumns: [split.column, ...effectiveColumns],
      tableCheck: directCheck,
    };
  }

  const schemaCandidates: [string | undefined, string[]][] = [
    [effectiveColumns[0], effectiveColumns.slice(1)],
    ...(effectiveColumns.length > 1
      ? [
          [
            effectiveColumns[effectiveColumns.length - 1],
            effectiveColumns.slice(0, -1),
          ] as [string | undefined, string[]],
        ]
      : []),
  ];
  return findFirstSequential(schemaCandidates, async ([schemaCand, restCols]) => {
    if (schemaCand === undefined || schemaCand.includes(".")) return undefined;
    const schemaTable = `${fmtIdentifierPart(schemaCand)}.${fmtIdentifierPart(split.table)}`;
    const check = await tryValidateSummaryTable(adapter, schemaTable, [
      ...(split.column === "*" ? [] : [split.column]),
      ...restCols,
    ]);
    return check !== undefined
      ? {
          tableName: schemaTable,
          effectiveColumns: [split.column, ...restCols],
          tableCheck: check,
        }
      : undefined;
  });
}

async function recoverSummaryDottedTable(
  adapter: SqliteAdapter,
  tableName: string,
  effectiveColumns: string[] | undefined,
): Promise<SummaryRecoveredTarget | undefined> {
  const splitTbl =
    splitDottedTableColumn(tableName) ??
    splitDottedTableColumn(unquoteIdentifier(tableName));
  const dotIdx = tableName.indexOf(".");
  const partA = splitTbl?.table ?? tableName.slice(0, dotIdx);
  const partB = splitTbl?.column ?? tableName.slice(dotIdx + 1);
  const swappedMatch = await findFirstSequential(
    [
      `${partB}.${partA}`,
      `${fmtIdentifierPart(partB)}.${fmtIdentifierPart(partA)}`,
    ],
    async (swapped) => {
      const check = await tryValidateSummaryTable(adapter, swapped);
      return check !== undefined
        ? { tableName: swapped, effectiveColumns, tableCheck: check }
        : undefined;
    },
  );
  if (swappedMatch !== undefined) return swappedMatch;

  const cleanPartA = unquoteIdentifier(partA);
  const cleanPartB = unquoteIdentifier(partB);
  let split = await resolveDottedTableAndColumn(adapter, tableName);
  if (
    split === null &&
    (cleanPartA.includes(".") || cleanPartB.includes("."))
  ) {
    const orderedCombined =
      cleanPartA.includes(".") && !cleanPartB.includes(".")
        ? [`${cleanPartB}.${cleanPartA}`, `${cleanPartA}.${cleanPartB}`]
        : [`${cleanPartA}.${cleanPartB}`, `${cleanPartB}.${cleanPartA}`];
    split =
      (await findFirstSequential(orderedCombined, async (comb) => {
        const candSplit = await resolveDottedTableAndColumn(adapter, comb);
        if (candSplit === null) return undefined;
        const check = await tryValidateSummaryTable(
          adapter,
          candSplit.table,
          candSplit.column === "*" ? undefined : [candSplit.column],
        );
        return check !== undefined ? candSplit : undefined;
      })) ?? null;
  }
  split ??=
    splitDottedTableColumn(tableName) ??
    splitDottedTableColumn(unquoteIdentifier(tableName));
  if (split === null) return undefined;
  return recoverSummarySplitWithColumns(adapter, split, effectiveColumns);
}

async function recoverSummaryFromColumns(
  adapter: SqliteAdapter,
  tableName: string,
  effectiveColumns: string[],
): Promise<SummaryRecoveredTarget | undefined> {
  const firstCol = effectiveColumns[0];
  if (firstCol === undefined) return undefined;
  const restCols = effectiveColumns.length > 1 ? effectiveColumns.slice(1) : undefined;

  const directMatch = await findFirstSequential(
    [
      `${fmtIdentifierPart(tableName)}.${fmtIdentifierPart(firstCol)}`,
      `${fmtIdentifierPart(firstCol)}.${fmtIdentifierPart(tableName)}`,
    ],
    async (candidate) => {
      const check = await tryValidateSummaryTable(adapter, candidate, restCols);
      return check !== undefined
        ? { tableName: candidate, effectiveColumns: restCols, tableCheck: check }
        : undefined;
    },
  );
  if (directMatch !== undefined) return directMatch;

  if (!firstCol.includes(".")) return undefined;
  const splitCol =
    (await resolveDottedTableAndColumn(
      adapter,
      `${unquoteIdentifier(tableName)}.${unquoteIdentifier(firstCol)}`,
    )) ??
    (await resolveDottedTableAndColumn(adapter, firstCol)) ??
    splitDottedTableColumn(firstCol) ??
    splitDottedTableColumn(unquoteIdentifier(firstCol));
  if (splitCol === null) return undefined;

  const cleanTbl = unquoteIdentifier(tableName);
  const cleanSplitTbl = unquoteIdentifier(splitCol.table);
  const splitHasSchema =
    cleanSplitTbl.toLowerCase().startsWith(`${cleanTbl.toLowerCase()}.`) &&
    cleanSplitTbl.length > cleanTbl.length + 1;
  const baseSplitTbl = splitHasSchema
    ? cleanSplitTbl.slice(cleanTbl.length + 1)
    : cleanSplitTbl;
  const pairedMatch = await findFirstSequential(
    [
      `${fmtIdentifierPart(cleanTbl)}.${fmtIdentifierPart(baseSplitTbl)}`,
      `${fmtIdentifierPart(baseSplitTbl)}.${fmtIdentifierPart(cleanTbl)}`,
    ],
    async (candidate) => {
      const check = await tryValidateSummaryTable(adapter, candidate);
      return check !== undefined
        ? {
            tableName: candidate,
            effectiveColumns: [splitCol.column, ...(restCols ?? [])],
            tableCheck: check,
          }
        : undefined;
    },
  );
  if (pairedMatch !== undefined) return pairedMatch;

  const candidateCols = [tableName, splitCol.column, ...(restCols ?? [])];
  const check = await tryValidateSummaryTable(
    adapter,
    splitCol.table,
    candidateCols,
  );
  return check !== undefined
    ? { tableName: splitCol.table, effectiveColumns: candidateCols, tableCheck: check }
    : undefined;
}

/**
 * Code Mode recovery for swapped `(table, schema)`, CSV/JSON column lists in `table`,
 * and dotted `table.column` / multi-dot splits when direct `validateTableExists` fails.
 */
export async function recoverSummaryCodeModeTableTarget(
  adapter: SqliteAdapter,
  initialTableName: string,
  initialColumns: string[] | undefined,
  tableErr: unknown,
): Promise<SummaryRecoveredTarget> {
  if (
    initialColumns === undefined &&
    (initialTableName.includes(",") ||
      (initialTableName.trim().startsWith("[") &&
        initialTableName.trim().endsWith("]")))
  ) {
    const csvMatch = await recoverSummaryCsvList(adapter, initialTableName);
    if (csvMatch !== undefined) return csvMatch;
  }
  if (initialTableName.includes(".")) {
    const dottedMatch = await recoverSummaryDottedTable(
      adapter,
      initialTableName,
      initialColumns,
    );
    if (dottedMatch !== undefined) return dottedMatch;
  }
  if (initialColumns !== undefined && initialColumns.length >= 1) {
    const colMatch = await recoverSummaryFromColumns(
      adapter,
      initialTableName,
      initialColumns,
    );
    if (colMatch !== undefined) return colMatch;
  }
  throw tableErr;
}
