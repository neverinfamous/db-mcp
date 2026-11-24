import {
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  extractBareColumnName,
} from "../helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../basic-count-target.js";
import {
  prepareRegressionCodeModeCandidate,
  recoverRegressionCodeModeTableTarget,
} from "./regression-recovery.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import {
  parseRegressionColumnsList,
  splitCommaRegressionColumns,
} from "../../../schemas/stats/outliers-reg-preprocess.js";
import {
  RegressionCodeModeValidationSchema,
  RegressionValidationSchema,
  preprocessRegressionDirectBase,
  type RegressionInput,
} from "../../../schemas/stats.js";

export type { RegressionInput };

export const splitCommaColumns = splitCommaRegressionColumns;
export const parseRegressionColumns = parseRegressionColumnsList;

async function parseDirectRegressionInput(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<RegressionInput> {
  const directPre = preprocessRegressionDirectBase(params);
  let candidateParams: unknown = params;
  if (!isRecord(directPre)) {
    return RegressionValidationSchema.parse(candidateParams);
  }
  if (
    Array.isArray(directPre["columns"]) &&
    directPre["columns"].length !== 2 &&
    (directPre["xColumn"] === undefined || directPre["yColumn"] === undefined)
  ) {
    throw new ValidationError(
      "'columns' must contain exactly 2 column names for regression",
      "VALIDATION_ERROR",
    );
  }
  if (directPre["table"] === undefined) {
    const schemaHint =
      typeof directPre["schema"] === "string" &&
      directPre["schema"].trim() !== ""
        ? directPre["schema"]
        : undefined;
    if (
      typeof directPre["xColumn"] === "string" &&
      directPre["xColumn"].includes(".")
    ) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        directPre["xColumn"],
        schemaHint,
        false,
      );
      if (split !== null) {
        candidateParams = {
          ...directPre,
          table: split.table,
          xColumn: split.column,
        };
      }
    } else if (
      typeof directPre["yColumn"] === "string" &&
      directPre["yColumn"].includes(".")
    ) {
      const split = await resolveDottedWithOptionalSchema(
        adapter,
        directPre["yColumn"],
        schemaHint,
        false,
      );
      if (split !== null) {
        candidateParams = {
          ...directPre,
          table: split.table,
          yColumn: split.column,
        };
      }
    }
  }
  return RegressionValidationSchema.parse(candidateParams);
}

async function resolveExplicitRegressionSchema(
  adapter: SqliteAdapter,
  schema: string,
  effectiveTable: string,
  effectiveXCol: string,
  unsplitTableCandidate: string | undefined,
  isCodeMode: boolean,
): Promise<{
  tableCheck: { schema: string; table: string };
  effectiveTable: string;
  effectiveXCol: string;
}> {
  try {
    const explicitTarget = await resolveExplicitStatsSchemaTarget(
      adapter,
      schema,
      effectiveTable,
      effectiveXCol,
      isCodeMode,
    );
    return {
      tableCheck: explicitTarget.tableCheck,
      effectiveTable: explicitTarget.effectiveTable,
      effectiveXCol: explicitTarget.effectiveColumn ?? effectiveXCol,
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
          "yColumn: Invalid input: expected string, received undefined",
          "VALIDATION_ERROR",
        );
      }
    }
    throw schemaErr;
  }
}

async function resolveRegressionTableTarget(
  adapter: SqliteAdapter,
  input: RegressionInput,
  rec: Record<string, unknown>,
  unsplitTableCandidate: string | undefined,
  isCodeMode: boolean,
): Promise<{
  effectiveTable: string;
  effectiveXCol: string;
  effectiveYCol: string;
  tableCheck: { schema: string; table: string };
}> {
  const effectiveTable = input.table;
  const effectiveXCol = input.xColumn;
  const effectiveYCol = input.yColumn;

  if (input.schema !== undefined) {
    const resolved = await resolveExplicitRegressionSchema(
      adapter,
      input.schema,
      effectiveTable,
      effectiveXCol,
      unsplitTableCandidate,
      isCodeMode,
    );
    return {
      effectiveTable: resolved.effectiveTable,
      effectiveXCol: resolved.effectiveXCol,
      effectiveYCol,
      tableCheck: resolved.tableCheck,
    };
  }
  try {
    const tableCheck = await validateTableExists(
      adapter,
      effectiveTable,
      isCodeMode,
    );
    return { effectiveTable, effectiveXCol, effectiveYCol, tableCheck };
  } catch (err: unknown) {
    if (!isCodeMode) throw err;
    return await recoverRegressionCodeModeTableTarget(
      adapter,
      rec,
      effectiveTable,
      effectiveXCol,
      effectiveYCol,
      unsplitTableCandidate,
      err,
    );
  }
}

export async function resolveRegressionInputAndColumns(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<{
  input: RegressionInput;
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
  xColumnName: string;
  yColumnName: string;
}> {
  let input: RegressionInput;
  let rec: Record<string, unknown> = {};
  let unsplitTableCandidate: string | undefined;

  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (isCodeMode) {
    const prepared = await prepareRegressionCodeModeCandidate(adapter, params);
    rec = prepared.rec;
    unsplitTableCandidate = prepared.unsplitTableCandidate;
    input = RegressionCodeModeValidationSchema.parse(rec);
  } else {
    input = await parseDirectRegressionInput(adapter, params);
  }

  const { effectiveTable, effectiveXCol, effectiveYCol, tableCheck } =
    await resolveRegressionTableTarget(
      adapter,
      input,
      rec,
      unsplitTableCandidate,
      isCodeMode,
    );

  input.table = effectiveTable;
  input.xColumn = effectiveXCol;
  input.yColumn = effectiveYCol;

  const [resolvedXCol, resolvedYCol] = await validateColumnsExist(
    adapter,
    effectiveTable,
    [effectiveXCol, effectiveYCol],
    isCodeMode,
  );
  const xColumnName =
    resolvedXCol ??
    extractBareColumnName(effectiveXCol, tableCheck.table, tableCheck.schema);
  const yColumnName =
    resolvedYCol ??
    extractBareColumnName(effectiveYCol, tableCheck.table, tableCheck.schema);

  await validateNumericColumn(
    adapter,
    effectiveTable,
    effectiveXCol,
    isCodeMode,
  );
  await validateNumericColumn(
    adapter,
    effectiveTable,
    effectiveYCol,
    isCodeMode,
  );

  return { input, effectiveTable, tableCheck, xColumnName, yColumnName };
}
