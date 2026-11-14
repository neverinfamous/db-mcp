/**
 * Input & Target Resolution for sqlite_stats_hypothesis
 *
 * Validates inputs via `HypothesisPostPreprocessSchema`, resolves explicit
 * `schema` targets (`DATABASE_NOT_FOUND` / `INVALID_IDENTIFIER` / cross-schema
 * `TABLE_NOT_FOUND`), handles DB-aware dotted `table.column` splitting and
 * attached-DB / swapped positional recovery, and validates target columns.
 */

import {
  validateColumnsExist,
  validateTableExists,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
} from "../helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../basic-count-target.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../../utils/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../schemas/stats/basic-count-preprocess.js";
import {
  preprocessHypothesisInput,
  preprocessHypothesisPreSplit,
  splitHypothesisDottedRef,
} from "../../../schemas/stats/hypothesis-preprocess.js";
import {
  HypothesisPostPreprocessSchema,
  HypothesisValidationSchema,
  type HypothesisInput,
} from "../../../schemas/stats.js";

export interface ResolvedHypothesisTarget {
  input: HypothesisInput;
  rawExpectedMeanInput: unknown;
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
  effectiveColumn: string;
  effectiveColumn2: string | undefined;
  effectiveGroupColumn: string | undefined;
  resolvedColumn: string;
  resolvedColumn2: string | undefined;
  resolvedGroupColumn: string | undefined;
}

const isUnsetStr = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "");

