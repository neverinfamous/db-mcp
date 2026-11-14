import {
  validateColumnExists,
  validateTableExists,
  validateNumericColumn,
  formatStatTable,
  buildStatWhereClause,
  unwrapStatsTupleOrMapParams,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
} from "./helpers.js";
import {
  assertDynamicNumericColumn,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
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
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  StatsBasicOutputSchema,
  BasicStatsSchema,
  BasicStatsValidationSchema,
  preprocessBasicStatsInput,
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
        const unwrappedRaw = unwrapStatsTupleOrMapParams(params, "statsBasic");
        const isUnsetStr = (v: unknown): boolean =>
          v === undefined ||
          v === null ||
          (typeof v === "string" && v.trim() === "");
        let unsplitTableOrColumnInput: string | undefined;
        let candidateParams: unknown = params;

        if (isRecord(unwrappedRaw)) {
          const rawTable =
            unwrappedRaw["table"] ??
            unwrappedRaw["tableName"] ??
            unwrappedRaw["tbl"] ??
            unwrappedRaw["name"] ??
            unwrappedRaw["table_name"];
          const rawCol =
            unwrappedRaw["column"] ??
            unwrappedRaw["columnName"] ??
            unwrappedRaw["col"] ??
            unwrappedRaw["field"] ??
            unwrappedRaw["valueColumn"] ??
            unwrappedRaw["targetColumn"] ??
            unwrappedRaw["column_name"] ??
            unwrappedRaw["value_column"] ??
            unwrappedRaw["target_column"];
          if (
            typeof rawTable === "string" &&
            isUnsetStr(rawCol) &&
            rawTable.includes(".")
          ) {
            unsplitTableOrColumnInput = rawTable;
            const split = await resolveDottedTableAndColumn(adapter, rawTable);
            if (split !== null) {
              const pre = preprocessBasicStatsInput(params);
              if (isRecord(pre)) {
                candidateParams = {
                  ...pre,
                  table: split.table,
                  column: split.column,
                };
              }
            }
          } else if (
            typeof rawCol === "string" &&
            isUnsetStr(rawTable) &&
            rawCol.includes(".")
          ) {
            unsplitTableOrColumnInput = rawCol;
            const split = await resolveDottedTableAndColumn(adapter, rawCol);
            if (split !== null) {
              const pre = preprocessBasicStatsInput(params);
              if (isRecord(pre)) {
                candidateParams = {
                  ...pre,
                  table: split.table,
                  column: split.column,
                };
              }
            }
          }
        }

        const input = BasicStatsValidationSchema.parse(candidateParams);

        let effectiveTable = input.table;
        let effectiveColumn = input.column;
        let tableCheck: { schema: string; table: string };
        if (input.schema !== undefined) {
          try {
            const explicitTarget = await resolveExplicitStatsSchemaTarget(
              adapter,
              input.schema,
              effectiveTable,
              effectiveColumn,
            );
            effectiveTable = explicitTarget.effectiveTable;
            if (explicitTarget.effectiveColumn !== undefined) {
              effectiveColumn = explicitTarget.effectiveColumn;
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
                throw new ValidationError(
                  "column: Invalid input: expected string, received undefined",
                );
              }
            }
            throw schemaErr;
          }
        } else {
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
            const resolvedSchemaDotted = await resolveDottedTableAndColumn(
              adapter,
              `${unquoteIdentifier(effectiveTable)}.${effectiveColumn}`,
            );
            if (resolvedSchemaDotted !== null) {
              try {
                recovered = await validateTableExists(
                  adapter,
                  resolvedSchemaDotted.table,
                );
                effectiveTable = resolvedSchemaDotted.table;
                effectiveColumn = resolvedSchemaDotted.column;
              } catch {
                // ignore
              }
            }
            const splitCol =
              !recovered
                ? (splitDottedTableColumn(effectiveColumn) ??
                  splitDottedTableColumn(unquoteIdentifier(effectiveColumn)))
                : null;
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
                const resolvedSwappedDotted = await resolveDottedTableAndColumn(
                  adapter,
                  `${unquoteIdentifier(effectiveColumn)}.${effectiveTable}`,
                );
                if (resolvedSwappedDotted !== null) {
                  try {
                    recovered = await validateTableExists(
                      adapter,
                      resolvedSwappedDotted.table,
                    );
                    effectiveTable = resolvedSwappedDotted.table;
                    effectiveColumn = resolvedSwappedDotted.column;
                  } catch {
                    // ignore
                  }
                }
                if (!recovered) {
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
                  COUNT(CASE WHEN typeof(${column}) IN ('text', 'blob') THEN 1 END) as nonnum_count,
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
        const nonnumCount = Number(row?.["nonnum_count"] ?? 0);
        if (countVal === 0) {
          await assertDynamicNumericColumn(
            adapter,
            effectiveTable,
            tableCheck,
            resolvedCol,
            effectiveColumn,
            table,
            column,
            whereClauseSql,
            nonnumCount,
          );
        }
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

export { createCountTool } from "./count.js";
export { createGroupByStatsTool } from "./group-by.js";
export { createHistogramTool } from "./histogram.js";
export { createPercentileTool } from "./percentile.js";
export { createSampleTool } from "./sample.js";
