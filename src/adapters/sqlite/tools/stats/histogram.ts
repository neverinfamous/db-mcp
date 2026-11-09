import {
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
  resolveStatWhereAliases,
  unwrapStatsTupleOrMapParams,
  resolveDottedTableAndColumn,
} from "./helpers.js";
import { splitDottedTableColumn } from "./basic.js";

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
  ValidationError,
} from "../../../../utils/errors/index.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  StatsHistogramOutputSchema,
  HistogramSchema,
} from "../../schemas/stats.js";
import { rowNumber } from "../../../../utils/row-accessors.js";

/**
 * Histogram
 */
export function createHistogramTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_histogram",
    description: "Create a histogram with specified number of buckets.",
    group: "stats",
    inputSchema: HistogramSchema,
    outputSchema: StatsHistogramOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Histogram"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const unwrappedParams = unwrapStatsTupleOrMapParams(
          params,
          "statsHistogram",
        );
        let aliasedParams = resolveStatWhereAliases(
          resolveAliasesMoved(unwrappedParams, {
            tableName: "table",
            name: "table",
            tbl: "table",
            columnName: "column",
            col: "column",
            field: "column",
            valueColumn: "column",
            targetColumn: "column",
            numBuckets: "buckets",
            bins: "buckets",
            nbins: "buckets",
            bucketCount: "buckets",
            binCount: "buckets",
            tiles: "buckets",
            groups: "buckets",
            n: "buckets",
            count: "buckets",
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
          if (typeof rec["table"] === "string" && isUnsetStr(rec["column"])) {
            const split =
              (await resolveDottedTableAndColumn(adapter, rec["table"])) ??
              splitDottedTableColumn(rec["table"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["table"]));
            if (split !== null) {
              unsplitTableOrColumnInput = rec["table"];
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["column"] === "string" &&
            isUnsetStr(rec["table"])
          ) {
            const split =
              (await resolveDottedTableAndColumn(adapter, rec["column"])) ??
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
        const input = HistogramSchema.parse(aliasedParams);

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
            const swappedTbl = partA.includes(".")
              ? `"${unquoteIdentifier(partB)}"."${unquoteIdentifier(partA).replace(/"/g, '""')}"`
              : `${partB}.${partA}`;
            try {
              recovered = await validateTableExists(adapter, swappedTbl);
              effectiveTable = swappedTbl;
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
            if (!recovered) {
              const split =
                (await resolveDottedTableAndColumn(adapter, effectiveTable)) ??
                splitDottedTableColumn(effectiveTable);
              if (split !== null) {
                let splitTableExists = false;
                try {
                  await validateTableExists(adapter, split.table);
                  splitTableExists = true;
                } catch {
                  // ignore
                }
                if (splitTableExists) {
                  await validateColumnExists(
                    adapter,
                    split.table,
                    split.column,
                  );
                  await validateNumericColumn(
                    adapter,
                    split.table,
                    split.column,
                  );
                  throw new ValidationError(
                    `buckets: Invalid input '${effectiveColumn}' (expected integer between 1 and 100 or a valid WHERE clause)`,
                  );
                }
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

        const { whereSql: whereClauseSql, whereParams } =
          await buildStatWhereClause(
            adapter,
            effectiveTable,
            tableCheck.table,
            input,
          );

        let minMaxSql = `SELECT 
          CAST(MIN(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) AS REAL) as min_val, 
          CAST(MAX(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) AS REAL) as max_val, 
          COUNT(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) as cnt 
        FROM ${table}`;
        if (whereClauseSql !== "") {
          minMaxSql += ` WHERE ${whereClauseSql}`;
        }

        const minMaxResult = await adapter.executeReadQuery(
          minMaxSql,
          whereParams,
        );
        const rawMin = minMaxResult.rows?.[0]?.["min_val"];
        const rowCount = rowNumber(minMaxResult.rows?.[0], "cnt", 0);

        // Empty table or no non-null values: return empty buckets
        if (rowCount === 0 || rawMin === null || rawMin === undefined) {
          return {
            success: true,
            column: resolvedCol,
            range: { min: 0, max: 0 },
            bucketSize: 0,
            buckets: [],
          };
        }

        const normZero = (n: number): number => (n === 0 ? 0 : n);
        const minVal = normZero(rowNumber(minMaxResult.rows?.[0], "min_val"));
        const maxVal = normZero(rowNumber(minMaxResult.rows?.[0], "max_val"));
        const rawRange = maxVal - minVal;
        const rawBucketSize = Number.isFinite(rawRange)
          ? rawRange / input.buckets
          : maxVal / input.buckets - minVal / input.buckets;
        const bucketSize = normZero(rawBucketSize);

        if (!Number.isFinite(bucketSize)) {
          throw new ValidationError(
            `Data range is too large to calculate buckets for column '${effectiveColumn}' in table '${effectiveTable}'`,
            "VALIDATION_ERROR",
            {
              details: {
                resourceType: "column",
                resourceName: effectiveColumn,
                tableName: effectiveTable,
              },
            },
          );
        }

        if (bucketSize === 0 || minVal + bucketSize === minVal) {
          // Uniform data: all values are the same — single bucket with actual count
          return {
            success: true,
            column: resolvedCol,
            range: { min: minVal, max: maxVal },
            bucketSize: 0,
            buckets: [
              { bucket: 0, min: minVal, max: maxVal, count: rowCount },
            ],
          };
        }

        const getBucketBoundary = (k: number): number => {
          if (k <= 0) return minVal;
          if (k >= input.buckets) return maxVal;
          const direct = minVal + k * bucketSize;
          const interpolated = Number.isFinite(direct)
            ? direct
            : ((input.buckets - k) / input.buckets) * minVal +
              (k / input.buckets) * maxVal;
          return normZero(Math.min(maxVal, Math.max(minVal, interpolated)));
        };

        const bucketCases = [];
        for (let i = 0; i < input.buckets; i++) {
          const bucketMin = getBucketBoundary(i);
          const bucketMax = getBucketBoundary(i + 1);
          let caseSql: string;
          if (input.buckets === 1) {
            caseSql = `SUM(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN 1 ELSE 0 END) as bucket_${i}`;
          } else if (i === 0) {
            caseSql = `SUM(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < ${bucketMax} THEN 1 ELSE 0 END) as bucket_${i}`;
          } else if (i === input.buckets - 1) {
            caseSql = `SUM(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} >= ${bucketMin} AND ${column} < 9e999 THEN 1 ELSE 0 END) as bucket_${i}`;
          } else {
            caseSql = `SUM(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} >= ${bucketMin} AND ${column} < ${bucketMax} THEN 1 ELSE 0 END) as bucket_${i}`;
          }
          bucketCases.push(caseSql);
        }

        let sql = `SELECT ${bucketCases.join(", ")} FROM ${table}`;
        if (whereClauseSql !== "") {
          sql += ` WHERE ${whereClauseSql}`;
        }

        const result = await adapter.executeReadQuery(sql, whereParams);

        const buckets = [];
        for (let i = 0; i < input.buckets; i++) {
          const bucketMin = getBucketBoundary(i);
          const bucketMax = getBucketBoundary(i + 1);
          buckets.push({
            bucket: i,
            min: bucketMin,
            max: bucketMax,
            count: Number(result.rows?.[0]?.[`bucket_${i}`] ?? 0),
          });
        }

        return {
          success: true,
          column: resolvedCol,
          range: { min: minVal, max: maxVal },
          bucketSize,
          buckets,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
