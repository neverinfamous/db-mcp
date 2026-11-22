import {
  validateColumnsExist,
  validateTableExists,
  validateNumericColumn,
  extractBareColumnName,
  VALID_STAT_TYPES,
  splitDottedTableColumn,
  unwrapStatsTupleOrMapParams,
} from "./helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import {
  recoverGroupByTableTarget,
  recoverGroupByColumns,
} from "./group-by-recovery.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  hasDeepDirtyStatsValue,
} from "../../schemas/stats/basic-count-direct-preprocess.js";
import {
  GroupByStatsValidationSchema,
  GroupByStatsCodeModeValidationSchema,
  preprocessGroupByStatsDirectBase,
  preprocessGroupByStatsCodeModeInput,
  type GroupByStatsInput,
} from "../../schemas/stats.js";

export type { GroupByStatsInput };

const STAT_SYNONYMS: Record<string, (typeof VALID_STAT_TYPES)[number]> = {
  mean: "avg",
  average: "avg",
  cnt: "count",
  total: "sum",
  minimum: "min",
  maximum: "max",
};

const isUnsetStr = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" &&
    v
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim() === "");

async function prepareGroupByCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<{
  candidateParams: unknown;
  unsplitTableOrColumnInput: string | undefined;
}> {
  if (!isCodeMode) {
    const directPre = preprocessGroupByStatsDirectBase(params);
    let candidateParams: unknown = params;
    if (isRecord(directPre) && directPre["table"] === undefined) {
      const schemaHint = directPre["schema"];
      if (
        typeof directPre["valueColumn"] === "string" &&
        directPre["valueColumn"].includes(".")
      ) {
        const split = await resolveDottedWithOptionalSchema(
          adapter,
          directPre["valueColumn"],
          schemaHint,
          false,
        );
        if (split !== null) {
          candidateParams = {
            ...directPre,
            table: split.table,
            valueColumn: split.column,
          };
        }
      } else if (
        typeof directPre["groupByColumn"] === "string" &&
        directPre["groupByColumn"].includes(".")
      ) {
        const split = await resolveDottedWithOptionalSchema(
          adapter,
          directPre["groupByColumn"],
          schemaHint,
          false,
        );
        if (split !== null) {
          candidateParams = {
            ...directPre,
            table: split.table,
            groupByColumn: split.column,
          };
        }
      }
    }
    return { candidateParams, unsplitTableOrColumnInput: undefined };
  }

  if (hasDeepDirtyStatsValue(params, true)) {
    return {
      candidateParams: INVALID_STATS_INPUT,
      unsplitTableOrColumnInput: undefined,
    };
  }
  const unwrapped = unwrapStatsTupleOrMapParams(params, "statsGroupBy");
  const preNormalized = preprocessGroupByStatsCodeModeInput(unwrapped);
  let unsplitTableOrColumnInput: string | undefined;
  let candidateParams: unknown = preNormalized;
  if (isRecord(preNormalized) && isUnsetStr(preNormalized["table"])) {
    const rec: Record<string, unknown> = { ...preNormalized };
    const schemaHint = rec["schema"];
    const valColCand = rec["valueColumn"];
    const grpColCand = rec["groupByColumn"];
    if (typeof valColCand === "string" && valColCand.includes(".")) {
      const split =
        (await resolveDottedWithOptionalSchema(
          adapter,
          valColCand,
          schemaHint,
        )) ??
        (typeof grpColCand === "string" && grpColCand.includes(".")
          ? null
          : (splitDottedTableColumn(valColCand) ??
            splitDottedTableColumn(unquoteIdentifier(valColCand))));
      if (split !== null) {
        unsplitTableOrColumnInput = valColCand;
        rec["table"] = split.table;
        rec["valueColumn"] = split.column;
      }
    }
    if (
      isUnsetStr(rec["table"]) &&
      typeof grpColCand === "string" &&
      grpColCand.includes(".")
    ) {
      const split =
        (await resolveDottedWithOptionalSchema(
          adapter,
          grpColCand,
          schemaHint,
        )) ??
        splitDottedTableColumn(grpColCand) ??
        splitDottedTableColumn(unquoteIdentifier(grpColCand));
      if (split !== null) {
        unsplitTableOrColumnInput = grpColCand;
        rec["table"] = split.table;
        rec["groupByColumn"] = split.column;
      }
    }
    candidateParams = rec;
  }
  return { candidateParams, unsplitTableOrColumnInput };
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
  const { candidateParams, unsplitTableOrColumnInput } =
    await prepareGroupByCandidate(adapter, params, isCodeMode);

  const input = isCodeMode
    ? GroupByStatsCodeModeValidationSchema.parse(candidateParams)
    : GroupByStatsValidationSchema.parse(candidateParams);

  const tableName = input.table;
  const rawValueCol = input.valueColumn;
  const groupByCol = input.groupByColumn;
  const rawStat = input.stat ?? "count";
  const statType = isCodeMode
    ? (() => {
        const trimmed = rawStat
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim()
          .toLowerCase();
        return STAT_SYNONYMS[trimmed] ?? trimmed;
      })()
    : rawStat;

  // Handler-side enum validation (schema uses z.string() to prevent raw MCP -32602)
  if (
    !VALID_STAT_TYPES.includes(statType as (typeof VALID_STAT_TYPES)[number])
  ) {
    throw new ValidationError(
      `Invalid stat '${rawStat}'. Must be one of: ${VALID_STAT_TYPES.join(", ")}`,
    );
  }
  const validStatType = statType as (typeof VALID_STAT_TYPES)[number];

  if (tableName === undefined || tableName === null)
    throw new ValidationError("table (or tableName) is required");

  let effectiveTable = tableName;
  let effectiveRawValueCol = rawValueCol;
  let effectiveGroupByCol = groupByCol;
  let effectiveOrderBy = input.orderBy;
  let effectiveOrderDirection = input.orderDirection;
  let tableCheck: { schema: string; table: string };
  if (input.schema !== undefined) {
    const needsColFromTable =
      isCodeMode &&
      effectiveTable.includes(".") &&
      ((effectiveGroupByCol === undefined && validStatType === "count") ||
        ((effectiveRawValueCol === undefined ||
          effectiveRawValueCol === "1" ||
          effectiveRawValueCol === "*") &&
          validStatType !== "count"));
    try {
      const explicitTarget = await resolveExplicitStatsSchemaTarget(
        adapter,
        input.schema,
        effectiveTable,
        needsColFromTable ? undefined : "*",
        isCodeMode,
      );
      effectiveTable = explicitTarget.effectiveTable;
      if (
        isCodeMode &&
        explicitTarget.effectiveColumn !== undefined &&
        explicitTarget.effectiveColumn !== "*"
      ) {
        if (effectiveGroupByCol === undefined && validStatType === "count") {
          effectiveGroupByCol = explicitTarget.effectiveColumn;
        } else if (
          effectiveRawValueCol === undefined ||
          (validStatType !== "count" &&
            (effectiveRawValueCol === "1" || effectiveRawValueCol === "*"))
        ) {
          effectiveRawValueCol = explicitTarget.effectiveColumn;
        }
      }
      tableCheck = explicitTarget.tableCheck;
    } catch (schemaErr: unknown) {
      if (
        isCodeMode &&
        unsplitTableOrColumnInput !== undefined &&
        schemaErr instanceof ResourceNotFoundError &&
        schemaErr.code === "TABLE_NOT_FOUND"
      ) {
        let unsplitExists = false;
        try {
          await resolveExplicitStatsSchemaTarget(
            adapter,
            input.schema,
            unsplitTableOrColumnInput,
            "*",
            true,
          );
          unsplitExists = true;
        } catch {
          // ignore
        }
        if (unsplitExists) {
          throw new ValidationError("table (or tableName) is required");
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
    } catch (tableErr: unknown) {
      if (!isCodeMode) {
        throw tableErr;
      }
      const recoveredTarget = await recoverGroupByTableTarget(
        adapter,
        {
          input,
          validStatType,
          unsplitTableOrColumnInput,
          effectiveTable,
          effectiveRawValueCol,
          effectiveGroupByCol,
          effectiveOrderBy,
          effectiveOrderDirection,
        },
        tableErr,
      );
      tableCheck = recoveredTarget.tableCheck;
      effectiveTable = recoveredTarget.effectiveTable;
      effectiveRawValueCol = recoveredTarget.effectiveRawValueCol;
      effectiveGroupByCol = recoveredTarget.effectiveGroupByCol;
      effectiveOrderBy = recoveredTarget.effectiveOrderBy;
      effectiveOrderDirection = recoveredTarget.effectiveOrderDirection;
    }
  }

  if (
    (effectiveRawValueCol === undefined || effectiveRawValueCol === null) &&
    validStatType !== "count"
  )
    throw new ValidationError("valueColumn (or column) is required");
  if (effectiveGroupByCol === undefined || effectiveGroupByCol === null)
    throw new ValidationError("groupByColumn (or groupBy) is required");

  const initialValueCol =
    (effectiveRawValueCol === undefined || effectiveRawValueCol === null) &&
    validStatType === "count"
      ? "*"
      : effectiveRawValueCol;
  if (initialValueCol === undefined || initialValueCol === null)
    throw new ValidationError("valueColumn (or column) is required");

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
    if (!isCodeMode) {
      throw colErr;
    }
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

  if (validStatType !== "count") {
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

  const resolvedGroupByCol = resolvedCols[0] ?? effectiveGroupByCol;
  const resolvedValueCol =
    valueCol !== "*" && valueCol !== "1"
      ? (resolvedCols[1] ?? valueCol)
      : valueCol;

  return {
    input,
    statType: validStatType,
    effectiveTable,
    tableCheck,
    resolvedGroupByCol,
    resolvedValueCol,
    requestedValueCol: valueCol,
    effectiveOrderBy,
    effectiveOrderDirection,
  };
}
