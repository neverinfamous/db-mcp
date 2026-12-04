import {
  validateColumnsExist,
  validateTableExists,
  validateNumericColumn,
  extractBareColumnName,
  type VALID_STAT_TYPES,
} from "./helpers.js";
import {
  recoverGroupByTableTarget,
  recoverGroupByColumns,
} from "./group-by-recovery.js";
import {
  parseValidStatType,
  prepareCodeModeGroupByCandidate,
  prepareDirectGroupByCandidate,
  resolveGroupBySchemaTarget,
} from "./group-by-resolution-helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  GroupByStatsValidationSchema,
  GroupByStatsCodeModeValidationSchema,
  type GroupByStatsInput,
} from "../../schemas/stats.js";

export type { GroupByStatsInput };

async function resolveGroupByTableState(
  adapter: SqliteAdapter,
  input: GroupByStatsInput,
  validStatType: (typeof VALID_STAT_TYPES)[number],
  tableName: string,
  isCodeMode: boolean,
  unsplitTableOrColumnInput: string | undefined,
): Promise<{
  tableCheck: { schema: string; table: string };
  effectiveTable: string;
  effectiveRawValueCol: string | undefined;
  effectiveGroupByCol: string | undefined;
  effectiveOrderBy: GroupByStatsInput["orderBy"];
  effectiveOrderDirection: GroupByStatsInput["orderDirection"];
}> {
  if (input.schema !== undefined) {
    const schemaTarget = await resolveGroupBySchemaTarget(
      adapter,
      input.schema,
      tableName,
      input.valueColumn,
      input.groupByColumn,
      validStatType,
      isCodeMode,
      unsplitTableOrColumnInput,
    );
    return {
      ...schemaTarget,
      effectiveOrderBy: input.orderBy,
      effectiveOrderDirection: input.orderDirection,
    };
  }
  try {
    const tableCheck = await validateTableExists(
      adapter,
      tableName,
      isCodeMode,
    );
    return {
      tableCheck,
      effectiveTable: tableName,
      effectiveRawValueCol: input.valueColumn,
      effectiveGroupByCol: input.groupByColumn,
      effectiveOrderBy: input.orderBy,
      effectiveOrderDirection: input.orderDirection,
    };
  } catch (tableErr: unknown) {
    if (!isCodeMode) throw tableErr;
    return recoverGroupByTableTarget(
      adapter,
      {
        input,
        validStatType,
        unsplitTableOrColumnInput,
        effectiveTable: tableName,
        effectiveRawValueCol: input.valueColumn,
        effectiveGroupByCol: input.groupByColumn,
        effectiveOrderBy: input.orderBy,
        effectiveOrderDirection: input.orderDirection,
      },
      tableErr,
    );
  }
}

async function assertAndValidateNumericGroupByCol(
  adapter: SqliteAdapter,
  effectiveTable: string,
  validStatType: (typeof VALID_STAT_TYPES)[number],
  valueCol: string,
  isCodeMode: boolean,
): Promise<void> {
  if (validStatType === "count") return;
  if (valueCol === "*" || valueCol === "1") {
    throw new ValidationError(
      `Statistic '${validStatType}' requires a specific valueColumn to be specified (cannot use ${valueCol})`,
      "VALIDATION_ERROR",
      {
        suggestion:
          "Provide a specific numeric column name when using statistics other than 'count'",
      },
    );
  }
  await validateNumericColumn(adapter, effectiveTable, valueCol, isCodeMode);
}

