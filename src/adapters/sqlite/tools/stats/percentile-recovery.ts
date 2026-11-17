/**
 * Code Mode Target Recovery & Candidate Preparation for sqlite_stats_percentile
 *
 * Isolates Code Mode-only positional, dotted-table splitting, and
 * argument-swapping recovery heuristics for `sqlite_stats_percentile` so Direct MCP
 * calls validate literally.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { preprocessPercentileCodeModeInput } from "../../schemas/stats.js";
import { INVALID_STATS_INPUT } from "../../schemas/stats/basic-count-direct-preprocess.js";
import { unwrapSingleStatsValue } from "../../schemas/stats/basic-count-codemode-preprocess.js";
import { hasDeepDirtyPercentileValue } from "../../schemas/stats/percentile-corr-coercion.js";
import { unwrapPercentileCodeModeContainer } from "../../schemas/stats/percentile-corr-preprocess.js";
import { resolveDottedWithOptionalSchema } from "./basic-count-target.js";
import {
  resolveDottedTableAndColumn,
  splitDottedTableColumn,
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
} from "./helpers.js";

const isUnsetPercentileStr = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" &&
    v
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim() === "");

/** Prepare Code Mode candidate parameters for `sqlite_stats_percentile`. */
export async function preparePercentileCodeModeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  candidateParams: unknown;
  unsplitTableOrColumnInput: string | undefined;
}> {
  if (hasDeepDirtyPercentileValue(params, false)) {
    return {
      candidateParams: INVALID_STATS_INPUT,
      unsplitTableOrColumnInput: undefined,
    };
  }
  const unwrappedRaw = unwrapPercentileCodeModeContainer(params);
  let unsplitTableOrColumnInput: string | undefined;
  let candidateParams: unknown = params;

  if (isRecord(unwrappedRaw)) {
    const pickFirstNonBlank = (keys: readonly string[]): unknown => {
      for (const k of keys) {
        const val = unwrapSingleStatsValue(unwrappedRaw[k]);
        if (!isUnsetPercentileStr(val)) return val;
      }
      return undefined;
    };
    const rawTable = pickFirstNonBlank([
      "table",
      "tableName",
      "tbl",
      "name",
      "table_name",
    ]);
    const rawCol = pickFirstNonBlank([
      "column",
      "columnName",
      "col",
      "field",
      "valueColumn",
      "targetColumn",
      "column_name",
      "value_column",
      "target_column",
    ]);
    const rawSchema = pickFirstNonBlank([
      "schema",
      "database",
      "db",
      "alias",
    ]);
    if (
      typeof rawTable === "string" &&
      rawCol === undefined &&
      rawTable.includes(".")
    ) {
      unsplitTableOrColumnInput = rawTable;
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        rawTable,
        rawSchema,
      );
      if (split !== null) {
        const pre = preprocessPercentileCodeModeInput(params);
        if (isRecord(pre)) {
          candidateParams = {
            ...pre,
            table: split.table,
            column: split.column,
          };
        }
      }
    } else if (
      typeof rawCol === "string" &&
      rawTable === undefined &&
      rawCol.includes(".")
    ) {
      unsplitTableOrColumnInput = rawCol;
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        rawCol,
        rawSchema,
      );
      if (split !== null) {
        const pre = preprocessPercentileCodeModeInput(params);
        if (isRecord(pre)) {
          candidateParams = {
            ...pre,
            table: split.table,
            column: split.column,
          };
        }
      }
    }
  }

  return { candidateParams, unsplitTableOrColumnInput };
}

