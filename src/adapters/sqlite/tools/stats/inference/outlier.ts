import {
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
  resolveStatWhereAliases,
  splitDottedTableColumn,
} from "../helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { resolveAliasesMoved } from "../../../types.js";
import {
  formatHandlerError,
  ValidationError,
  DbMcpError,
  ErrorCategory,
} from "../../../../../utils/errors/index.js";
import { OutlierSchema, StatsOutliersOutputSchema } from "../../../schemas/stats.js";

function computePowerOf2Scale(maxAbs: number): number {
  if (
    !Number.isFinite(maxAbs) ||
    maxAbs === 0 ||
    (maxAbs >= 1e-100 && maxAbs <= 1e100)
  ) {
    return 1;
  }
  const exp = Math.max(-1022, Math.min(1023, Math.floor(Math.log2(maxAbs))));
  return Math.pow(2, exp);
}

async function resolveUnshadowedRowidExpr(
  adapter: SqliteAdapter,
  tableCheck: { schema: string; table: string },
): Promise<string | null> {
  const pragmaQuery = tableCheck.schema
    ? "SELECT name, type, pk FROM pragma_table_xinfo(?, ?)"
    : "SELECT name, type, pk FROM pragma_table_xinfo(?)";
  const pragmaParams: unknown[] = tableCheck.schema
    ? [tableCheck.table, tableCheck.schema]
    : [tableCheck.table];
  const nonRowidCols = new Set<string>();
  let intPkCol: string | null = null;
  try {
    const res = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
    const rows = res.rows ?? [];
    const pkCount = rows.filter((r) => Number(r["pk"] ?? 0) > 0).length;
    for (const r of rows) {
      if (typeof r["name"] === "string") {
        const isIntPk =
          pkCount === 1 &&
          Number(r["pk"] ?? 0) === 1 &&
          typeof r["type"] === "string" &&
          r["type"].trim().toLowerCase() === "integer";
        if (isIntPk) {
          intPkCol = r["name"];
        } else {
          nonRowidCols.add(r["name"].toLowerCase());
        }
      }
    }
  } catch {
    // Fallback to default candidates
  }
  for (const candidate of ["rowid", "_rowid_", "oid"]) {
    if (!nonRowidCols.has(candidate)) {
      return quoteSingleIdentifier(candidate);
    }
  }
  return intPkCol !== null ? quoteSingleIdentifier(intPkCol) : null;
}

async function fetchOutliersWithRowid(
  adapter: SqliteAdapter,
  safeTable: string,
  safeColumn: string,
  valExpr: string,
  conditions: string,
  whereParams: unknown[],
  lowerBound: number,
  upperBound: number,
  queryLimit: number,
  tableCheck: { schema: string; table: string },
): Promise<{ value: number; rowid?: number | string }[]> {
  let outlierRows: Record<string, unknown>[];
  const rowidExpr = await resolveUnshadowedRowidExpr(adapter, tableCheck);
  if (rowidExpr !== null) {
    try {
      const outlierResult = await adapter.executeReadQuery(
        `SELECT CASE WHEN typeof(${rowidExpr}) = 'integer' AND (${rowidExpr} > 9007199254740991 OR ${rowidExpr} < -9007199254740991) THEN CAST(${rowidExpr} AS TEXT) ELSE ${rowidExpr} END AS __mcp_rowid__, ${safeColumn} AS value FROM ${safeTable}
         WHERE ${safeColumn} IS NOT NULL${conditions}
           AND (${valExpr} < ? OR ${valExpr} > ?)
         LIMIT ${queryLimit}`,
        [...whereParams, lowerBound, upperBound],
      );
      outlierRows = outlierResult.rows ?? [];
    } catch {
      const outlierResult = await adapter.executeReadQuery(
        `SELECT ${safeColumn} AS value FROM ${safeTable}
         WHERE ${safeColumn} IS NOT NULL${conditions}
           AND (${valExpr} < ? OR ${valExpr} > ?)
         LIMIT ${queryLimit}`,
        [...whereParams, lowerBound, upperBound],
      );
      outlierRows = outlierResult.rows ?? [];
    }
  } else {
    const outlierResult = await adapter.executeReadQuery(
      `SELECT ${safeColumn} AS value FROM ${safeTable}
       WHERE ${safeColumn} IS NOT NULL${conditions}
         AND (${valExpr} < ? OR ${valExpr} > ?)
       LIMIT ${queryLimit}`,
      [...whereParams, lowerBound, upperBound],
    );
    outlierRows = outlierResult.rows ?? [];
  }

  return outlierRows.map((row) => {
    const rowid = row["__mcp_rowid__"];
    return {
      value: Number(row["value"]) === 0 ? 0 : Number(row["value"]),
      ...((typeof rowid === "number" && Number.isFinite(rowid)) ||
      (typeof rowid === "string" && /^-?\d+$/.test(rowid))
        ? { rowid }
        : {}),
    };
  });
}