export async function resolveHypothesisInputAndTarget(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<ResolvedHypothesisTarget> {
  const pre = preprocessHypothesisPreSplit(params);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    HypothesisValidationSchema.parse(params);
    throw new ValidationError(
      "Invalid hypothesis parameters",
      "VALIDATION_ERROR",
    );
  }

  const rawExpectedMeanInput = pre["expectedMean"];
  const rec: Record<string, unknown> = { ...pre };
  let unsplitTableCandidate: string | undefined;

  const splitWithDbHint = async (
    val: string,
  ): Promise<{ table: string; column: string } | null> =>
    (await resolveDottedWithOptionalSchema(adapter, val, rec["schema"])) ??
    splitHypothesisDottedRef(val);

  if (rec["columns"] === undefined) {
    if (typeof rec["table"] === "string" && isUnsetStr(rec["column"])) {
      const split = await splitWithDbHint(rec["table"]);
      if (split !== null) {
        unsplitTableCandidate = rec["table"];
        rec["table"] = split.table;
        rec["column"] = split.column;
      }
    } else if (
      typeof rec["column"] === "string" &&
      (isUnsetStr(rec["table"]) ||
        /^(?:main|temp)$/i.test(unquoteIdentifier(String(rec["table"]).trim()).trim()))
    ) {
      const isSchemaOnlyTbl =
        typeof rec["table"] === "string" &&
        /^(?:main|temp)$/i.test(unquoteIdentifier(rec["table"].trim()).trim());
      if (isSchemaOnlyTbl && isUnsetStr(rec["schema"])) {
        rec["schema"] = rec["table"];
      }
      const split = await splitWithDbHint(rec["column"]);
      if (
        split !== null &&
        (!isSchemaOnlyTbl ||
          !/^(?:main|temp)$/i.test(
            unquoteIdentifier(split.table.trim()).trim(),
          ))
      ) {
        rec["table"] = split.table;
        rec["column"] = split.column;
      }
    }
  }

  const expanded = preprocessHypothesisInput(rec);
  const input = HypothesisPostPreprocessSchema.parse(expanded);

  let effectiveTable = input.table;
  let effectiveColumn = input.column;
  let effectiveColumn2 = input.column2;
  let effectiveGroupColumn = input.groupColumn;
  let tableCheck: { schema: string; table: string };

  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        adapter,
        input.schema,
        effectiveTable,
        effectiveColumn,
      );
      effectiveTable = explicitTarget.effectiveTable;
      if (explicitTarget.effectiveColumn !== undefined) {
        effectiveColumn = explicitTarget.effectiveColumn;
      }
      tableCheck = explicitTarget.tableCheck;
    } catch (schemaErr: unknown) {
      if (
        unsplitTableCandidate !== undefined &&
        schemaErr instanceof ResourceNotFoundError &&
        schemaErr.code === "TABLE_NOT_FOUND"
      ) {
        let unsplitExists = false;
        try {
          await resolveExplicitStatsSchemaTarget(
            adapter,
            input.schema,
            unsplitTableCandidate,
            "*",
          );
          unsplitExists = true;
        } catch {
          // ignore
        }
        if (unsplitExists) {
          throw new ValidationError(
            "column: Invalid input: expected string, received undefined",
            "VALIDATION_ERROR",
          );
        }
      }
      throw schemaErr;
    }
  } else {
    try {
      tableCheck = await validateTableExists(adapter, effectiveTable);
    } catch (err: unknown) {
      if (unsplitTableCandidate !== undefined) {
        let unsplitExists = false;
        try {
          await validateTableExists(adapter, unsplitTableCandidate);
          unsplitExists = true;
        } catch {
          // ignore
        }
        if (unsplitExists) {
          throw new ValidationError(
            "column: Invalid input: expected string, received undefined",
            "VALIDATION_ERROR",
          );
        }
      }
      if (effectiveTable.includes(".")) {
        const splitSwapped =
          (await resolveDottedTableAndColumn(adapter, effectiveTable)) ??
          splitDottedTableColumn(effectiveTable) ??
          splitDottedTableColumn(unquoteIdentifier(effectiveTable));
        const canRecombine =
          input.testType === "ttest_one" ||
          Boolean(effectiveColumn2) ||
          Boolean(effectiveGroupColumn);
        const recombinedSplit = canRecombine
          ? await resolveDottedTableAndColumn(
              adapter,
              `${effectiveTable}.${effectiveColumn}`,
            )
          : null;
        let recombinedCheck:
          | Awaited<ReturnType<typeof validateTableExists>>
          | undefined;
        if (recombinedSplit !== null) {
          try {
            const candidateCheck = await validateTableExists(
              adapter,
              recombinedSplit.table,
            );
            await validateColumnsExist(adapter, recombinedSplit.table, [
              recombinedSplit.column,
            ]);
            recombinedCheck = candidateCheck;
            effectiveTable = recombinedSplit.table;
            effectiveColumn = recombinedSplit.column;
          } catch {
            // fall through
          }
        }
        if (recombinedCheck !== undefined) {
          tableCheck = recombinedCheck;
        } else if (splitSwapped !== null) {
          let recoveredCheck:
            | Awaited<ReturnType<typeof validateTableExists>>
            | undefined;
          if (
            (input.testType === "ttest_two" &&
              effectiveColumn2 === undefined &&
              effectiveGroupColumn === undefined) ||
            (input.testType === "chi_square" &&
              effectiveGroupColumn === undefined)
          ) {
            try {
              recoveredCheck = await validateTableExists(
                adapter,
                splitSwapped.table,
              );
              if (input.testType === "ttest_two") {
                effectiveColumn2 = effectiveColumn;
              } else {
                effectiveGroupColumn = effectiveColumn;
              }
              effectiveColumn = splitSwapped.column;
              effectiveTable = splitSwapped.table;
            } catch {
              // fall through
            }
          } else if (
            input.testType === "ttest_one" &&
            effectiveColumn2 === undefined &&
            effectiveGroupColumn === undefined
          ) {
            const schemaTableCandidate = `${effectiveColumn.trim()}.${splitSwapped.table}`;
            try {
              recoveredCheck = await validateTableExists(
                adapter,
                schemaTableCandidate,
              );
              effectiveTable = schemaTableCandidate;
              effectiveColumn = splitSwapped.column;
            } catch {
              // fall through
            }
          }
          if (recoveredCheck !== undefined) {
            tableCheck = recoveredCheck;
          } else {
            const swappedTable = `${splitSwapped.column}.${splitSwapped.table}`;
            try {
              tableCheck = await validateTableExists(adapter, swappedTable);
              effectiveTable = swappedTable;
            } catch {
              throw err;
            }
          }
        } else {
          throw err;
        }
      } else if (effectiveColumn.includes(".")) {
        const splitCol =
          splitDottedTableColumn(effectiveColumn) ??
          splitDottedTableColumn(unquoteIdentifier(effectiveColumn));
        if (splitCol !== null) {
          const combinedCandidate = `${effectiveTable.trim()}.${splitCol.table}`;
          try {
            tableCheck = await validateTableExists(adapter, combinedCandidate);
            effectiveTable = combinedCandidate;
            effectiveColumn = splitCol.column;
          } catch {
            const swappedCandidate = `${splitCol.table}.${effectiveTable.trim()}`;
            try {
              tableCheck = await validateTableExists(adapter, swappedCandidate);
              effectiveTable = swappedCandidate;
              effectiveColumn = splitCol.column;
            } catch {
              throw err;
            }
          }
        } else {
          throw err;
        }
      } else if (
        input.testType === "ttest_one" &&
        (effectiveColumn2 !== undefined || effectiveGroupColumn !== undefined)
      ) {
        const secondCol = effectiveColumn2 ?? effectiveGroupColumn ?? "";
        const combinedCandidate = `${effectiveTable.trim()}.${effectiveColumn.trim()}`;
        try {
          tableCheck = await validateTableExists(adapter, combinedCandidate);
          effectiveTable = combinedCandidate;
          effectiveColumn = secondCol;
          effectiveColumn2 = undefined;
          effectiveGroupColumn = undefined;
        } catch {
          const swappedCandidate = `${effectiveColumn.trim()}.${effectiveTable.trim()}`;
          try {
            tableCheck = await validateTableExists(adapter, swappedCandidate);
            effectiveTable = swappedCandidate;
            effectiveColumn = secondCol;
            effectiveColumn2 = undefined;
            effectiveGroupColumn = undefined;
          } catch {
            throw err;
          }
        }
      } else {
        throw err;
      }
    }
  }

  const colsToValidate = [effectiveColumn];
  if (input.testType === "ttest_two") {
    if (effectiveColumn2 !== undefined) {
      colsToValidate.push(effectiveColumn2);
    } else if (effectiveGroupColumn !== undefined) {
      colsToValidate.push(effectiveGroupColumn);
    }
  } else if (
    input.testType === "chi_square" &&
    effectiveGroupColumn !== undefined
  ) {
    colsToValidate.push(effectiveGroupColumn);
  }

  const resolvedCols = await validateColumnsExist(
    adapter,
    effectiveTable,
    colsToValidate,
  );
  const resolvedColumn = resolvedCols[0] ?? effectiveColumn;
  const resolvedColumn2 =
    input.testType === "ttest_two" && effectiveColumn2 !== undefined
      ? (resolvedCols[1] ?? effectiveColumn2)
      : undefined;
  const resolvedGroupColumn =
    (input.testType === "chi_square" && effectiveGroupColumn !== undefined) ||
    (input.testType === "ttest_two" &&
      effectiveColumn2 === undefined &&
      effectiveGroupColumn !== undefined)
      ? (resolvedCols[1] ?? effectiveGroupColumn)
      : undefined;

  return {
    input,
    rawExpectedMeanInput,
    effectiveTable,
    tableCheck,
    effectiveColumn,
    effectiveColumn2,
    effectiveGroupColumn,
    resolvedColumn,
    resolvedColumn2,
    resolvedGroupColumn,
  };
}