/** Code Mode swapped-schema / dotted-argument recovery for `sqlite_stats_percentile`. */
export async function recoverPercentileCodeModeTableTarget(
  adapter: SqliteAdapter,
  initialTable: string,
  initialColumn: string,
  unsplitTableOrColumnInput: string | undefined,
  tableErr: unknown,
): Promise<{
  effectiveTable: string;
  effectiveColumn: string;
  tableCheck: { schema: string; table: string };
}> {
  let effectiveTable = initialTable;
  let effectiveColumn = initialColumn;

  if (unsplitTableOrColumnInput !== undefined) {
    let unsplitExists = false;
    try {
      await validateTableExists(adapter, unsplitTableOrColumnInput, true);
      unsplitExists = true;
    } catch {
      // ignore
    }
    if (unsplitExists) {
      throw new ValidationError(
        "column: Invalid input: expected string, received undefined",
      );
    }
  }

  const fmtRef = (s: string): string =>
    s.includes(".") && !/^["'`[].*["'`\]]$/.test(s.trim())
      ? quoteSingleIdentifier(unquoteIdentifier(s))
      : s;
  let recovered: { schema: string; table: string } | undefined;

  if (!effectiveTable.includes(".") && effectiveColumn.includes(".")) {
    const resolvedFromSchemaAndCol = await resolveDottedTableAndColumn(
      adapter,
      `${unquoteIdentifier(effectiveTable)}.${unquoteIdentifier(effectiveColumn)}`,
    );
    if (resolvedFromSchemaAndCol !== null) {
      try {
        recovered = await validateTableExists(
          adapter,
          resolvedFromSchemaAndCol.table,
          true,
        );
        effectiveTable = resolvedFromSchemaAndCol.table;
        effectiveColumn = resolvedFromSchemaAndCol.column;
      } catch {
        // ignore
      }
    }
    if (!recovered) {
      const splitCol =
        (await resolveDottedTableAndColumn(adapter, effectiveColumn)) ??
        splitDottedTableColumn(effectiveColumn) ??
        splitDottedTableColumn(unquoteIdentifier(effectiveColumn));
      if (splitCol !== null) {
        const colTblRef = fmtRef(splitCol.table);
        for (const candidate of [
          `${effectiveTable}.${colTblRef}`,
          `${colTblRef}.${effectiveTable}`,
        ]) {
          try {
            recovered = await validateTableExists(adapter, candidate, true);
            effectiveTable = candidate;
            effectiveColumn = splitCol.column;
            break;
          } catch {
            // ignore
          }
        }
      }
    }
  }

  if (!recovered && effectiveTable.includes(".")) {
    if (!effectiveColumn.includes(".")) {
      const resolvedFromColSchemaAndTbl = await resolveDottedTableAndColumn(
        adapter,
        `${unquoteIdentifier(effectiveColumn)}.${unquoteIdentifier(effectiveTable)}`,
      );
      if (resolvedFromColSchemaAndTbl !== null) {
        try {
          recovered = await validateTableExists(
            adapter,
            resolvedFromColSchemaAndTbl.table,
            true,
          );
          effectiveTable = resolvedFromColSchemaAndTbl.table;
          effectiveColumn = resolvedFromColSchemaAndTbl.column;
        } catch {
          // ignore
        }
      }
    }
    if (!recovered) {
      const splitTbl =
        splitDottedTableColumn(effectiveTable) ??
        splitDottedTableColumn(unquoteIdentifier(effectiveTable));
      const dotIdx = effectiveTable.indexOf(".");
      const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
      const partB = splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);
      try {
        const swappedTbl = `${fmtRef(partB)}.${fmtRef(partA)}`;
        recovered = await validateTableExists(adapter, swappedTbl, true);
        effectiveTable = swappedTbl;
      } catch {
        if (!effectiveColumn.includes(".")) {
          try {
            const schemaQualifiedTbl = `${effectiveColumn}.${fmtRef(partA)}`;
            recovered = await validateTableExists(
              adapter,
              schemaQualifiedTbl,
              true,
            );
            effectiveTable = schemaQualifiedTbl;
            effectiveColumn = partB;
          } catch {
            // ignore
          }
        }
        if (!recovered) {
          const resolvedCombined = await resolveDottedTableAndColumn(
            adapter,
            `${effectiveTable}.${effectiveColumn}`,
          );
          if (resolvedCombined !== null) {
            try {
              const candidateCheck = await validateTableExists(
                adapter,
                resolvedCombined.table,
                true,
              );
              await validateColumnExists(
                adapter,
                resolvedCombined.table,
                resolvedCombined.column,
              );
              recovered = candidateCheck;
              effectiveTable = resolvedCombined.table;
              effectiveColumn = resolvedCombined.column;
            } catch {
              // ignore
            }
          }
          if (!recovered) {
            const specSplit =
              (await resolveDottedTableAndColumn(adapter, effectiveTable)) ??
              splitDottedTableColumn(effectiveTable);
            if (specSplit !== null) {
              let specTableExists = false;
              try {
                await validateTableExists(adapter, specSplit.table, true);
                specTableExists = true;
              } catch {
                // ignore
              }
              if (specTableExists) {
                await validateColumnExists(
                  adapter,
                  specSplit.table,
                  specSplit.column,
                );
                await validateNumericColumn(
                  adapter,
                  specSplit.table,
                  specSplit.column,
                );
                throw new ValidationError(
                  `percentiles: Invalid input '${effectiveColumn}' (expected percentile number/array between 0 and 100 or a valid WHERE clause)`,
                );
              }
            }
          }
        }
      }
    }
  }

  if (!recovered) throw tableErr;
  return { effectiveTable, effectiveColumn, tableCheck: recovered };
}
