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
    const directPre = preprocessRegressionDirectBase(params);
    let candidateParams: unknown = params;
    if (isRecord(directPre)) {
      if (Array.isArray(directPre["columns"])) {
        if (
          directPre["columns"].length !== 2 &&
          (directPre["xColumn"] === undefined ||
            directPre["yColumn"] === undefined)
        ) {
          throw new ValidationError(
            "'columns' must contain exactly 2 column names for regression",
            "VALIDATION_ERROR",
          );
        }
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
    }
    input = RegressionValidationSchema.parse(candidateParams);
  }

  let effectiveTable = input.table;
  let effectiveXCol = input.xColumn;
  let effectiveYCol = input.yColumn;
  let tableCheck: { schema: string; table: string };

  if (input.schema !== undefined) {
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        adapter,
        input.schema,
        effectiveTable,
        effectiveXCol,
        isCodeMode,
      );
      effectiveTable = explicitTarget.effectiveTable;
      if (explicitTarget.effectiveColumn !== undefined) {
        effectiveXCol = explicitTarget.effectiveColumn;
      }
      tableCheck = explicitTarget.tableCheck;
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
            input.schema,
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
      const recovered = await recoverRegressionCodeModeTableTarget(
        adapter,
        rec,
        effectiveTable,
        effectiveXCol,
        effectiveYCol,
        unsplitTableCandidate,
        err,
      );
      tableCheck = recovered.tableCheck;
      effectiveTable = recovered.effectiveTable;
      effectiveXCol = recovered.effectiveXCol;
      effectiveYCol = recovered.effectiveYCol;
    }
  }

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