/**
 * Outlier detection using IQR or Z-score
 */
export function createOutlierTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_outliers",
    description:
      "Detect outliers using IQR (Interquartile Range) or Z-score method.",
    group: "stats",
    inputSchema: OutlierSchema,
    outputSchema: StatsOutliersOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Outlier Detection"),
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
          max: "maxOutliers",
          maxResults: "maxOutliers",
          maxRows: "maxOutliers",
          n: "maxOutliers",
          top: "maxOutliers",
          count: "maxOutliers",
        });
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        let unsplitTableCandidate: string | undefined;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (typeof rec["table"] === "string" && rec["column"] === undefined) {
            const split = splitDottedTableColumn(rec["table"]);
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["column"] === "string" &&
            rec["table"] === undefined
          ) {
            const split = splitDottedTableColumn(rec["column"]);
            if (split !== null) {
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          }
        }

        const rawObj =
          typeof aliasedParams === "object" && aliasedParams !== null
            ? (aliasedParams as Record<string, unknown>)
            : {};
        const hasExplicitLimit =
          rawObj["limit"] !== undefined && rawObj["limit"] !== null && !(typeof rawObj["limit"] === "string" && rawObj["limit"].trim() === "");
        const hasExplicitMaxOutliers =
          rawObj["maxOutliers"] !== undefined && rawObj["maxOutliers"] !== null && !(typeof rawObj["maxOutliers"] === "string" && rawObj["maxOutliers"].trim() === "");

        if (
          typeof rawObj["table"] === "string" &&
          typeof rawObj["column"] === "string" &&
          typeof rawObj["method"] === "string" &&
          !["iqr", "zscore", "z-score", "z_score", "interquartile", ""].includes(
            rawObj["method"].trim().toLowerCase(),
          )
        ) {
          const cleanSchema = rawObj["table"]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          const rawTbl = rawObj["column"].trim();
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanSchema}.${rawTbl}`
              : `"${cleanSchema}"."${rawTbl.replace(/"/g, '""')}"`;
          try {
            await validateTableExists(adapter, rawObj["table"]);
          } catch {
            try {
              await validateTableExists(adapter, combinedTbl);
              aliasedParams = {
                ...rawObj,
                table: combinedTbl,
                column: rawObj["method"],
                method: undefined,
              };
            } catch {
              const cleanCol = rawObj["column"]
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim();
              const rawTable = rawObj["table"].trim();
              const swappedTbl =
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable) ||
                /^["'`[].*["'`\]]$/.test(rawTable)
                  ? `${cleanCol}.${rawTable}`
                  : `"${cleanCol}"."${rawTable.replace(/"/g, '""')}"`;
              try {
                await validateTableExists(adapter, swappedTbl);
                aliasedParams = {
                  ...rawObj,
                  table: swappedTbl,
                  column: rawObj["method"],
                  method: undefined,
                };
              } catch {
                // Keep original params if combined table does not exist
              }
            }
          }
        }
        const input = OutlierSchema.parse(aliasedParams);

        // Validate maxOutliers bounds (was previously .min(1).max(500) in schema, moved here to avoid refinement leak)
        if (
          input.maxOutliers !== undefined &&
          (input.maxOutliers < 1 || input.maxOutliers > 500)
        ) {
          throw new ValidationError(
            `'maxOutliers' must be between 1 and 500 (got ${input.maxOutliers})`,
            "VALIDATION_ERROR",
          );
        }

        let tableCheck: { schema: string; table: string };
        try {
          tableCheck = await validateTableExists(adapter, input.table);
        } catch (tableErr: unknown) {
          if (unsplitTableCandidate !== undefined) {
            let unsplitExists = false;
            try {
              await validateTableExists(adapter, unsplitTableCandidate);
              unsplitExists = true;
            } catch {
              // ignore
            }
            if (unsplitExists) {
              OutlierSchema.parse({
                ...(typeof aliasedParams === "object" && aliasedParams !== null
                  ? aliasedParams
                  : {}),
                table: unsplitTableCandidate,
                column: undefined,
              });
            }
          }
          let recovered: { schema: string; table: string } | undefined;
          if (!input.table.includes(".") && input.column.includes(".")) {
            const splitCol = splitDottedTableColumn(input.column);
            if (splitCol !== null) {
              try {
                recovered = await validateTableExists(
                  adapter,
                  `${input.table}.${splitCol.table}`,
                );
                input.table = `${input.table}.${splitCol.table}`;
                input.column = splitCol.column;
              } catch {
                try {
                  recovered = await validateTableExists(
                    adapter,
                    `${splitCol.table}.${input.table}`,
                  );
                  input.table = `${splitCol.table}.${input.table}`;
                  input.column = splitCol.column;
                } catch {
                  // ignore
                }
              }
            }
          }
          if (!recovered && input.table.includes(".")) {
            const splitSwapped = splitDottedTableColumn(input.table);
            const dotIdx = input.table.indexOf(".");
            const partA =
              splitSwapped !== null
                ? splitSwapped.table
                : input.table.slice(0, dotIdx);
            const partB =
              splitSwapped !== null
                ? splitSwapped.column
                : input.table.slice(dotIdx + 1);
            try {
              recovered = await validateTableExists(
                adapter,
                `${partB}.${partA}`,
              );
              input.table = `${partB}.${partA}`;
            } catch {
              if (!input.column.includes(".")) {
                try {
                  recovered = await validateTableExists(
                    adapter,
                    `${input.column}.${partA}`,
                  );
                  input.table = `${input.column}.${partA}`;
                  input.column = partB;
                } catch {
                  // ignore
                }
              }
            }
          }
          if (!recovered) throw tableErr;
          tableCheck = recovered;
        }
        const resolvedCol = await validateColumnExists(
          adapter,
          input.table,
          input.column,
        );
        await validateNumericColumn(adapter, input.table, input.column);

        const safeTable = formatStatTable(input.table, tableCheck);
        const safeColumn = quoteSingleIdentifier(resolvedCol);

        const effectiveMax =
          hasExplicitLimit && hasExplicitMaxOutliers
            ? Math.min(input.limit, input.maxOutliers)
            : hasExplicitLimit
              ? Math.min(input.limit, 500)
              : input.maxOutliers;
        const queryLimit = effectiveMax;

        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          input.table,
          tableCheck.table,
          input,
        );

        const conditions =
          (whereSql !== "" ? ` AND (${whereSql})` : "") +
          ` AND typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999`;

        const pass1Result = await adapter.executeReadQuery(
          `SELECT COUNT(*) as total,
                  AVG(CAST(${safeColumn} AS REAL)) as mean,
                  MIN(CAST(${safeColumn} AS REAL)) as min_val,
                  MAX(CAST(${safeColumn} AS REAL)) as max_val,
                  MAX(ABS(CAST(${safeColumn} AS REAL))) as max_abs,
                  CAST(MIN(CASE WHEN typeof(${safeColumn}) = 'integer' THEN ${safeColumn} END) AS TEXT) as int_min,
                  CAST(MAX(CASE WHEN typeof(${safeColumn}) = 'integer' THEN ${safeColumn} END) AS TEXT) as int_max,
                  COUNT(CASE WHEN typeof(${safeColumn}) = 'real' THEN 1 END) as real_count
           FROM ${safeTable} WHERE ${safeColumn} IS NOT NULL${conditions}`,
          whereParams,
        );

        const pass1Row = pass1Result.rows?.[0];
        const total = Number(pass1Row?.["total"] ?? 0);

        if (total === 0) {
          throw new DbMcpError(
            `Insufficient data in table '${input.table}' for outlier detection (need at least 1 point, got 0)`,
            "STATS_INSUFFICIENT_SAMPLE",
            ErrorCategory.VALIDATION,
          );
        }

        const minVal = Number(pass1Row?.["min_val"] ?? 0);
        const maxVal = Number(pass1Row?.["max_val"] ?? 0);
        const maxAbs = Number(pass1Row?.["max_abs"] ?? 0);
        if (
          !Number.isFinite(minVal) ||
          !Number.isFinite(maxVal) ||
          !Number.isFinite(maxAbs)
        ) {
          throw new DbMcpError(
            "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.",
            "MATH_INVALID_RESULT",
            ErrorCategory.VALIDATION,
          );
        }

        const intMin =
          typeof pass1Row?.["int_min"] === "string" &&
          /^-?\d+$/.test(pass1Row["int_min"])
            ? pass1Row["int_min"]
            : null;
        const intMax =
          typeof pass1Row?.["int_max"] === "string" &&
          /^-?\d+$/.test(pass1Row["int_max"])
            ? pass1Row["int_max"]
            : null;
        const isConstantColumn =
          (Number(pass1Row?.["real_count"] ?? 0) === 0 &&
            intMin !== null &&
            intMin === intMax) ||
          (intMin === null && minVal === maxVal) ||
          (Number(pass1Row?.["real_count"] ?? 0) > 0 &&
            intMin !== null &&
            intMin === intMax &&
            minVal === maxVal &&
            Number.isInteger(minVal) &&
            BigInt(minVal).toString() === intMin);
        const useIntShift =
          intMin !== null &&
          maxAbs >= 4503599627370496 &&
          maxAbs <= 9223372036854775808 &&
          (minVal >= 0 || maxVal < 0);
        const valExpr = useIntShift
          ? `(CASE WHEN typeof(${safeColumn}) = 'integer' THEN CAST(${safeColumn} - CAST('${intMin}' AS INTEGER) AS REAL) WHEN typeof(${safeColumn}) = 'real' AND ${safeColumn} >= -9223372036854774784.0 AND ${safeColumn} <= 9223372036854774784.0 THEN CAST(CAST(${safeColumn} AS INTEGER) - CAST('${intMin}' AS INTEGER) AS REAL) + (${safeColumn} - CAST(CAST(${safeColumn} AS INTEGER) AS REAL)) ELSE CAST(${safeColumn} AS REAL) - CAST(CAST('${intMin}' AS INTEGER) AS REAL) END)`
          : `CAST(${safeColumn} AS REAL)`;
        const intBase = useIntShift ? Number(intMin) : 0;

        if (input.method === "zscore") {
          const threshold = input.threshold ?? 3;

          if (total === 1 || isConstantColumn) {
            return {
              success: true,
              method: "zscore",
              stats: {
                mean: minVal,
                stdDev: 0,
                lowerBound: minVal,
                upperBound: minVal,
              },
              outlierCount: 0,
              totalRows: total,
              outliers: [],
            };
          }

          let scale = computePowerOf2Scale(maxAbs);
          let scaledMean: number;
          if (useIntShift) {
            const shiftedStats = await adapter.executeReadQuery(
              `SELECT AVG(${valExpr}) as shifted_mean,
                      MAX(ABS(${valExpr})) as shifted_max_abs
               FROM ${safeTable} WHERE ${safeColumn} IS NOT NULL${conditions}`,
              whereParams,
            );
            const sRow = shiftedStats.rows?.[0];
            const sMaxAbs = Number(sRow?.["shifted_max_abs"] ?? 0);
            scale = computePowerOf2Scale(sMaxAbs);
            scaledMean = Number(sRow?.["shifted_mean"] ?? 0) / scale;
          } else {
            const rawMean = pass1Row?.["mean"];
            if (
              rawMean !== null &&
              rawMean !== undefined &&
              Number.isFinite(Number(rawMean))
            ) {
              scaledMean = Number(rawMean) / scale;
            } else {
              const meanFallback = await adapter.executeReadQuery(
                `SELECT AVG(CAST(${safeColumn} AS REAL) / ?) as scaled_mean
                 FROM ${safeTable} WHERE ${safeColumn} IS NOT NULL${conditions}`,
                [scale, ...whereParams],
              );
              const fbVal = meanFallback.rows?.[0]?.["scaled_mean"];
              if (
                fbVal === null ||
                fbVal === undefined ||
                !Number.isFinite(Number(fbVal))
              ) {
                throw new DbMcpError(
                  "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.",
                  "MATH_INVALID_RESULT",
                  ErrorCategory.VALIDATION,
                );
              }
              scaledMean = Number(fbVal);
            }
          }

          const pass2Result = await adapter.executeReadQuery(
            `SELECT SUM(((${valExpr} / ?) - ?) * ((${valExpr} / ?) - ?)) / (COUNT(*) - 1) as scaled_variance
             FROM ${safeTable} WHERE ${safeColumn} IS NOT NULL${conditions}`,
            [scale, scaledMean, scale, scaledMean, ...whereParams],
          );

          const rawScaledVar = pass2Result.rows?.[0]?.["scaled_variance"];
          if (rawScaledVar === null || rawScaledVar === undefined) {
            throw new DbMcpError(
              "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.",
              "MATH_INVALID_RESULT",
              ErrorCategory.VALIDATION,
            );
          }

          const scaledVariance = Math.max(0, Number(rawScaledVar));
          const exprMean = scaledMean * scale;
          const stdDev = Math.sqrt(scaledVariance) * scale;

          const exprLowerBound = exprMean - threshold * stdDev;
          const exprUpperBound = exprMean + threshold * stdDev;
          const mean = intBase + exprMean;
          const lowerBound = intBase + exprLowerBound;
          const upperBound = intBase + exprUpperBound;

          if (
            !Number.isFinite(mean) ||
            !Number.isFinite(stdDev) ||
            !Number.isFinite(lowerBound) ||
            !Number.isFinite(upperBound)
          ) {
            throw new DbMcpError(
              "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.",
              "MATH_INVALID_RESULT",
              ErrorCategory.VALIDATION,
            );
          }

          const countResult = await adapter.executeReadQuery(
            `SELECT COUNT(*) as c FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL${conditions}
               AND (${valExpr} < ? OR ${valExpr} > ?)`,
            [...whereParams, exprLowerBound, exprUpperBound],
          );
          const actualTotalOutliers = Number(countResult.rows?.[0]?.["c"] ?? 0);

          const outliers = await fetchOutliersWithRowid(
            adapter,
            safeTable,
            safeColumn,
            valExpr,
            conditions,
            whereParams,
            exprLowerBound,
            exprUpperBound,
            queryLimit,
            tableCheck,
          );

          const returnedOutliers = outliers.slice(0, effectiveMax);
          const truncated = actualTotalOutliers > returnedOutliers.length;

          return {
            success: true,
            method: "zscore",
            stats: { mean, stdDev, lowerBound, upperBound },
            outlierCount: actualTotalOutliers,
            totalRows: total,
            outliers: returnedOutliers,
            ...(truncated
              ? { truncated: true, totalOutliers: actualTotalOutliers }
              : {}),
          };
        } else {
          // IQR method
          const multiplier = input.threshold ?? 1.5;
          const n = total;

          if (n === 1 || isConstantColumn) {
            return {
              success: true,
              method: "iqr",
              stats: {
                q1: minVal,
                q3: minVal,
                iqr: 0,
                lowerBound: minVal,
                upperBound: minVal,
              },
              outlierCount: 0,
              totalRows: n,
              outliers: [],
            };
          }

          const q1Idx = Math.floor(n * 0.25);
          const q3Idx = Math.floor(n * 0.75);

          const q1Result = await adapter.executeReadQuery(
            `SELECT ${valExpr} as value FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL${conditions}
             ORDER BY ${safeColumn}
             LIMIT 1 OFFSET ?`,
            [...whereParams, q1Idx],
          );

          const q3Result = await adapter.executeReadQuery(
            `SELECT ${valExpr} as value FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL${conditions}
             ORDER BY ${safeColumn}
             LIMIT 1 OFFSET ?`,
            [...whereParams, q3Idx],
          );

          const exprQ1 = Number(q1Result.rows?.[0]?.["value"] ?? 0);
          const exprQ3 = Number(q3Result.rows?.[0]?.["value"] ?? 0);
          const iqr = exprQ3 - exprQ1;

          const exprLowerBound = exprQ1 - multiplier * iqr;
          const exprUpperBound = exprQ3 + multiplier * iqr;
          const q1 = intBase + exprQ1;
          const q3 = intBase + exprQ3;
          const lowerBound = intBase + exprLowerBound;
          const upperBound = intBase + exprUpperBound;

          if (
            !Number.isFinite(q1) ||
            !Number.isFinite(q3) ||
            !Number.isFinite(iqr) ||
            !Number.isFinite(lowerBound) ||
            !Number.isFinite(upperBound)
          ) {
            throw new DbMcpError(
              "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.",
              "MATH_INVALID_RESULT",
              ErrorCategory.VALIDATION,
            );
          }

          const countResultOuter = await adapter.executeReadQuery(
            `SELECT COUNT(*) as c FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL${conditions}
               AND (${valExpr} < ? OR ${valExpr} > ?)`,
            [...whereParams, exprLowerBound, exprUpperBound],
          );
          const actualTotalOutliers = Number(
            countResultOuter.rows?.[0]?.["c"] ?? 0,
          );

          const outliers = await fetchOutliersWithRowid(
            adapter,
            safeTable,
            safeColumn,
            valExpr,
            conditions,
            whereParams,
            exprLowerBound,
            exprUpperBound,
            queryLimit,
            tableCheck,
          );

          const returnedOutliers = outliers.slice(0, effectiveMax);
          const truncated = actualTotalOutliers > returnedOutliers.length;

          return {
            success: true,
            method: "iqr",
            stats: { q1, q3, iqr, lowerBound, upperBound },
            outlierCount: actualTotalOutliers,
            totalRows: n,
            outliers: returnedOutliers,
            ...(truncated
              ? { truncated: true, totalOutliers: actualTotalOutliers }
              : {}),
          };
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
