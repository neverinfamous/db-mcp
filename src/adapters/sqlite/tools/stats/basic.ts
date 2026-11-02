import {
  validateColumnExists,
  validateColumnsExist,
  validateTableExists,
  validateNumericColumn,
  extractBareColumnName,
  VALID_STAT_TYPES,
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
  resolveStatWhereAliases,
  splitDottedTableColumn,
} from "./helpers.js";
export { splitDottedTableColumn };
/**
 * Basic Statistics Tools
 *
 * Core statistical tools: basic stats, count, group-by, histogram, percentile.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { resolveAliasesMoved } from "../../types.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  StatsBasicOutputSchema,
  StatsCountOutputSchema,
  StatsGroupByOutputSchema,
} from "../../schemas/stats.js";
import {
  BasicStatsSchema,
  StatsCountSchema,
  GroupByStatsSchema,
} from "../../schemas/stats.js";

/** Largest magnitude integer that round-trips through a JS number (2^53 - 1). */
const UNSAFE_INT_BOUND = "9007199254740991";
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const INTEGER_TEXT_RE = /^-?\d+$/;

/**
 * Integers outside ±(2^53 - 1) are cast to TEXT so they survive the
 * JS number boundary without precision loss across both native and WASM SQLite.
 */
const exactIntExpr = (expr: string): string =>
  `CASE WHEN typeof(${expr}) = 'integer' AND (${expr} > ${UNSAFE_INT_BOUND} OR ${expr} < -${UNSAFE_INT_BOUND}) THEN CAST(${expr} AS TEXT) ELSE ${expr} END`;

/** Convert a BigInt to a number when safe, otherwise its exact decimal string. */
function bigIntToExact(value: bigint): number | string {
  if (value > MAX_SAFE_BIG || value < -MAX_SAFE_BIG) return value.toString();
  const num = Number(value);
  return num === 0 ? 0 : num;
}

/**
 * Normalize an aggregate result to a finite number, or an exact decimal string
 * for integers outside the JS safe-integer range. Non-finite values map to null.
 */
function toExactNumericOrNull(val: unknown): number | string | null {
  if (val === null || val === undefined) return null;
  if (typeof val === "bigint") return bigIntToExact(val);
  if (typeof val === "string" && INTEGER_TEXT_RE.test(val.trim())) {
    return bigIntToExact(BigInt(val.trim()));
  }
  const num = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(num)) return null;
  return num === 0 ? 0 : num;
}

/**
 * Compute max - min. When every value is an integer the subtraction is exact
 * (BigInt), returning a string if the result exceeds the safe-integer range.
 */
function computeRange(
  min: number | string | null,
  max: number | string | null,
  allIntegers: boolean,
): number | string | null {
  if (min === null || max === null) return null;
  const isIntLike = (v: number | string): boolean =>
    typeof v === "string" || Number.isInteger(v);
  if (allIntegers && isIntLike(min) && isIntLike(max)) {
    return bigIntToExact(BigInt(max) - BigInt(min));
  }
  const raw = Number(max) - Number(min);
  if (!Number.isFinite(raw)) return null;
  return raw === 0 ? 0 : raw;
}

/**
 * Basic statistics (sum, avg, min, max, stdev)
 */
