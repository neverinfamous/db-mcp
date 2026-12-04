/**
 * Code Mode target preparation and table/schema recovery helpers
 * for `sqlite_stats_hypothesis`.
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
import { INVALID_STATS_INPUT } from "../../../schemas/stats/basic-count-direct-preprocess.js";
import {
  preprocessHypothesisInput,
  preprocessHypothesisPreSplit,
  splitHypothesisDottedRef,
} from "../../../schemas/stats/hypothesis-preprocess.js";
import {
  HypothesisCodeModePostPreprocessSchema,
  HypothesisCodeModeValidationSchema,
  type HypothesisInput,
} from "../../../schemas/stats.js";

const isUnsetStr = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "");

export interface HypothesisRecoveryState {
  effectiveTable: string;
  effectiveColumn: string;
  effectiveColumn2: string | undefined;
  effectiveGroupColumn: string | undefined;
  tableCheck: { schema: string; table: string };
}

/**
 * Prepare and validate Code Mode inputs for `sqlite_stats_hypothesis`.
 */
export async function prepareHypothesisCodeModeCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  input: HypothesisInput;
  rawExpectedMeanInput: unknown;
  unsplitTableCandidate: string | undefined;
}> {
  const pre = preprocessHypothesisPreSplit(params);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    HypothesisCodeModeValidationSchema.parse(params);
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
        /^(?:main|temp)$/i.test(
          unquoteIdentifier(String(rec["table"]).trim()).trim(),
        ))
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
  const input = HypothesisCodeModePostPreprocessSchema.parse(expanded);
  return { input, rawExpectedMeanInput, unsplitTableCandidate };
}

/**
 * Recover explicit-schema errors in Code Mode when `table.column` was split.
 */
