/**
 * Parameter preprocessing, target resolution, and column validation
 * for `sqlite_stats_hypothesis`.
 */

import { validateColumnsExist, validateTableExists } from "../helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../basic-count-target.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../../utils/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import {
  HypothesisValidationSchema,
  preprocessHypothesisDirectBase,
  type HypothesisInput,
} from "../../../schemas/stats.js";
import {
  prepareHypothesisCodeModeCandidate,
  recoverHypothesisExplicitSchemaErr,
  recoverHypothesisTableLookup,
} from "./hypothesis-recovery.js";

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

const matchesResolvedTable = (
  val: unknown,
  resolvedTable: string,
): string | undefined => {
  if (typeof val !== "string") return undefined;
  const dotIdx = val.lastIndexOf(".");
  if (dotIdx <= 0) return undefined;
  const prefix = unquoteIdentifier(val.slice(0, dotIdx).trim()).trim().toLowerCase();
  const target = unquoteIdentifier(resolvedTable.trim()).trim().toLowerCase();
  return prefix === target ? val.slice(dotIdx + 1) : undefined;
};

const normTableName = (t: string): string =>
  unquoteIdentifier(t.trim()).trim().toLowerCase();

async function applyDirectDottedColumnSplit(
  adapter: SqliteAdapter,
  copy: Record<string, unknown>,
  key: "column" | "column2" | "groupColumn",
  dottedVal: string | undefined,
  resolvedTable: string,
  schemaHint: string | undefined,
  fallbackStrip: boolean,
): Promise<void> {
  if (dottedVal === undefined) return;
  const splitCol = await resolveDottedWithOptionalSchema(
    adapter,
    dottedVal,
    schemaHint,
    false,
  );
  if (
    splitCol !== null &&
    normTableName(splitCol.table) === normTableName(resolvedTable)
  ) {
    copy[key] = splitCol.column;
    return;
  }
  if (fallbackStrip) {
    const stripped = matchesResolvedTable(dottedVal, resolvedTable);
    if (stripped !== undefined) copy[key] = stripped;
  }
}

async function prepareDirectHypothesisCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{ input: HypothesisInput; rawExpectedMeanInput: unknown }> {
  const directPre = preprocessHypothesisDirectBase(params);
  const rawExpectedMeanInput = isRecord(directPre)
    ? directPre["expectedMean"]
    : undefined;
  let candidateParams: unknown = params;

  if (isRecord(directPre) && directPre["table"] === undefined) {
    const schemaHint =
      typeof directPre["schema"] === "string" &&
      directPre["schema"].trim() !== ""
        ? directPre["schema"]
        : undefined;
    const pickDotted = (key: string): string | undefined =>
      typeof directPre[key] === "string" && directPre[key].includes(".")
        ? directPre[key]
        : undefined;
    const dottedCol = pickDotted("column");
    const dottedCol2 = pickDotted("column2");
    const dottedGroupCol = pickDotted("groupColumn");
    const firstDotted = dottedCol ?? dottedCol2 ?? dottedGroupCol;
    if (firstDotted !== undefined) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        firstDotted,
        schemaHint,
        false,
      );
      if (split !== null) {
        const copy: Record<string, unknown> = { ...directPre, table: split.table };
        await applyDirectDottedColumnSplit(
          adapter,
          copy,
          "column",
          dottedCol,
          split.table,
          schemaHint,
          false,
        );
        await applyDirectDottedColumnSplit(
          adapter,
          copy,
          "column2",
          dottedCol2,
          split.table,
          schemaHint,
          true,
        );
        await applyDirectDottedColumnSplit(
          adapter,
          copy,
          "groupColumn",
          dottedGroupCol,
          split.table,
          schemaHint,
          true,
        );
        candidateParams = copy;
      }
    }
  }

  return {
    input: HypothesisValidationSchema.parse(candidateParams),
    rawExpectedMeanInput,
  };
}

async function resolveHypothesisTableState(
  adapter: SqliteAdapter,
  input: HypothesisInput,
  isCodeMode: boolean,
  unsplitTableCandidate: string | undefined,
): Promise<{
  effectiveTable: string;
  effectiveColumn: string;
  effectiveColumn2: string | undefined;
  effectiveGroupColumn: string | undefined;
  tableCheck: { schema: string; table: string };
}> {
  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        adapter,
        input.schema,
        input.table,
        input.column,
        isCodeMode,
      );
      return {
        effectiveTable: explicitTarget.effectiveTable,
        effectiveColumn: explicitTarget.effectiveColumn ?? input.column,
        effectiveColumn2: input.column2,
        effectiveGroupColumn: input.groupColumn,
        tableCheck: explicitTarget.tableCheck,
      };
    } catch (schemaErr: unknown) {
      if (isCodeMode) {
        return await recoverHypothesisExplicitSchemaErr(
          adapter,
          input.schema,
          unsplitTableCandidate,
          schemaErr,
        );
      }
      throw schemaErr;
    }
  }
  try {
    const tableCheck = await validateTableExists(
      adapter,
      input.table,
      isCodeMode,
    );
    return {
      effectiveTable: input.table,
      effectiveColumn: input.column,
      effectiveColumn2: input.column2,
      effectiveGroupColumn: input.groupColumn,
      tableCheck,
    };
  } catch (err: unknown) {
    if (!isCodeMode) throw err;
    return recoverHypothesisTableLookup(
      adapter,
      input,
      {
        effectiveTable: input.table,
        effectiveColumn: input.column,
        effectiveColumn2: input.column2,
        effectiveGroupColumn: input.groupColumn,
      },
      unsplitTableCandidate,
      err,
    );
  }
}

export async function resolveHypothesisInputAndTarget(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<ResolvedHypothesisTarget> {
  let input: HypothesisInput;
  let rawExpectedMeanInput: unknown;
  let unsplitTableCandidate: string | undefined;

  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (isCodeMode) {
    const prepared = await prepareHypothesisCodeModeCandidate(adapter, params);
    input = prepared.input;
    rawExpectedMeanInput = prepared.rawExpectedMeanInput;
    unsplitTableCandidate = prepared.unsplitTableCandidate;
  } else {
    const prepared = await prepareDirectHypothesisCandidate(adapter, params);
    input = prepared.input;
    rawExpectedMeanInput = prepared.rawExpectedMeanInput;
  }

  const {
    effectiveTable,
    effectiveColumn,
    effectiveColumn2,
    effectiveGroupColumn,
    tableCheck,
  } = await resolveHypothesisTableState(
    adapter,
    input,
    isCodeMode,
    unsplitTableCandidate,
  );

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
    isCodeMode,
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