async function resolveGroupByValidatedColumns(
  adapter: SqliteAdapter,
  input: GroupByStatsInput,
  validStatType: (typeof VALID_STAT_TYPES)[number],
  initialTable: string,
  initialTableCheck: { schema: string; table: string },
  effectiveRawValueCol: string | undefined,
  initialGroupByCol: string,
  initialValueCol: string,
  isCodeMode: boolean,
): Promise<{
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
  resolvedGroupByCol: string;
  resolvedValueCol: string;
  requestedValueCol: string;
}> {
  let effectiveTable = initialTable;
  let tableCheck = initialTableCheck;
  let effectiveGroupByCol = initialGroupByCol;
  let valueCol = initialValueCol;
  if (
    valueCol !== "*" &&
    valueCol !== "1" &&
    !/["'`\]]\s*$/.test(valueCol) &&
    extractBareColumnName(valueCol, tableCheck.table, tableCheck.schema) === "*"
  ) {
    valueCol = "*";
  }

  const colsToValidate = [effectiveGroupByCol];
  if (valueCol !== "*" && valueCol !== "1") {
    colsToValidate.push(valueCol);
  }
  let resolvedCols: string[];
  try {
    resolvedCols = await validateColumnsExist(
      adapter,
      effectiveTable,
      colsToValidate,
      isCodeMode,
    );
  } catch (colErr: unknown) {
    if (!isCodeMode) throw colErr;
    const recoveredCols = await recoverGroupByColumns(
      adapter,
      {
        input,
        validStatType,
        effectiveTable,
        tableCheck,
        effectiveRawValueCol,
        effectiveGroupByCol,
        valueCol,
      },
      colErr,
    );
    resolvedCols = recoveredCols.resolvedCols;
    effectiveTable = recoveredCols.effectiveTable;
    tableCheck = recoveredCols.tableCheck;
    effectiveGroupByCol = recoveredCols.effectiveGroupByCol;
    valueCol = recoveredCols.valueCol;
  }

  await assertAndValidateNumericGroupByCol(
    adapter,
    effectiveTable,
    validStatType,
    valueCol,
    isCodeMode,
  );

  return {
    effectiveTable,
    tableCheck,
    resolvedGroupByCol: resolvedCols[0] ?? effectiveGroupByCol,
    resolvedValueCol:
      valueCol !== "*" && valueCol !== "1" ? (resolvedCols[1] ?? valueCol) : valueCol,
    requestedValueCol: valueCol,
  };
}

export async function resolveGroupByInputAndTarget(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode = false,
): Promise<{
  input: GroupByStatsInput;
  statType: (typeof VALID_STAT_TYPES)[number];
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
  resolvedGroupByCol: string;
  resolvedValueCol: string;
  requestedValueCol: string;
  effectiveOrderBy: GroupByStatsInput["orderBy"];
  effectiveOrderDirection: GroupByStatsInput["orderDirection"];
}> {
  const { candidateParams, unsplitTableOrColumnInput } = isCodeMode
    ? await prepareCodeModeGroupByCandidate(adapter, params)
    : await prepareDirectGroupByCandidate(adapter, params);

  const input = isCodeMode
    ? GroupByStatsCodeModeValidationSchema.parse(candidateParams)
    : GroupByStatsValidationSchema.parse(candidateParams);

  const validStatType = parseValidStatType(input.stat ?? "count", isCodeMode);
  if (input.table === undefined || input.table === null) {
    throw new ValidationError("table (or tableName) is required");
  }

  const tableState = await resolveGroupByTableState(
    adapter,
    input,
    validStatType,
    input.table,
    isCodeMode,
    unsplitTableOrColumnInput,
  );
  const {
    effectiveRawValueCol,
    effectiveGroupByCol,
    effectiveOrderBy,
    effectiveOrderDirection,
  } = tableState;

  if (
    (effectiveRawValueCol === undefined || effectiveRawValueCol === null) &&
    validStatType !== "count"
  ) {
    throw new ValidationError("valueColumn (or column) is required");
  }
  if (effectiveGroupByCol === undefined || effectiveGroupByCol === null) {
    throw new ValidationError("groupByColumn (or groupBy) is required");
  }

  const initialValueCol =
    (effectiveRawValueCol === undefined || effectiveRawValueCol === null) &&
    validStatType === "count"
      ? "*"
      : effectiveRawValueCol;
  if (initialValueCol === undefined || initialValueCol === null) {
    throw new ValidationError("valueColumn (or column) is required");
  }

  const validatedCols = await resolveGroupByValidatedColumns(
    adapter,
    input,
    validStatType,
    tableState.effectiveTable,
    tableState.tableCheck,
    effectiveRawValueCol,
    effectiveGroupByCol,
    initialValueCol,
    isCodeMode,
  );

  return {
    input,
    statType: validStatType,
    ...validatedCols,
    effectiveOrderBy,
    effectiveOrderDirection,
  };
}