export function createBasicStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_basic",
    description:
      "Get basic statistics (count, sum, avg, min, max) for a numeric column.",
    group: "stats",
    inputSchema: BasicStatsSchema,
    outputSchema: StatsBasicOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Basic Statistics"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        let aliasedParams = resolveAliasesMoved(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          columnName: "column",
          col: "column",
          field: "column",
          valueColumn: "column",
          targetColumn: "column",
        });
        let unsplitTableOrColumnInput: string | undefined;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (typeof rec["table"] === "string" && rec["column"] === undefined) {
            const split =
              splitDottedTableColumn(rec["table"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["table"]));
            if (split !== null) {
              unsplitTableOrColumnInput = rec["table"];
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["column"] === "string" &&
            rec["table"] === undefined
          ) {
            const split =
              splitDottedTableColumn(rec["column"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["column"]));
            if (split !== null) {
              unsplitTableOrColumnInput = rec["column"];
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          }
        }
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = BasicStatsSchema.parse(aliasedParams);

        let effectiveTable = input.table;
        let effectiveColumn = input.column;
        let tableCheck: { schema: string; table: string };
        try {
          tableCheck = await validateTableExists(adapter, effectiveTable);
        } catch (tableErr: unknown) {
          if (unsplitTableOrColumnInput !== undefined) {
            let unsplitTableExists = false;
            try {
              await validateTableExists(adapter, unsplitTableOrColumnInput);
              unsplitTableExists = true;
            } catch {
              // ignore
            }
            if (unsplitTableExists) {
              throw new ValidationError(
                "column: Invalid input: expected string, received undefined",
              );
            }
          }
          let recovered: { schema: string; table: string } | undefined;
          if (!effectiveTable.includes(".") && effectiveColumn.includes(".")) {
            const splitCol =
              splitDottedTableColumn(effectiveColumn) ??
              splitDottedTableColumn(unquoteIdentifier(effectiveColumn));
            if (splitCol !== null) {
              for (const candidate of [
                `${effectiveTable}.${splitCol.table}`,
                `${splitCol.table}.${effectiveTable}`,
              ]) {
                try {
                  recovered = await validateTableExists(adapter, candidate);
                  effectiveTable = candidate;
                  effectiveColumn = splitCol.column;
                  break;
                } catch {
                  // ignore
                }
              }
            }
          }
          if (!recovered && effectiveTable.includes(".")) {
            const splitTbl =
              splitDottedTableColumn(effectiveTable) ??
              splitDottedTableColumn(unquoteIdentifier(effectiveTable));
            const dotIdx = effectiveTable.indexOf(".");
            const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
            const partB =
              splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);
            try {
              recovered = await validateTableExists(
                adapter,
                `${partB}.${partA}`,
              );
              effectiveTable = `${partB}.${partA}`;
            } catch {
              if (!effectiveColumn.includes(".")) {
                try {
                  recovered = await validateTableExists(
                    adapter,
                    `${effectiveColumn}.${partA}`,
                  );
                  effectiveTable = `${effectiveColumn}.${partA}`;
                  effectiveColumn = partB;
                } catch {
                  // ignore
                }
              }
            }
            if (
              !recovered &&
              typeof params === "object" &&
              params !== null &&
              Reflect.get(params, "_speculativeSchemaCombine") === true
            ) {
              let partAExists = false;
              try {
                await validateTableExists(adapter, partA);
                partAExists = true;
              } catch {
                // ignore
              }
              if (partAExists) {
                await validateColumnExists(adapter, partA, partB);
                await validateNumericColumn(adapter, partA, partB);
                throw new ValidationError(
                  `Invalid WHERE clause or schema parameter '${effectiveColumn}'`,
                  "VALIDATION_ERROR",
                  {
                    suggestion:
                      "Provide a valid SQL WHERE expression or condition object as the third argument",
                  },
                );
              }
            }
          }
          if (!recovered) throw tableErr;
          tableCheck = recovered;
        }
        const resolvedCol = await validateColumnExists(
          adapter,
          effectiveTable,
          effectiveColumn,
        );
        await validateNumericColumn(adapter, effectiveTable, effectiveColumn);

        const table = formatStatTable(effectiveTable, tableCheck);
        const column = quoteSingleIdentifier(resolvedCol);

        const finiteExpr = `CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END`;
        let sql = `SELECT
                  COUNT(${finiteExpr}) as count,
                  COUNT(CASE WHEN typeof(${column}) = 'real' AND ${column} > -9e999 AND ${column} < 9e999 THEN 1 END) as real_count,
                  SUM(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN CAST(${column} AS REAL) END) as sum,
                  AVG(${finiteExpr}) as avg,
                  ${exactIntExpr(`MIN(${finiteExpr})`)} as min,
                  ${exactIntExpr(`MAX(${finiteExpr})`)} as max
              FROM ${table}`;

        const { whereSql: whereClauseSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            effectiveTable,
            tableCheck.table,
            input,
          );
        if (whereClauseSql !== "") {
          sql += ` WHERE ${whereClauseSql}`;
        }

        const result = await adapter.executeReadQuery(sql, queryParams);
        const row = result.rows?.[0];

        const toNumberOrNull = (val: unknown): number | null => {
          if (val === null || val === undefined) return null;
          if (typeof val === "number") {
            if (!Number.isFinite(val)) return null;
            return val === 0 ? 0 : val;
          }
          const num = Number(val);
          if (!Number.isFinite(num)) return null;
          return num === 0 ? 0 : num;
        };

        const countVal = Number(row?.["count"] ?? 0);
        const realCount = Number(row?.["real_count"] ?? 0);
        const minVal = toExactNumericOrNull(row?.["min"]);
        const maxVal = toExactNumericOrNull(row?.["max"]);
        let sumVal: number | string | null = toNumberOrNull(row?.["sum"]);
        let avgVal = toNumberOrNull(row?.["avg"]);
        if (
          countVal > 0 &&
          (avgVal === null || sumVal === null) &&
          minVal !== null
        ) {
          let avgFallbackSql = `SELECT SUM((CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) / ${String(countVal)}.0) as avg, SUM((CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) / 4294967296.0) * 4294967296.0 as sum FROM ${table}`;
          if (whereClauseSql !== "") {
            avgFallbackSql += ` WHERE ${whereClauseSql}`;
          }
          const fallbackRes = await adapter.executeReadQuery(
            avgFallbackSql,
            queryParams,
          );
          avgVal ??= toNumberOrNull(fallbackRes.rows?.[0]?.["avg"]);
          sumVal ??= toNumberOrNull(fallbackRes.rows?.[0]?.["sum"]);
        }

        // All-integer columns: attempt an exact 64-bit integer SUM so results
        // beyond ±2^53 are returned as exact strings instead of lossy REALs.
        // SQLite raises "integer overflow" when the true sum exceeds int64; in
        // that case the REAL sum computed above is kept. Sums whose REAL
        // approximation already exceeds int64 are skipped (guaranteed overflow).
        if (
          countVal > 0 &&
          realCount === 0 &&
          (typeof sumVal !== "number" || Math.abs(sumVal) <= 2 ** 63)
        ) {
          let exactSumSql = `SELECT ${exactIntExpr("_mcp_isum")} as isum FROM (SELECT SUM(CASE WHEN typeof(${column}) = 'integer' THEN ${column} END) as _mcp_isum FROM ${table}`;
          if (whereClauseSql !== "") {
            exactSumSql += ` WHERE ${whereClauseSql}`;
          }
          exactSumSql += ")";
          try {
            const exactRes = await adapter.executeReadQuery(
              exactSumSql,
              queryParams,
            );
            const exactSum = toExactNumericOrNull(exactRes.rows?.[0]?.["isum"]);
            if (exactSum !== null) sumVal = exactSum;
          } catch (sumError: unknown) {
            const msg =
              sumError instanceof Error ? sumError.message : String(sumError);
            if (!/integer overflow/i.test(msg)) throw sumError;
          }
        }

        const rangeVal = computeRange(minVal, maxVal, realCount === 0);

        return {
          success: true,
          column: resolvedCol,
          stats: {
            count: countVal,
            sum: sumVal,
            avg: avgVal,
            min: minVal,
            max: maxVal,
            range: rangeVal,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Count rows
 */
export function createCountTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_count",
    description: "Count rows, optionally distinct values in a column.",
    group: "stats",
    inputSchema: StatsCountSchema,
    outputSchema: StatsCountOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Count Rows"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        let aliasedParams = resolveAliasesMoved(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          columnName: "column",
          col: "column",
          field: "column",
          valueColumn: "column",
          targetColumn: "column",
        });
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (
            typeof rec["column"] === "string" &&
            rec["table"] === undefined
          ) {
            const split =
              splitDottedTableColumn(rec["column"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["column"]));
            if (split !== null) {
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          }
        }
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = StatsCountSchema.parse(aliasedParams);

        let effectiveTable = input.table;
        let normalizedInputCol = input.column;
        let tableCheck: { schema: string; table: string };
        try {
          tableCheck = await validateTableExists(adapter, effectiveTable);
        } catch (tableErr: unknown) {
          let recovered: { schema: string; table: string } | undefined;
          if (
            normalizedInputCol !== undefined &&
            normalizedInputCol !== "*" &&
            normalizedInputCol !== "1" &&
            !effectiveTable.includes(".")
          ) {
            const initialCol = normalizedInputCol;
            for (const candidate of [
              `${effectiveTable}.${initialCol}`,
              `${initialCol}.${effectiveTable}`,
            ]) {
              try {
                recovered = await validateTableExists(adapter, candidate);
                effectiveTable = candidate;
                normalizedInputCol = undefined;
                break;
              } catch {
                // try next candidate
              }
            }
            if (!recovered && initialCol.includes(".")) {
              const splitCol =
                splitDottedTableColumn(initialCol) ??
                splitDottedTableColumn(unquoteIdentifier(initialCol));
              if (splitCol !== null) {
                for (const candidate of [
                  `${effectiveTable}.${splitCol.table}`,
                  `${splitCol.table}.${effectiveTable}`,
                ]) {
                  try {
                    const candTbl = await validateTableExists(
                      adapter,
                      candidate,
                    );
                    if (splitCol.column !== "*" && splitCol.column !== "1") {
                      await validateColumnExists(
                        adapter,
                        candidate,
                        splitCol.column,
                      );
                    }
                    recovered = candTbl;
                    effectiveTable = candidate;
                    normalizedInputCol = splitCol.column;
                    break;
                  } catch {
                    // ignore
                  }
                }
              }
            }
          } else if (effectiveTable.includes(".")) {
            const splitTbl =
              splitDottedTableColumn(effectiveTable) ??
              splitDottedTableColumn(unquoteIdentifier(effectiveTable));
            const dotIdx = effectiveTable.indexOf(".");
            const partA = splitTbl?.table ?? effectiveTable.slice(0, dotIdx);
            const partB =
              splitTbl?.column ?? effectiveTable.slice(dotIdx + 1);
            const swapped = `${partB}.${partA}`;
            try {
              recovered = await validateTableExists(adapter, swapped);
              effectiveTable = swapped;
            } catch {
              if (
                normalizedInputCol !== undefined &&
                !normalizedInputCol.includes(".")
              ) {
                try {
                  recovered = await validateTableExists(
                    adapter,
                    `${normalizedInputCol}.${partA}`,
                  );
                  effectiveTable = `${normalizedInputCol}.${partA}`;
                  normalizedInputCol = partB;
                } catch {
                  // ignore
                }
              }
            }
            if (
              !recovered &&
              typeof params === "object" &&
              params !== null &&
              Reflect.get(params, "_speculativeSchemaCombine") === true
            ) {
              let partAExists = false;
              try {
                await validateTableExists(adapter, partA);
                partAExists = true;
              } catch {
                // ignore
              }
              if (partAExists) {
                StatsCountSchema.parse({
                  ...(typeof aliasedParams === "object" &&
                  aliasedParams !== null
                    ? aliasedParams
                    : {}),
                  table: partA,
                  column: partB,
                  distinct: normalizedInputCol,
                });
              }
            }
            if (!recovered && normalizedInputCol === undefined) {
              let split =
                splitDottedTableColumn(effectiveTable) ??
                splitDottedTableColumn(unquoteIdentifier(effectiveTable));
              if (split !== null) {
                let candTbl: { schema: string; table: string } | undefined;
                try {
                  candTbl = await validateTableExists(adapter, split.table);
                } catch {
                  const innerSplit = splitDottedTableColumn(
                    unquoteIdentifier(split.column),
                  );
                  if (innerSplit !== null) {
                    const combinedTable = `${split.table}.${innerSplit.table}`;
                    try {
                      candTbl = await validateTableExists(
                        adapter,
                        combinedTable,
                      );
                      split = {
                        table: combinedTable,
                        column: innerSplit.column,
                      };
                    } catch {
                      // ignore
                    }
                  }
                }
                if (candTbl !== undefined) {
                  try {
                    if (split.column !== "*" && split.column !== "1") {
                      await validateColumnExists(
                        adapter,
                        split.table,
                        split.column,
                      );
                    }
                    recovered = candTbl;
                    effectiveTable = split.table;
                    normalizedInputCol = split.column;
                  } catch {
                    // ignore
                  }
                }
              }
            }
          }
          if (!recovered) throw tableErr;
          tableCheck = recovered;
        }
        if (
          normalizedInputCol &&
          normalizedInputCol !== "*" &&
          normalizedInputCol !== "1" &&
          !/["'`\]]\s*$/.test(normalizedInputCol) &&
          extractBareColumnName(
            normalizedInputCol,
            tableCheck.table,
            tableCheck.schema,
          ) === "*"
        ) {
          normalizedInputCol = "*";
        }
        let resolvedCol: string | undefined;
        if (
          normalizedInputCol &&
          normalizedInputCol !== "*" &&
          normalizedInputCol !== "1"
        ) {
          resolvedCol = await validateColumnExists(
            adapter,
            effectiveTable,
            normalizedInputCol,
          );
        }

        const table = formatStatTable(effectiveTable, tableCheck);

        if (
          input.distinct &&
          (normalizedInputCol === undefined ||
            normalizedInputCol === null ||
            normalizedInputCol === "*" ||
            normalizedInputCol === "1")
        ) {
          throw new ValidationError(
            "Distinct count requires a specific column name to be specified (cannot use *)",
            "VALIDATION_ERROR",
            { suggestion: "Provide a specific column name when distinct is true" }
          );
        }

        let countExpr: string;
        if (resolvedCol !== undefined) {
          const colIdentifier = quoteSingleIdentifier(resolvedCol);
          countExpr = input.distinct
            ? `COUNT(DISTINCT ${colIdentifier})`
            : `COUNT(${colIdentifier})`;
        } else if (normalizedInputCol === "1") {
          countExpr = "COUNT(1)";
        } else {
          countExpr = "COUNT(*)";
        }

        let sql = `SELECT ${countExpr} as count FROM ${table}`;
        const { whereSql: whereClauseSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            effectiveTable,
            tableCheck.table,
            input,
          );
        if (whereClauseSql !== "") {
          sql += ` WHERE ${whereClauseSql}`;
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          count: Number(result.rows?.[0]?.["count"] ?? 0),
          distinct: input.distinct,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Group by with aggregation
 */
export function createGroupByStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_group_by",
    description: "Aggregate statistics grouped by a column.",
    group: "stats",
    inputSchema: GroupByStatsSchema,
    outputSchema: StatsGroupByOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Group By Stats"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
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
                splitDottedTableColumn(valColCand) ??
                splitDottedTableColumn(unquoteIdentifier(valColCand));
              if (split !== null) {
                rec["table"] = split.table;
                if (rec["valueColumn"] !== undefined) {
                  rec["valueColumn"] = split.column;
                }
                if (rec["column"] !== undefined) {
                  rec["column"] = split.column;
                }
              }
            } else if (
              typeof grpColCand === "string" &&
              grpColCand.includes(".")
            ) {
              const split =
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
          !VALID_STAT_TYPES.includes(
            statType as (typeof VALID_STAT_TYPES)[number],
          )
        ) {
          throw new ValidationError(
            `Invalid stat '${rawStat}'. Must be one of: ${VALID_STAT_TYPES.join(", ")}`,
          );
        }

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
                      recovered = await validateTableExists(
                        adapter,
                        combinedTable,
                      );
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
                    statType === "count"
                  ) {
                    effectiveGroupByCol = split.column;
                  } else if (
                    (effectiveRawValueCol === undefined ||
                      effectiveRawValueCol === null) &&
                    effectiveGroupByCol !== undefined &&
                    effectiveGroupByCol !== null &&
                    !effectiveGroupByCol.includes(".") &&
                    !split.table.includes(".") &&
                    statType === "count"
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
                          /^(?:asc|desc|ascending|descending)$/.test(
                            cleanGrpOpt,
                          )
                        ) {
                          effectiveOrderDirection = cleanGrpOpt.startsWith(
                            "asc",
                          )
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
                  input.column !== undefined &&
                  input.column !== effectiveRawValueCol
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
          (effectiveRawValueCol === undefined ||
            effectiveRawValueCol === null) &&
          statType !== "count"
        )
          throw new ValidationError("valueColumn (or column) is required");
        if (effectiveGroupByCol === undefined || effectiveGroupByCol === null)
          throw new ValidationError("groupByColumn (or groupBy) is required");

        const initialValueCol =
          (effectiveRawValueCol === undefined ||
            effectiveRawValueCol === null) &&
          statType === "count"
            ? "*"
            : effectiveRawValueCol;
        if (initialValueCol === undefined || initialValueCol === null)
          throw new ValidationError("valueColumn (or column) is required");

        let valueCol = initialValueCol;
        if (
          valueCol !== "*" &&
          valueCol !== "1" &&
          !/["'`\]]\s*$/.test(valueCol) &&
          extractBareColumnName(
            valueCol,
            tableCheck.table,
            tableCheck.schema,
          ) === "*"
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
            statType === "count"
          ) {
            for (const candidate of [
              `${valueCol}.${effectiveTable}`,
              `${effectiveTable}.${valueCol}`,
            ]) {
              try {
                const recoveredTable = await validateTableExists(
                  adapter,
                  candidate,
                );
                const nextValueCol =
                  input.column !== undefined &&
                  input.column !== effectiveRawValueCol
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

        if (statType !== "count") {
          if (valueCol === "*" || valueCol === "1") {
            throw new ValidationError(
              `Statistic '${statType}' requires a specific valueColumn to be specified (cannot use ${valueCol})`,
              "VALIDATION_ERROR",
              {
                suggestion:
                  "Provide a specific numeric column name when using statistics other than 'count'",
              },
            );
          }
          await validateNumericColumn(adapter, effectiveTable, valueCol);
        }

        const table = formatStatTable(effectiveTable, tableCheck);
        const resolvedGroupByCol = resolvedCols[0] ?? effectiveGroupByCol;
        const resolvedValueCol =
          valueCol !== "*" && valueCol !== "1"
            ? (resolvedCols[1] ?? valueCol)
            : valueCol;

        const valueColumn =
          resolvedValueCol === "*" || resolvedValueCol === "1"
            ? resolvedValueCol
            : quoteSingleIdentifier(resolvedValueCol);
        const groupByColumn = quoteSingleIdentifier(resolvedGroupByCol);

        const statFunc = statType.toUpperCase();
        const usedColsLower = new Set([
          resolvedGroupByCol.toLowerCase(),
          resolvedValueCol.toLowerCase(),
        ]);
        const aggSqlAlias = !usedColsLower.has("_mcp_agg_val")
          ? "_mcp_agg_val"
          : !usedColsLower.has("_mcp_agg_val_2")
            ? "_mcp_agg_val_2"
            : "_mcp_agg_val_3";
        const groupSqlAlias = !usedColsLower.has("_mcp_group_key")
          ? "_mcp_group_key"
          : !usedColsLower.has("_mcp_group_key_2")
            ? "_mcp_group_key_2"
            : "_mcp_group_key_3";
        const groupSelectExpr = exactIntExpr(groupByColumn);

        const { whereSql: whereClauseSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            effectiveTable,
            tableCheck.table,
            input,
          );
        const orderDirection =
          effectiveOrderDirection === "asc" ? "ASC" : "DESC";
        const orderClause =
          effectiveOrderBy === "value"
            ? `${aggSqlAlias} ${orderDirection} NULLS LAST`
            : `${groupByColumn} ${orderDirection}`;

        // exactIntSum: for groups whose finite values are all integers, use an
        // exact int64 SUM (unsafe results surface as exact strings) instead of
        // a lossy REAL sum. Falls back to REAL when SQLite reports overflow.
        const buildSql = (exactIntSum: boolean): string => {
          let sql = `SELECT ${groupSelectExpr} as ${groupSqlAlias}, `;
          if (statType === "avg") {
            const finiteExpr = `CASE WHEN typeof(${valueColumn}) IN ('integer', 'real') AND ${valueColumn} > -9e999 AND ${valueColumn} < 9e999 THEN ${valueColumn} END`;
            const scaledExpr = `CASE WHEN typeof(${valueColumn}) IN ('integer', 'real') AND ${valueColumn} > -9e999 AND ${valueColumn} < 9e999 THEN ${valueColumn} / 4294967296.0 END`;
            sql += `CASE WHEN ABS(AVG(${finiteExpr})) < 9e999 THEN AVG(${finiteExpr}) WHEN ABS(AVG(${scaledExpr}) * 4294967296.0) < 9e999 THEN AVG(${scaledExpr}) * 4294967296.0 ELSE NULL END as ${aggSqlAlias}`;
          } else if (statType === "sum") {
            const finiteRealExpr = `CASE WHEN typeof(${valueColumn}) IN ('integer', 'real') AND ${valueColumn} > -9e999 AND ${valueColumn} < 9e999 THEN CAST(${valueColumn} AS REAL) END`;
            const scaledExpr = `CASE WHEN typeof(${valueColumn}) IN ('integer', 'real') AND ${valueColumn} > -9e999 AND ${valueColumn} < 9e999 THEN ${valueColumn} / 4294967296.0 END`;
            const realSumExpr = `CASE WHEN ABS(SUM(${finiteRealExpr})) < 9e999 THEN SUM(${finiteRealExpr}) WHEN ABS(SUM(${scaledExpr}) * 4294967296.0) < 9e999 THEN SUM(${scaledExpr}) * 4294967296.0 ELSE NULL END`;
            if (exactIntSum) {
              const realCountExpr = `COUNT(CASE WHEN typeof(${valueColumn}) = 'real' AND ${valueColumn} > -9e999 AND ${valueColumn} < 9e999 THEN 1 END)`;
              sql += `CASE WHEN ${realCountExpr} = 0 THEN SUM(CASE WHEN typeof(${valueColumn}) = 'integer' THEN ${valueColumn} END) ELSE ${realSumExpr} END as ${aggSqlAlias}`;
            } else {
              sql += `${realSumExpr} as ${aggSqlAlias}`;
            }
          } else if (statType !== "count") {
            sql += `${statFunc}(CASE WHEN typeof(${valueColumn}) IN ('integer', 'real') AND ${valueColumn} > -9e999 AND ${valueColumn} < 9e999 THEN ${valueColumn} END) as ${aggSqlAlias}`;
          } else {
            sql += `${statFunc}(${valueColumn}) as ${aggSqlAlias}`;
          }
          sql += `\n                  FROM ${table}`;
          if (whereClauseSql !== "") {
            sql += ` WHERE ${whereClauseSql}`;
          }
          sql += ` GROUP BY ${groupByColumn} ORDER BY ${orderClause} LIMIT ${input.limit}`;
          if (
            (statType === "sum" && exactIntSum) ||
            statType === "min" ||
            statType === "max"
          ) {
            return `SELECT ${groupSqlAlias}, ${exactIntExpr(aggSqlAlias)} as ${aggSqlAlias} FROM (${sql})`;
          }
          return sql;
        };

        // Pre-check whether any group has integer values and whether any
        // group's integer sum exceeds the signed 64-bit range (±2^63). Skipping
        // the exact int64 SUM query when overflow is guaranteed avoids a
        // spurious DB_QUERY_FAILED error log from the query executor.
        let tryExactIntSum = false;
        if (statType === "sum") {
          let preCheckSql = `SELECT MAX(ABS(_mcp_rsum)) as max_abs_sum, COUNT(_mcp_rsum) as int_groups FROM (SELECT SUM(CASE WHEN typeof(${valueColumn}) = 'integer' THEN CAST(${valueColumn} AS REAL) END) as _mcp_rsum FROM ${table}`;
          if (whereClauseSql !== "") {
            preCheckSql += ` WHERE ${whereClauseSql}`;
          }
          preCheckSql += ` GROUP BY ${groupByColumn})`;
          const preCheckRes = await adapter.executeReadQuery(
            preCheckSql,
            queryParams,
          );
          const preRow = preCheckRes.rows?.[0];
          const intGroups = Number(preRow?.["int_groups"] ?? 0);
          const rawMaxAbs = preRow?.["max_abs_sum"];
          const maxAbsSum =
            rawMaxAbs === null || rawMaxAbs === undefined
              ? 0
              : Number(rawMaxAbs);
          tryExactIntSum =
            intGroups > 0 &&
            Number.isFinite(maxAbsSum) &&
            maxAbsSum <= 2 ** 63;
        }

        let result: Awaited<ReturnType<typeof adapter.executeReadQuery>>;
        try {
          result = await adapter.executeReadQuery(
            buildSql(tryExactIntSum),
            queryParams,
          );
        } catch (queryError: unknown) {
          const msg =
            queryError instanceof Error ? queryError.message : String(queryError);
          if (!tryExactIntSum || !/integer overflow/i.test(msg)) {
            throw queryError;
          }
          result = await adapter.executeReadQuery(buildSql(false), queryParams);
        }
        const outputGroupKey =
          resolvedGroupByCol === "_mcp_stat_value"
            ? "_mcp_group_key"
            : resolvedGroupByCol;

        const formattedResults =
          result.rows?.map((row) => {
            const val = row[aggSqlAlias];
            return {
              [outputGroupKey]: formatCellValue(row[groupSqlAlias]),
              _mcp_stat_value:
                typeof val === "number" && !Number.isFinite(val)
                  ? null
                  : formatCellValue(val),
            };
          }) ?? [];

        return {
          success: true,
          statistic: statType,
          rowCount: result.rows?.length ?? 0,
          results: formattedResults,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export { createHistogramTool } from "./histogram.js";
export { createPercentileTool } from "./percentile.js";
export { createSampleTool } from "./sample.js";
