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
  const parsedTbl = parseTableReference(initialTable);
  if (
    parsedTbl.schema !== undefined &&
    parsedTbl.schema !== "" &&
    parsedTbl.schema.toLowerCase() !== rawSchema.toLowerCase()
  ) {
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
      isCodeMode &&
      effectiveColumns !== undefined &&
      tableName.includes(".") &&
      schemaErr instanceof ResourceNotFoundError &&
      schemaErr.code === "TABLE_NOT_FOUND"
    ) {
      const split =
        (await resolveDottedWithOptionalSchema(
          adapter,
          tableName,
          schemaInput,
        )) ??
        splitDottedTableColumn(tableName) ??
        splitDottedTableColumn(unquoteIdentifier(tableName));
      if (split !== null) {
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
      } else {
        throw schemaErr;
      }
    } else {
      throw schemaErr;
    }
  }

  const outputTableName =
    tableCheck.schema.toLowerCase() === "main"
      ? tableCheck.table
      : `${fmtIdentifierPart(tableCheck.schema)}.${fmtIdentifierPart(tableCheck.table)}`;
  return { tableName, outputTableName, tableCheck, effectiveColumns };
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
): Promise<{
  tableName: string;
  effectiveColumns: string[] | undefined;
  tableCheck: { schema: string; table: string };
}> {
  let tableName = initialTableName;
  let effectiveColumns = initialColumns;
  let recovered: { schema: string; table: string } | undefined;

  if (
    effectiveColumns === undefined &&
    (tableName.includes(",") ||
      (tableName.trim().startsWith("[") && tableName.trim().endsWith("]")))
  ) {
    const parsedCols = SummaryPostPreprocessSchema.shape.columns.safeParse(tableName);
    for (const item of parsedCols.data ?? []) {
      const splitItem =
        (await resolveDottedTableAndColumn(adapter, item)) ??
        splitDottedTableColumn(item) ??
        splitDottedTableColumn(unquoteIdentifier(item));
      if (splitItem !== null) {
        try {
          recovered = await validateTableExists(adapter, splitItem.table);
          tableName = splitItem.table;
          effectiveColumns = parsedCols.data;
        } catch {
          // ignore
        }
        break;
      }
    }
  }
  if (!recovered && tableName.includes(".")) {
    const splitTbl =
      splitDottedTableColumn(tableName) ??
      splitDottedTableColumn(unquoteIdentifier(tableName));
    const dotIdx = tableName.indexOf(".");
    const partA = splitTbl?.table ?? tableName.slice(0, dotIdx);
    const partB = splitTbl?.column ?? tableName.slice(dotIdx + 1);
    for (const swapped of [
      `${partB}.${partA}`,
      `${fmtIdentifierPart(partB)}.${fmtIdentifierPart(partA)}`,
    ]) {
      try {
        recovered = await validateTableExists(adapter, swapped);
        tableName = swapped;
        break;
      } catch {
        // ignore
      }
    }
    const cleanPartA = unquoteIdentifier(partA);
    const cleanPartB = unquoteIdentifier(partB);
    let split = !recovered ? await resolveDottedTableAndColumn(adapter, tableName) : null;
    if (
      !recovered &&
      split === null &&
      (cleanPartA.includes(".") || cleanPartB.includes("."))
    ) {
      const orderedCombined =
        cleanPartA.includes(".") && !cleanPartB.includes(".")
          ? [`${cleanPartB}.${cleanPartA}`, `${cleanPartA}.${cleanPartB}`]
          : [`${cleanPartA}.${cleanPartB}`, `${cleanPartB}.${cleanPartA}`];
      for (const comb of orderedCombined) {
        const candSplit = await resolveDottedTableAndColumn(adapter, comb);
        if (candSplit !== null) {
          try {
            await validateTableExists(adapter, candSplit.table);
            if (candSplit.column !== "*") {
              await validateColumnsExist(adapter, candSplit.table, [candSplit.column]);
            }
            split = candSplit;
            break;
          } catch {
            // ignore
          }
        }
      }
    }
    split ??= !recovered
      ? (splitDottedTableColumn(tableName) ??
        splitDottedTableColumn(unquoteIdentifier(tableName)))
      : null;
    if (split !== null) {
      if (effectiveColumns === undefined) {
        try {
          recovered = await validateTableExists(adapter, split.table);
          tableName = split.table;
          effectiveColumns = [split.column];
        } catch {
          // ignore
        }
      } else {
        try {
          const splitTableCheck = await validateTableExists(adapter, split.table);
          await validateColumnsExist(adapter, split.table, [
            ...(split.column === "*" ? [] : [split.column]),
            ...effectiveColumns.filter((c) => c !== "*"),
          ]);
          recovered = splitTableCheck;
          tableName = split.table;
          effectiveColumns = [split.column, ...effectiveColumns];
        } catch {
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
          for (const [schemaCand, restCols] of schemaCandidates) {
            if (schemaCand !== undefined && !schemaCand.includes(".")) {
              try {
                const schemaTable = `${fmtIdentifierPart(schemaCand)}.${fmtIdentifierPart(split.table)}`;
                const schemaTableCheck = await validateTableExists(
                  adapter,
                  schemaTable,
                );
                await validateColumnsExist(adapter, schemaTable, [
                  ...(split.column === "*" ? [] : [split.column]),
                  ...restCols.filter((c) => c !== "*"),
                ]);
                recovered = schemaTableCheck;
                tableName = schemaTable;
                effectiveColumns = [split.column, ...restCols];
                break;
              } catch {
                // ignore
              }
            }
          }
        }
      }
    }
  }
  if (!recovered && effectiveColumns !== undefined && effectiveColumns.length >= 1) {
    const firstCol = effectiveColumns[0];
    const restCols = effectiveColumns.length > 1 ? effectiveColumns.slice(1) : undefined;
    if (firstCol !== undefined) {
      for (const candidate of [
        `${fmtIdentifierPart(tableName)}.${fmtIdentifierPart(firstCol)}`,
        `${fmtIdentifierPart(firstCol)}.${fmtIdentifierPart(tableName)}`,
      ]) {
        try {
          const candCheck = await validateTableExists(adapter, candidate);
          if (restCols !== undefined) {
            const nonWildcardRest = restCols.filter((c) => c !== "*");
            if (nonWildcardRest.length > 0) {
              await validateColumnsExist(adapter, candidate, nonWildcardRest);
            }
          }
          recovered = candCheck;
          tableName = candidate;
          effectiveColumns = restCols;
          break;
        } catch {
          // ignore
        }
      }
    }
    if (!recovered && firstCol?.includes(".") === true) {
      const splitCol =
        (await resolveDottedTableAndColumn(
          adapter,
          `${unquoteIdentifier(tableName)}.${unquoteIdentifier(firstCol)}`,
        )) ??
        (await resolveDottedTableAndColumn(adapter, firstCol)) ??
        splitDottedTableColumn(firstCol) ??
        splitDottedTableColumn(unquoteIdentifier(firstCol));
      if (splitCol !== null) {
        const cleanTbl = unquoteIdentifier(tableName);
        const cleanSplitTbl = unquoteIdentifier(splitCol.table);
        const splitHasSchema =
          cleanSplitTbl.toLowerCase().startsWith(`${cleanTbl.toLowerCase()}.`) &&
          cleanSplitTbl.length > cleanTbl.length + 1;
        const baseSplitTbl = splitHasSchema
          ? cleanSplitTbl.slice(cleanTbl.length + 1)
          : cleanSplitTbl;
        for (const candidate of [
          `${fmtIdentifierPart(cleanTbl)}.${fmtIdentifierPart(baseSplitTbl)}`,
          `${fmtIdentifierPart(baseSplitTbl)}.${fmtIdentifierPart(cleanTbl)}`,
        ]) {
          try {
            recovered = await validateTableExists(adapter, candidate);
            tableName = candidate;
            effectiveColumns = [splitCol.column, ...(restCols ?? [])];
            break;
          } catch {
            // ignore
          }
        }
        if (!recovered) {
          try {
            const splitTableCheck = await validateTableExists(
              adapter,
              splitCol.table,
            );
            const candidateCols = [
              tableName,
              splitCol.column,
              ...(restCols ?? []),
            ];
            const nonWildcardCols = candidateCols.filter((c) => c !== "*");
            if (nonWildcardCols.length > 0) {
              await validateColumnsExist(adapter, splitCol.table, nonWildcardCols);
            }
            recovered = splitTableCheck;
            tableName = splitCol.table;
            effectiveColumns = candidateCols;
          } catch {
            // ignore
          }
        }
      }
    }
  }
  if (!recovered) throw tableErr;
  return { tableName, effectiveColumns, tableCheck: recovered };
}