export async function recoverHypothesisExplicitSchemaErr(
  adapter: SqliteAdapter,
  schemaInput: string,
  unsplitTableCandidate: string | undefined,
  schemaErr: unknown,
): Promise<never> {
  if (
    unsplitTableCandidate !== undefined &&
    schemaErr instanceof ResourceNotFoundError &&
    schemaErr.code === "TABLE_NOT_FOUND"
  ) {
    let unsplitExists = false;
    try {
      await resolveExplicitStatsSchemaTarget(
        adapter,
        schemaInput,
        unsplitTableCandidate,
        "*",
        true,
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

async function tryValidateHypTable(
  adapter: SqliteAdapter,
  table: string,
  verifyCols?: string[],
): Promise<{ schema: string; table: string } | undefined> {
  try {
    const check = await validateTableExists(adapter, table);
    if (verifyCols !== undefined && verifyCols.length > 0) {
      await validateColumnsExist(adapter, table, verifyCols);
    }
    return check;
  } catch {
    return undefined;
  }
}

async function recoverHypDottedSplitOption(
  adapter: SqliteAdapter,
  input: HypothesisInput,
  initial: Omit<HypothesisRecoveryState, "tableCheck">,
  splitSwapped: { table: string; column: string },
): Promise<HypothesisRecoveryState | undefined> {
  const { effectiveColumn, effectiveColumn2, effectiveGroupColumn } = initial;
  const needsSecondCol =
    (input.testType === "ttest_two" &&
      effectiveColumn2 === undefined &&
      effectiveGroupColumn === undefined) ||
    (input.testType === "chi_square" && effectiveGroupColumn === undefined);
  if (needsSecondCol) {
    const tableCheck = await tryValidateHypTable(adapter, splitSwapped.table);
    if (tableCheck !== undefined) {
      return {
        effectiveTable: splitSwapped.table,
        effectiveColumn: splitSwapped.column,
        effectiveColumn2:
          input.testType === "ttest_two" ? effectiveColumn : effectiveColumn2,
        effectiveGroupColumn:
          input.testType === "ttest_two"
            ? effectiveGroupColumn
            : effectiveColumn,
        tableCheck,
      };
    }
  } else if (
    input.testType === "ttest_one" &&
    effectiveColumn2 === undefined &&
    effectiveGroupColumn === undefined
  ) {
    const schemaTableCandidate = `${effectiveColumn.trim()}.${splitSwapped.table}`;
    const tableCheck = await tryValidateHypTable(adapter, schemaTableCandidate);
    if (tableCheck !== undefined) {
      return {
        effectiveTable: schemaTableCandidate,
        effectiveColumn: splitSwapped.column,
        effectiveColumn2,
        effectiveGroupColumn,
        tableCheck,
      };
    }
  }
  const swappedTable = `${splitSwapped.column}.${splitSwapped.table}`;
  const swappedCheck = await tryValidateHypTable(adapter, swappedTable);
  return swappedCheck !== undefined
    ? {
        effectiveTable: swappedTable,
        effectiveColumn,
        effectiveColumn2,
        effectiveGroupColumn,
        tableCheck: swappedCheck,
      }
    : undefined;
}

async function recoverHypDottedTable(
  adapter: SqliteAdapter,
  input: HypothesisInput,
  initial: Omit<HypothesisRecoveryState, "tableCheck">,
  err: unknown,
): Promise<HypothesisRecoveryState> {
  const {
    effectiveTable,
    effectiveColumn,
    effectiveColumn2,
    effectiveGroupColumn,
  } = initial;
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
  if (recombinedSplit !== null) {
    const tableCheck = await tryValidateHypTable(
      adapter,
      recombinedSplit.table,
      [recombinedSplit.column],
    );
    if (tableCheck !== undefined) {
      return {
        effectiveTable: recombinedSplit.table,
        effectiveColumn: recombinedSplit.column,
        effectiveColumn2,
        effectiveGroupColumn,
        tableCheck,
      };
    }
  }
  if (splitSwapped !== null) {
    const recovered = await recoverHypDottedSplitOption(
      adapter,
      input,
      initial,
      splitSwapped,
    );
    if (recovered !== undefined) return recovered;
  }
  throw err;
}

async function recoverHypPairCandidates(
  adapter: SqliteAdapter,
  firstTable: string,
  secondTable: string,
  resolvedCol: string,
  effectiveColumn2: string | undefined,
  effectiveGroupColumn: string | undefined,
  err: unknown,
): Promise<HypothesisRecoveryState> {
  const firstCheck = await tryValidateHypTable(adapter, firstTable);
  if (firstCheck !== undefined) {
    return {
      effectiveTable: firstTable,
      effectiveColumn: resolvedCol,
      effectiveColumn2,
      effectiveGroupColumn,
      tableCheck: firstCheck,
    };
  }
  const secondCheck = await tryValidateHypTable(adapter, secondTable);
  if (secondCheck !== undefined) {
    return {
      effectiveTable: secondTable,
      effectiveColumn: resolvedCol,
      effectiveColumn2,
      effectiveGroupColumn,
      tableCheck: secondCheck,
    };
  }
  throw err;
}

/**
 * Recover un-qualified Code Mode table lookup failures caused by dotted names or swapped args.
 */
export async function recoverHypothesisTableLookup(
  adapter: SqliteAdapter,
  input: HypothesisInput,
  initial: Omit<HypothesisRecoveryState, "tableCheck">,
  unsplitTableCandidate: string | undefined,
  err: unknown,
): Promise<HypothesisRecoveryState> {
  const {
    effectiveTable,
    effectiveColumn,
    effectiveColumn2,
    effectiveGroupColumn,
  } = initial;

  if (
    unsplitTableCandidate !== undefined &&
    (await tryValidateHypTable(adapter, unsplitTableCandidate)) !== undefined
  ) {
    throw new ValidationError(
      "column: Invalid input: expected string, received undefined",
      "VALIDATION_ERROR",
    );
  }

  if (effectiveTable.includes(".")) {
    return recoverHypDottedTable(adapter, input, initial, err);
  }

  if (effectiveColumn.includes(".")) {
    const splitCol =
      splitDottedTableColumn(effectiveColumn) ??
      splitDottedTableColumn(unquoteIdentifier(effectiveColumn));
    if (splitCol === null) throw err;
    return recoverHypPairCandidates(
      adapter,
      `${effectiveTable.trim()}.${splitCol.table}`,
      `${splitCol.table}.${effectiveTable.trim()}`,
      splitCol.column,
      effectiveColumn2,
      effectiveGroupColumn,
      err,
    );
  }

  if (
    input.testType === "ttest_one" &&
    (effectiveColumn2 !== undefined || effectiveGroupColumn !== undefined)
  ) {
    const secondCol = effectiveColumn2 ?? effectiveGroupColumn ?? "";
    return recoverHypPairCandidates(
      adapter,
      `${effectiveTable.trim()}.${effectiveColumn.trim()}`,
      `${effectiveColumn.trim()}.${effectiveTable.trim()}`,
      secondCol,
      undefined,
      undefined,
      err,
    );
  }

  throw err;
}
