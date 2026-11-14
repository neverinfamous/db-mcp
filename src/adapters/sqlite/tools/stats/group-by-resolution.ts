import {
  validateColumnsExist,
  validateTableExists,
  validateNumericColumn,
  extractBareColumnName,
  VALID_STAT_TYPES,
  splitDottedTableColumn,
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
  GroupByStatsValidationSchema,
  preprocessGroupByStatsInput,
  type GroupByStatsInput,
} from "../../schemas/stats.js";

export type { GroupByStatsInput };

export async function resolveGroupByInputAndTarget(
  adapter: SqliteAdapter,
  params: unknown,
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
  const preNormalized = preprocessGroupByStatsInput(params);
  const isUnsetStr = (v: unknown): boolean =>
    v === undefined ||
    v === null ||
    (typeof v === "string" &&
      v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim() === "");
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
  const input = GroupByStatsValidationSchema.parse(candidateParams);

  const tableName = input.table;
  const rawValueCol = input.valueColumn;
  const groupByCol = input.groupByColumn;
  const rawStat = input.stat ?? "count";
  const rawStatTrimmed = rawStat
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim()
    .toLowerCase();
  const statSynonyms: Record<string, (typeof VALID_STAT_TYPES)[number]> = {
    mean: "avg",
    average: "avg",
    cnt: "count",
    total: "sum",
    minimum: "min",
    maximum: "max",
  };
  const statType = statSynonyms[rawStatTrimmed] ?? rawStatTrimmed;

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
      );
      effectiveTable = explicitTarget.effectiveTable;
      if (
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
      tableCheck = await validateTableExists(adapter, effectiveTable);
    } catch (tableErr: unknown) {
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
    );
  } catch (colErr: unknown) {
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
    await validateNumericColumn(adapter, effectiveTable, valueCol);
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
