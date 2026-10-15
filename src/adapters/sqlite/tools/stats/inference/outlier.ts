import {
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
} from "../helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { resolveAliases } from "../../../types.js";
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
        if (!isIntPk) {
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
  return null;
}

async function fetchOutliersWithRowid(
  adapter: SqliteAdapter,
  safeTable: string,
  safeColumn: string,
  conditions: string,
  whereParams: unknown[],
  lowerBound: number,
  upperBound: number,
  queryLimit: number,
  tableCheck: { schema: string; table: string },
): Promise<{ value: number; rowid?: number }[]> {
  let outlierRows: Record<string, unknown>[];
  const rowidExpr = await resolveUnshadowedRowidExpr(adapter, tableCheck);
  if (rowidExpr !== null) {
    try {
      const outlierResult = await adapter.executeReadQuery(
        `SELECT ${rowidExpr} AS __mcp_rowid__, ${safeColumn} AS value FROM ${safeTable}
         WHERE ${safeColumn} IS NOT NULL${conditions}
           AND (${safeColumn} < ? OR ${safeColumn} > ?)
         LIMIT ${queryLimit}`,
        [...whereParams, lowerBound, upperBound],
      );
      outlierRows = outlierResult.rows ?? [];
    } catch {
      const outlierResult = await adapter.executeReadQuery(
        `SELECT ${safeColumn} AS value FROM ${safeTable}
         WHERE ${safeColumn} IS NOT NULL${conditions}
           AND (${safeColumn} < ? OR ${safeColumn} > ?)
         LIMIT ${queryLimit}`,
        [...whereParams, lowerBound, upperBound],
      );
      outlierRows = outlierResult.rows ?? [];
    }
  } else {
    const outlierResult = await adapter.executeReadQuery(
      `SELECT ${safeColumn} AS value FROM ${safeTable}
       WHERE ${safeColumn} IS NOT NULL${conditions}
         AND (${safeColumn} < ? OR ${safeColumn} > ?)
       LIMIT ${queryLimit}`,
      [...whereParams, lowerBound, upperBound],
    );
    outlierRows = outlierResult.rows ?? [];
  }

  return outlierRows.map((row) => {
    const rowid = row["__mcp_rowid__"];
    return {
      value: Number(row["value"]),
      ...(typeof rowid === "number" && Number.isFinite(rowid) ? { rowid } : {}),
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
        let aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          columnName: "column",
          col: "column",
          max: "maxOutliers",
          maxResults: "maxOutliers",
        });
        aliasedParams = resolveAliases(aliasedParams, {
          condition: "conditions",
          filter: "conditions",
          where: "whereClause",
        });

        const rawObj =
          typeof aliasedParams === "object" && aliasedParams !== null
            ? (aliasedParams as Record<string, unknown>)
            : {};
        const hasExplicitLimit = rawObj["limit"] !== undefined;
        const hasExplicitMaxOutliers = rawObj["maxOutliers"] !== undefined;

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

        const tableCheck = await validateTableExists(adapter, input.table);
        await validateColumnExists(adapter, input.table, input.column);
        await validateNumericColumn(adapter, input.table, input.column);

        const safeTable = formatStatTable(input.table, tableCheck);
        const colParsed = parseTableReference(input.column);
        const safeColumn =
          colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
            ? quoteSingleIdentifier(colParsed.table)
            : quoteSingleIdentifier(unquoteIdentifier(input.column));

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

        if (input.method === "zscore") {
          const threshold = input.threshold ?? 3;

          const pass1Result = await adapter.executeReadQuery(
            `SELECT COUNT(*) as total,
                    AVG(CAST(${safeColumn} AS REAL)) as mean,
                    MIN(CAST(${safeColumn} AS REAL)) as min_val,
                    MAX(ABS(CAST(${safeColumn} AS REAL))) as max_abs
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

          if (total === 1) {
            const singleMean = Number(
              pass1Row?.["mean"] ?? pass1Row?.["min_val"] ?? 0,
            );
            if (!Number.isFinite(singleMean)) {
              throw new DbMcpError(
                "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.",
                "MATH_INVALID_RESULT",
                ErrorCategory.VALIDATION,
              );
            }
            return {
              success: true,
              method: "zscore",
              stats: {
                mean: singleMean,
                stdDev: 0,
                lowerBound: singleMean,
                upperBound: singleMean,
              },
              outlierCount: 0,
              totalRows: 1,
              outliers: [],
            };
          }

          const maxAbs = Number(pass1Row?.["max_abs"] ?? 0);
          if (!Number.isFinite(maxAbs)) {
            throw new DbMcpError(
              "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.",
              "MATH_INVALID_RESULT",
              ErrorCategory.VALIDATION,
            );
          }

          const scale = computePowerOf2Scale(maxAbs);
          let scaledMean: number;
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

          const pass2Result = await adapter.executeReadQuery(
            `SELECT SUM(((CAST(${safeColumn} AS REAL) / ?) - ?) * ((CAST(${safeColumn} AS REAL) / ?) - ?)) / (COUNT(*) - 1) as scaled_variance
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
          const mean = scaledMean * scale;
          const stdDev = Math.sqrt(scaledVariance) * scale;

          const lowerBound = mean - threshold * stdDev;
          const upperBound = mean + threshold * stdDev;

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
               AND (${safeColumn} < ? OR ${safeColumn} > ?)`,
            [...whereParams, lowerBound, upperBound],
          );
          const actualTotalOutliers = Number(countResult.rows?.[0]?.["c"] ?? 0);

          const outliers = await fetchOutliersWithRowid(
            adapter,
            safeTable,
            safeColumn,
            conditions,
            whereParams,
            lowerBound,
            upperBound,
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

          const countResult = await adapter.executeReadQuery(
            `SELECT COUNT(*) as c FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL${conditions}`,
            [...whereParams],
          );

          const n = Number(countResult.rows?.[0]?.["c"] ?? 0);

          if (n === 0) {
            throw new DbMcpError(
              `Insufficient data in table '${input.table}' for outlier detection (need at least 1 point, got 0)`,
              "STATS_INSUFFICIENT_SAMPLE",
              ErrorCategory.VALIDATION,
            );
          }

          const q1Idx = Math.floor(n * 0.25);
          const q3Idx = Math.floor(n * 0.75);

          const q1Result = await adapter.executeReadQuery(
            `SELECT ${safeColumn} as value FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL${conditions}
             ORDER BY ${safeColumn}
             LIMIT 1 OFFSET ?`,
            [...whereParams, q1Idx],
          );

          const q3Result = await adapter.executeReadQuery(
            `SELECT ${safeColumn} as value FROM ${safeTable}
             WHERE ${safeColumn} IS NOT NULL${conditions}
             ORDER BY ${safeColumn}
             LIMIT 1 OFFSET ?`,
            [...whereParams, q3Idx],
          );

          const q1 = Number(q1Result.rows?.[0]?.["value"] ?? 0);
          const q3 = Number(q3Result.rows?.[0]?.["value"] ?? 0);
          const iqr = q3 - q1;

          const lowerBound = q1 - multiplier * iqr;
          const upperBound = q3 + multiplier * iqr;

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
               AND (${safeColumn} < ? OR ${safeColumn} > ?)`,
            [...whereParams, lowerBound, upperBound],
          );
          const actualTotalOutliers = Number(
            countResultOuter.rows?.[0]?.["c"] ?? 0,
          );

          const outliers = await fetchOutliersWithRowid(
            adapter,
            safeTable,
            safeColumn,
            conditions,
            whereParams,
            lowerBound,
            upperBound,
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
