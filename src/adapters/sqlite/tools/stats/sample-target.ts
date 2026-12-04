/**
 * Input & Target Resolution for `sqlite_stats_sample`.
 *
 * Gates Code Mode container/positional/table-splitting/swapped-schema heuristics
 * behind `isCodeMode === true`; Direct MCP validates documented inputs strictly.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isBlankIdentifierValue } from "../../../../utils/zod-helpers.js";
import { INVALID_STATS_INPUT } from "../../schemas/stats/basic-count-direct-preprocess.js";
import {
  StatsSampleValidationSchema,
  preprocessSampleDirectParams,
  type StatsSampleInput,
} from "../../schemas/stats.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import { validateColumnExists, validateTableExists } from "./helpers.js";
import {
  fmtSampleIdentifierPart,
  prepareCodeModeSampleCandidate,
  recoverSampleExplicitSchemaErr,
  recoverSampleStrataErr,
  recoverSampleTableLookup,
  splitSampleTargetWithOuterUnwrap,
} from "./sample-recovery.js";

export { splitSampleTargetWithOuterUnwrap };

async function prepareDirectSampleCandidate(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<StatsSampleInput> {
  const directPre = preprocessSampleDirectParams(params);
  if (directPre === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid statsSample parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  let candidateParams: unknown = directPre;

  if (isRecord(directPre) && directPre["table"] === undefined) {
    const strataRef =
      typeof directPre["strataColumn"] === "string"
        ? directPre["strataColumn"]
        : undefined;
    const schemaHint =
      typeof directPre["schema"] === "string" &&
      directPre["schema"].trim() !== ""
        ? directPre["schema"]
        : undefined;
    if (
      strataRef !== undefined &&
      strataRef.includes(".") &&
      !strataRef.includes(",") &&
      !isBlankIdentifierValue(strataRef)
    ) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        strataRef.trim(),
        schemaHint,
        false,
      );
      if (split !== null) {
        candidateParams = {
          ...directPre,
          table: split.table,
          strataColumn: split.column,
        };
      }
    }
  }

  return StatsSampleValidationSchema.parse(candidateParams);
}

async function resolveSampleTableStep(
  adapter: SqliteAdapter,
  input: StatsSampleInput,
  isCodeMode: boolean,
  unsplitTableCandidate: string | undefined,
): Promise<{ tableCheck: { schema: string; table: string }; outputTableName: string }> {
  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        adapter,
        input.schema,
        input.table,
        input.strataColumn,
        isCodeMode,
      );
      input.table = explicitTarget.effectiveTable;
      const tableCheck = explicitTarget.tableCheck;
      if (explicitTarget.effectiveColumn !== undefined) {
        if (
          input.strataColumn === undefined &&
          input.method !== "stratified" &&
          input.selectColumns === undefined
        ) {
          input.selectColumns = [explicitTarget.effectiveColumn];
        } else {
          input.strataColumn = explicitTarget.effectiveColumn;
        }
      }
      const outputTableName =
        tableCheck.schema.toLowerCase() === "main"
          ? tableCheck.table
          : `${fmtSampleIdentifierPart(tableCheck.schema)}.${fmtSampleIdentifierPart(tableCheck.table)}`;
      return { tableCheck, outputTableName };
    } catch (schemaErr: unknown) {
      if (isCodeMode) {
        return await recoverSampleExplicitSchemaErr(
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
    const tableCheck = await validateTableExists(adapter, input.table, isCodeMode);
    return { tableCheck, outputTableName: input.table };
  } catch (err: unknown) {
    if (!isCodeMode) throw err;
    const tableCheck = await recoverSampleTableLookup(
      adapter,
      input,
      unsplitTableCandidate,
      err,
    );
    return { tableCheck, outputTableName: input.table };
  }
}

export async function resolveSampleInputAndTarget(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<{
  input: StatsSampleInput;
  outputTableName: string;
  tableCheck: { schema: string; table: string };
  resolvedStrataCol: string | undefined;
}> {
  let input: StatsSampleInput;
  let unsplitTableCandidate: string | undefined;

  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (isCodeMode) {
    const prepared = await prepareCodeModeSampleCandidate(adapter, params);
    input = prepared.input;
    unsplitTableCandidate = prepared.unsplitTableCandidate;
  } else {
    input = await prepareDirectSampleCandidate(adapter, params);
  }

  let { tableCheck, outputTableName } = await resolveSampleTableStep(
    adapter,
    input,
    isCodeMode,
    unsplitTableCandidate,
  );

  let resolvedStrataCol: string | undefined;
  if (input.method === "stratified") {
    if (input.strataColumn === undefined || input.strataColumn === "") {
      throw new ValidationError(
        "strataColumn is required when method is 'stratified'",
        "VALIDATION_ERROR",
      );
    }
    try {
      resolvedStrataCol = await validateColumnExists(
        adapter,
        input.table,
        input.strataColumn,
        isCodeMode,
      );
    } catch (strataErr: unknown) {
      if (!isCodeMode) throw strataErr;
      const recovered = await recoverSampleStrataErr(
        adapter,
        input,
        tableCheck,
        input.strataColumn,
        strataErr,
      );
      tableCheck = recovered.tableCheck;
      outputTableName = recovered.outputTableName;
      resolvedStrataCol = recovered.resolvedStrataCol;
    }
  }

  return { input, outputTableName, tableCheck, resolvedStrataCol };
}
