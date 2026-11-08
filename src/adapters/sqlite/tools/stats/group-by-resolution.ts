import {
  validateColumnExists,
  validateColumnsExist,
  validateTableExists,
  validateNumericColumn,
  extractBareColumnName,
  VALID_STAT_TYPES,
  resolveStatWhereAliases,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
} from "./helpers.js";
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
  let aliasedParams = resolveAliasesMoved(params, {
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
  });
  if (
    typeof aliasedParams === "object" &&
    aliasedParams !== null &&
    !Array.isArray(aliasedParams)
  ) {
    const rec = aliasedParams as Record<string, unknown>;
    if (rec["table"] === undefined && rec["tableName"] === undefined) {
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
        rec["table"] === undefined &&
        typeof grpColCand === "string" &&
        grpColCand.includes(".")
      ) {
        const split =
          (await resolveDottedTableAndColumn(adapter, grpColCand)) ??
          splitDottedTableColumn(grpColCand) ??
          splitDottedTableColumn(unquoteIdentifier(grpColCand));
        if (split !== null) {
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
    let recovered: { schema: string; table: string } | undefined;
    if (!effectiveTable.includes(".")) {
      if (effectiveRawValueCol?.includes(".") === true) {
        const splitVal = splitDottedTableColumn(effectiveRawValueCol);
        if (splitVal !== null) {
          for (const candidate of [
            `${effectiveTable}.${splitVal.table}`,
            `${splitVal.table}.${effectiveTable}`,
          ]) {
            try {
              recovered = await validateTableExists(adapter, candidate);
              effectiveTable = candidate;
              effectiveRawValueCol = splitVal.column;
              break;
            } catch {
              // try next candidate
            }
          }
        }
      }
      if (!recovered && effectiveGroupByCol?.includes(".") === true) {
        const splitGrp = splitDottedTableColumn(effectiveGroupByCol);
        if (splitGrp !== null) {
          for (const candidate of [
            `${effectiveTable}.${splitGrp.table}`,
            `${splitGrp.table}.${effectiveTable}`,
          ]) {
            try {
              recovered = await validateTableExists(adapter, candidate);
              effectiveTable = candidate;
              effectiveGroupByCol = splitGrp.column;
              break;
            } catch {
              // try next candidate
            }
          }
        }
      }
    }
    if (!recovered && effectiveTable.includes(".")) {
      const dotIdx = effectiveTable.indexOf(".");
      const swapped = `${effectiveTable.slice(dotIdx + 1)}.${effectiveTable.slice(0, dotIdx)}`;
      try {
        recovered = await validateTableExists(adapter, swapped);
        effectiveTable = swapped;
      } catch {
        let split =
          (await resolveDottedTableAndColumn(adapter, effectiveTable)) ??
          splitDottedTableColumn(effectiveTable) ??
          splitDottedTableColumn(unquoteIdentifier(effectiveTable));
        if (split !== null) {
          try {
            recovered = await validateTableExists(adapter, split.table);
          } catch {
            const innerSplit = splitDottedTableColumn(
              unquoteIdentifier(split.column),
            );
            if (innerSplit !== null) {
              const combinedTable = `${split.table}.${innerSplit.table}`;
              try {
                recovered = await validateTableExists(adapter, combinedTable);
                split = {
                  table: combinedTable,
                  column: innerSplit.column,
                };
              } catch {
                // ignore
              }
            }
          }
          if (recovered) {
            effectiveTable = split.table;
            if (
              (effectiveGroupByCol === undefined ||
                effectiveGroupByCol === null) &&
              (effectiveRawValueCol === undefined ||
                effectiveRawValueCol === null) &&
              validStatType === "count"
            ) {
              effectiveGroupByCol = split.column;
            } else if (
              (effectiveRawValueCol === undefined ||
                effectiveRawValueCol === null) &&
              effectiveGroupByCol !== undefined &&
              effectiveGroupByCol !== null &&
              !effectiveGroupByCol.includes(".") &&
              validStatType === "count"
            ) {
              let isGrpColOnSplitTable = false;
              try {
                await validateColumnExists(
                  adapter,
                  split.table,
                  effectiveGroupByCol,
                );
                isGrpColOnSplitTable = true;
              } catch {
                // not a column on split.table; check if it's a schema
              }
              if (isGrpColOnSplitTable) {
                effectiveRawValueCol = split.column;
              } else {
                try {
                  recovered = await validateTableExists(
                    adapter,
                    `${effectiveGroupByCol}.${split.table}`,
                  );
                  effectiveTable = `${effectiveGroupByCol}.${split.table}`;
                  effectiveGroupByCol = split.column;
                } catch {
                  const cleanGrpOpt = unquoteIdentifier(
                    effectiveGroupByCol.trim(),
                  ).toLowerCase();
                  if (
                    /^(?:asc|desc|ascending|descending)$/.test(cleanGrpOpt)
                  ) {
                    effectiveOrderDirection = cleanGrpOpt.startsWith("asc")
                      ? "asc"
                      : "desc";
                    effectiveGroupByCol = split.column;
                  } else if (
                    cleanGrpOpt === "value" ||
                    cleanGrpOpt === "group"
                  ) {
                    effectiveOrderBy = cleanGrpOpt;
                    effectiveGroupByCol = split.column;
                  } else if (
                    cleanGrpOpt === "count" ||
                    cleanGrpOpt === "cnt"
                  ) {
                    effectiveGroupByCol = split.column;
                  } else {
                    effectiveRawValueCol = split.column;
                  }
                }
              }
            } else {
              effectiveRawValueCol ??= split.column;
            }
          }
        }
      }
    } else if (
      !recovered &&
      effectiveRawValueCol !== undefined &&
      effectiveRawValueCol !== "*" &&
      effectiveRawValueCol !== "1" &&
      !effectiveRawValueCol.includes(".")
    ) {
      for (const candidate of [
        `${effectiveTable}.${effectiveRawValueCol}`,
        `${effectiveRawValueCol}.${effectiveTable}`,
      ]) {
        try {
          recovered = await validateTableExists(adapter, candidate);
          effectiveTable = candidate;
          effectiveRawValueCol =
            input.column !== undefined && input.column !== effectiveRawValueCol
              ? input.column
              : undefined;
          break;
        } catch {
          // try next candidate
        }
      }
    }
    if (!recovered) throw tableErr;
    tableCheck = recovered;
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

  let colsToValidate = [effectiveGroupByCol];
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
    let recoveredCols: string[] | undefined;
    if (
      !effectiveTable.includes(".") &&
      valueCol !== "*" &&
      valueCol !== "1" &&
      !valueCol.includes(".") &&
      validStatType === "count"
    ) {
      for (const candidate of [
        `${valueCol}.${effectiveTable}`,
        `${effectiveTable}.${valueCol}`,
      ]) {
        try {
          const recoveredTable = await validateTableExists(adapter, candidate);
          const nextValueCol =
            input.column !== undefined && input.column !== effectiveRawValueCol
              ? input.column
              : "*";
          const nextCols = [effectiveGroupByCol];
          if (nextValueCol !== "*" && nextValueCol !== "1") {
            nextCols.push(nextValueCol);
          }
          recoveredCols = await validateColumnsExist(
            adapter,
            candidate,
            nextCols,
          );
          effectiveTable = candidate;
          tableCheck = recoveredTable;
          valueCol = nextValueCol;
          colsToValidate = nextCols;
          break;
        } catch {
          // try next candidate
        }
      }
    }
    if (!recoveredCols) throw colErr;
    resolvedCols = recoveredCols;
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
