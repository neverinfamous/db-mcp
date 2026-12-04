import {
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  extractBareColumnName,
} from "./helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import {
  prepareCorrelationCodeModeCandidate,
  recoverCorrelationCodeModeTableTarget,
} from "./correlation-recovery.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  parseCorrelationColumnsList,
  splitCommaCorrelationColumns,
} from "../../schemas/stats/percentile-corr-preprocess.js";
import {
  CorrelationValidationSchema,
  CorrelationCodeModeValidationSchema,
  preprocessCorrelationDirectBase,
  type CorrelationInput,
} from "../../schemas/stats.js";

export type { CorrelationInput };

export const splitCommaColumns = splitCommaCorrelationColumns;
export const parseCorrelationColumns = parseCorrelationColumnsList;

async function prepareDirectCorrelationInput(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<CorrelationInput> {
  const directPre = preprocessCorrelationDirectBase(params);
  let candidateParams: unknown = params;
  if (
    isRecord(directPre) &&
    Array.isArray(directPre["columns"]) &&
    directPre["columns"].length !== 2 &&
    (directPre["column1"] === undefined || directPre["column2"] === undefined)
  ) {
    throw new ValidationError(
      "'columns' must contain exactly 2 column names for correlation",
      "VALIDATION_ERROR",
    );
  }
  if (isRecord(directPre) && directPre["table"] === undefined) {
    if (
      typeof directPre["column1"] === "string" &&
      directPre["column1"].includes(".")
    ) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        directPre["column1"],
        directPre["schema"],
        false,
      );
      if (split !== null) {
        candidateParams = {
          ...directPre,
          table: split.table,
          column1: split.column,
        };
      }
    } else if (
      typeof directPre["column2"] === "string" &&
      directPre["column2"].includes(".")
    ) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        directPre["column2"],
        directPre["schema"],
        false,
      );
      if (split !== null) {
        candidateParams = {
          ...directPre,
          table: split.table,
          column2: split.column,
        };
      }
    }
  }
  return CorrelationValidationSchema.parse(candidateParams);
}

async function resolveCorrelationTargetWithSchema(
  adapter: SqliteAdapter,
  schema: string,
  effectiveTable: string,
  effectiveCol1: string,
  effectiveCol2: string,
  isCodeMode: boolean,
  unsplitTableCandidate: string | undefined,
): Promise<{
  tableCheck: { schema: string; table: string };
  effectiveTable: string;
  effectiveCol1: string;
  effectiveCol2: string;
}> {
  try {
    const explicitTarget = await resolveExplicitStatsSchemaTarget(
      adapter,
      schema,
      effectiveTable,
      effectiveCol1,
      isCodeMode,
    );
    return {
      effectiveTable: explicitTarget.effectiveTable,
      effectiveCol1: explicitTarget.effectiveColumn ?? effectiveCol1,
      effectiveCol2,
      tableCheck: explicitTarget.tableCheck,
    };
  } catch (schemaErr: unknown) {
    if (
      isCodeMode &&
      unsplitTableCandidate !== undefined &&
      schemaErr instanceof ResourceNotFoundError &&
      schemaErr.code === "TABLE_NOT_FOUND"
    ) {
      let unsplitExists = false;
      try {
        await resolveExplicitStatsSchemaTarget(
          adapter,
          schema,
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
          "column2: Invalid input: expected string, received undefined",
        );
      }
    }
    throw schemaErr;
  }
}

export async function resolveCorrelationInputAndColumns(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<{
  input: CorrelationInput;
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
  bareCol1: string;
  bareCol2: string;
}> {
  let input: CorrelationInput;
  let unsplitTableCandidate: string | undefined;

  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (isCodeMode) {
    const prepared = await prepareCorrelationCodeModeCandidate(adapter, params);
    unsplitTableCandidate = prepared.unsplitTableCandidate;
    input = CorrelationCodeModeValidationSchema.parse(prepared.rec);
  } else {
    input = await prepareDirectCorrelationInput(adapter, params);
  }

  let effectiveTable = input.table;
  let effectiveCol1 = input.column1;
  let effectiveCol2 = input.column2;
  let tableCheck: { schema: string; table: string };

  if (input.schema !== undefined) {
    const resolved = await resolveCorrelationTargetWithSchema(
      adapter,
      input.schema,
      effectiveTable,
      effectiveCol1,
      effectiveCol2,
      isCodeMode,
      unsplitTableCandidate,
    );
    effectiveTable = resolved.effectiveTable;
    effectiveCol1 = resolved.effectiveCol1;
    effectiveCol2 = resolved.effectiveCol2;
    tableCheck = resolved.tableCheck;
  } else {
    try {
      tableCheck = await validateTableExists(adapter, effectiveTable, isCodeMode);
    } catch (tableErr: unknown) {
      if (!isCodeMode) throw tableErr;
      const recovered = await recoverCorrelationCodeModeTableTarget(
        adapter,
        effectiveTable,
        effectiveCol1,
        effectiveCol2,
        unsplitTableCandidate,
        tableErr,
      );
      tableCheck = recovered.tableCheck;
      effectiveTable = recovered.effectiveTable;
      effectiveCol1 = recovered.effectiveCol1;
      effectiveCol2 = recovered.effectiveCol2;
    }
  }

  const [resolvedCol1, resolvedCol2] = await validateColumnsExist(
    adapter,
    effectiveTable,
    [effectiveCol1, effectiveCol2],
    isCodeMode,
  );
  const bareCol1 =
    resolvedCol1 ??
    extractBareColumnName(effectiveCol1, tableCheck.table, tableCheck.schema);
  await validateNumericColumn(adapter, effectiveTable, effectiveCol1, isCodeMode);
  const bareCol2 =
    resolvedCol2 ??
    extractBareColumnName(effectiveCol2, tableCheck.table, tableCheck.schema);
  await validateNumericColumn(adapter, effectiveTable, effectiveCol2, isCodeMode);

  input.column1 = effectiveCol1;
  input.column2 = effectiveCol2;
  return { input, effectiveTable, tableCheck, bareCol1, bareCol2 };
}
