import {
  validateColumnsExist,
  validateTableExists,
  validateNumericColumn,
  extractBareColumnName,
  VALID_STAT_TYPES,
  resolveStatWhereAliases,
  unwrapStatsTupleOrMapParams,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
} from "./helpers.js";
import {
  recoverGroupByTableTarget,
  recoverGroupByColumns,
} from "./group-by-recovery.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { GroupByStatsSchema } from "../../schemas/stats.js";
import type { z } from "zod";

export type GroupByStatsInput = z.infer<typeof GroupByStatsSchema>;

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
  effectiveOrderBy: GroupByStatsInput["orderBy"];
  effectiveOrderDirection: GroupByStatsInput["orderDirection"];
}> {
  const unwrappedParams = unwrapStatsTupleOrMapParams(params, "statsGroupBy");
  let aliasedParams = resolveStatWhereAliases(
    resolveAliasesMoved(unwrappedParams, {
      tableName: "table",
      name: "table",
      tbl: "table",
      columnName: "column",
      col: "column",
      field: "column",
      targetColumn: "column",
      valueColumn: "column",
      groupByColumn: "groupBy",
      groupColumn: "groupBy",
      by: "groupBy",
      group: "groupBy",
      statistic: "stat",
      agg: "stat",
      aggregate: "stat",
      aggregation: "stat",
      fn: "stat",
      func: "stat",
      sort: "orderBy",
      sortBy: "orderBy",
      direction: "orderDirection",
      order: "orderDirection",
      sortOrder: "orderDirection",
      dir: "orderDirection",
      maxGroups: "limit",
      maxResults: "limit",
      maxRows: "limit",
      max: "limit",
      n: "limit",
      top: "limit",
    }),
  );
  const isUnsetStr = (v: unknown): boolean =>
    v === undefined ||
    v === null ||
    (typeof v === "string" &&
      v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim() === "");
  let unsplitTableOrColumnInput: string | undefined;
  if (
    typeof aliasedParams === "object" &&
    aliasedParams !== null &&
    !Array.isArray(aliasedParams)
  ) {
    const rec = aliasedParams as Record<string, unknown>;
    if (isUnsetStr(rec["table"]) && isUnsetStr(rec["tableName"])) {
      const valColCand = rec["valueColumn"] ?? rec["column"];
      const grpColCand = rec["groupBy"] ?? rec["groupByColumn"];
      if (typeof valColCand === "string" && valColCand.includes(".")) {
        const split =
          (await resolveDottedTableAndColumn(adapter, valColCand)) ??
          (typeof grpColCand === "string" && grpColCand.includes(".")
            ? null
            : (splitDottedTableColumn(valColCand) ??
              splitDottedTableColumn(unquoteIdentifier(valColCand))));
        if (split !== null) {
          unsplitTableOrColumnInput = valColCand;
          rec["table"] = split.table;
          if (rec["valueColumn"] !== undefined) {
            rec["valueColumn"] = split.column;
          }
          if (rec["column"] !== undefined) {
            rec["column"] = split.column;
          }
        }
      }
      if (
        isUnsetStr(rec["table"]) &&
        typeof grpColCand === "string" &&
        grpColCand.includes(".")
      ) {
        const split =
          (await resolveDottedTableAndColumn(adapter, grpColCand)) ??
          splitDottedTableColumn(grpColCand) ??
          splitDottedTableColumn(unquoteIdentifier(grpColCand));
        if (split !== null) {
          unsplitTableOrColumnInput = grpColCand;
          rec["table"] = split.table;
          if (rec["groupBy"] !== undefined) {
            rec["groupBy"] = split.column;
          }
          if (rec["groupByColumn"] !== undefined) {
            rec["groupByColumn"] = split.column;
          }
        }
      }
    }
  }
  aliasedParams = resolveStatWhereAliases(aliasedParams);
  const input = GroupByStatsSchema.parse(aliasedParams);

  const tableName = input.table ?? input.tableName;
  const rawValueCol = input.valueColumn ?? input.column;
  const groupByCol = input.groupByColumn ?? input.groupBy;
  const rawStat = input.stat ?? input.statistic ?? "count";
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
    effectiveOrderBy,
    effectiveOrderDirection,
  };
}
