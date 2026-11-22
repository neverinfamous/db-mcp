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
    const dottedCol =
      typeof directPre["column"] === "string" &&
      directPre["column"].includes(".")
        ? directPre["column"]
        : undefined;
    const dottedCol2 =
      typeof directPre["column2"] === "string" &&
      directPre["column2"].includes(".")
        ? directPre["column2"]
        : undefined;
    const dottedGroupCol =
      typeof directPre["groupColumn"] === "string" &&
      directPre["groupColumn"].includes(".")
        ? directPre["groupColumn"]
        : undefined;

    const firstDotted = dottedCol ?? dottedCol2 ?? dottedGroupCol;
    if (firstDotted !== undefined) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        firstDotted,
        schemaHint,
        false,
      );
      if (split !== null) {
        const copy: Record<string, unknown> = { ...directPre };
        copy["table"] = split.table;
        if (dottedCol !== undefined) {
          const splitCol1 = await resolveDottedWithOptionalSchema(
            adapter,
            dottedCol,
            schemaHint,
            false,
          );
          if (
            splitCol1 !== null &&
            normTableName(splitCol1.table) === normTableName(split.table)
          ) {
            copy["column"] = splitCol1.column;
          }
        }
        if (dottedCol2 !== undefined) {
          const splitCol2 = await resolveDottedWithOptionalSchema(
            adapter,
            dottedCol2,
            schemaHint,
            false,
          );
          if (
            splitCol2 !== null &&
            normTableName(splitCol2.table) === normTableName(split.table)
          ) {
            copy["column2"] = splitCol2.column;
          } else {
            const stripped = matchesResolvedTable(dottedCol2, split.table);
            if (stripped !== undefined) copy["column2"] = stripped;
          }
        }
        if (dottedGroupCol !== undefined) {
          const splitGrp = await resolveDottedWithOptionalSchema(
            adapter,
            dottedGroupCol,
            schemaHint,
            false,
          );
          if (
            splitGrp !== null &&
            normTableName(splitGrp.table) === normTableName(split.table)
          ) {
            copy["groupColumn"] = splitGrp.column;
          } else {
            const stripped = matchesResolvedTable(dottedGroupCol, split.table);
            if (stripped !== undefined) copy["groupColumn"] = stripped;
          }
        }
        candidateParams = copy;
      }
    }
  }

  return {
    input: HypothesisValidationSchema.parse(candidateParams),
    rawExpectedMeanInput,
  };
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
        isCodeMode,
      );
      effectiveTable = explicitTarget.effectiveTable;
      if (explicitTarget.effectiveColumn !== undefined) {
        effectiveColumn = explicitTarget.effectiveColumn;
      }
      tableCheck = explicitTarget.tableCheck;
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
  } else {
    try {
      tableCheck = await validateTableExists(
        adapter,
        effectiveTable,
        isCodeMode,
      );
    } catch (err: unknown) {
      if (!isCodeMode) {
        throw err;
      }
      const recovered = await recoverHypothesisTableLookup(
        adapter,
        input,
        {
          effectiveTable,
          effectiveColumn,
          effectiveColumn2,
          effectiveGroupColumn,
        },
        unsplitTableCandidate,
        err,
      );
      effectiveTable = recovered.effectiveTable;
      effectiveColumn = recovered.effectiveColumn;
      effectiveColumn2 = recovered.effectiveColumn2;
      effectiveGroupColumn = recovered.effectiveGroupColumn;
      tableCheck = recovered.tableCheck;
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
