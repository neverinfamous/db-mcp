import { buildWhereClause } from "../../../../../utils/where-clause.js";
import { validateColumnsExist, validateNumericColumn } from "../helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteIdentifier } from "../../../../../utils/index.js";
import {
  formatHandlerError,
  DbMcpError,
  ErrorCategory,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import { RegressionSchema } from "../../../schemas/stats.js";
import { StatsRegressionOutputSchema } from "../../../schemas/stats.js";
import {
  matrixTranspose,
  matrixMultiply,
  matrixInverse,
} from "../math-helpers.js";

/**
 * Linear/polynomial regression analysis
 */
export function createRegressionTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_regression",
    description:
      "Perform linear or polynomial regression analysis between two columns.",
    group: "stats",
    inputSchema: RegressionSchema,
    outputSchema: StatsRegressionOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Regression Analysis"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = RegressionSchema.parse(params);

        if (input.degree < 1 || input.degree > 3) {
          throw new ValidationError(
            `'degree' must be between 1 and 3 (got ${input.degree})`,
            "INVALID_INPUT"
          );
        }

        await validateColumnsExist(adapter, input.table, [input.xColumn, input.yColumn]);

        await validateNumericColumn(adapter, input.table, input.xColumn);
        await validateNumericColumn(adapter, input.table, input.yColumn);

        const safeTable = quoteIdentifier(input.table);
        const safeXColumn = quoteIdentifier(input.xColumn);
        const safeYColumn = quoteIdentifier(input.yColumn);

        if (input.conditions || input.whereClause) {
          // validateWhereClause() removed
        }

        const { sql: whereSql, params: whereParams } = (input.conditions || input.whereClause)
          ? buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined))
          : { sql: "", params: [] };

        const andClause = whereSql !== ""
          ? ` AND ${whereSql}`
          : "";
        const degree = input.degree ?? 1;

        const sql = `
          SELECT ${safeXColumn} as x, ${safeYColumn} as y
          FROM ${safeTable}
          WHERE ${safeXColumn} IS NOT NULL AND typeof(${safeXColumn}) IN ('integer', 'real') AND CAST(${safeXColumn} AS TEXT) NOT IN ('Inf', '-Inf', 'NaN')
            AND ${safeYColumn} IS NOT NULL AND typeof(${safeYColumn}) IN ('integer', 'real') AND CAST(${safeYColumn} AS TEXT) NOT IN ('Inf', '-Inf', 'NaN')${andClause}
        `;

        const result = await adapter.executeReadQuery(sql, whereParams);
        const rows = result.rows ?? [];
        const n = rows.length;

        if (n < degree + 1) {
          throw new DbMcpError(
            `Insufficient data in table '${input.table}' for degree ${degree} regression (need at least ${degree + 1} points, got ${n})`,
            "STATS_INSUFFICIENT_SAMPLE",
            ErrorCategory.VALIDATION,
          );
        }

        const X: number[][] = [];
        const y: number[][] = [];
        let sumY = 0;

        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (!row) continue;
          const px = Number(row["x"]);
          const py = Number(row["y"]);
          X.push(Array.from({ length: degree + 1 }, (_, j) => Math.pow(px, j)));
          y.push([py]);
          sumY += py;
        }

        const Xt = matrixTranspose(X);
        const XtX = matrixMultiply(Xt, X);
        const XtXInv = matrixInverse(XtX);
        const XtY = matrixMultiply(Xt, y);
        const beta = matrixMultiply(XtXInv, XtY).map(
          (r: number[]) => r[0] ?? 0,
        );

        const meanY = sumY / n;
        let ssRes = 0;
        let ssTot = 0;

        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (!row) continue;
          const px = Number(row["x"]);
          const py = Number(row["y"]);
          let predicted = 0;
          for (let j = 0; j <= degree; j++) {
            predicted += (beta[j] ?? 0) * Math.pow(px, j);
          }
          ssRes += Math.pow(py - predicted, 2);
          ssTot += Math.pow(py - meanY, 2);
        }
        const rSquared = ssTot === 0 ? 1 : 1 - ssRes / ssTot;

        const coefficients: {
          intercept: number;
          linear?: number;
          quadratic?: number;
          cubic?: number;
        } = {
          intercept: beta[0] ?? 0,
        };

        if (degree >= 1) coefficients.linear = beta[1] ?? 0;
        if (degree >= 2) coefficients.quadratic = beta[2] ?? 0;
        if (degree >= 3) coefficients.cubic = beta[3] ?? 0;

        // Prevent NaN/Infinity from being serialized as null and violating the schema
        if (
          !Number.isFinite(coefficients.intercept) ||
          (coefficients.linear !== undefined && !Number.isFinite(coefficients.linear)) ||
          (coefficients.quadratic !== undefined && !Number.isFinite(coefficients.quadratic)) ||
          (coefficients.cubic !== undefined && !Number.isFinite(coefficients.cubic)) ||
          !Number.isFinite(rSquared)
        ) {
          throw new DbMcpError(
            "Regression calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values or lack variance.",
            "MATH_INVALID_RESULT",
            ErrorCategory.VALIDATION
          );
        }

        const terms: string[] = [];
        const formatTerm = (coef: number, powerStr: string): string => {
          if (terms.length === 0) {
            return `${coef.toFixed(4)}${powerStr}`;
          }
          const sign = coef >= 0 ? " + " : " - ";
          return `${sign}${Math.abs(coef).toFixed(4)}${powerStr}`;
        };

        if (degree >= 3 && beta[3] !== undefined) {
          terms.push(formatTerm(beta[3], "x³"));
        }
        if (degree >= 2 && beta[2] !== undefined) {
          terms.push(formatTerm(beta[2], "x²"));
        }
        if (degree >= 1 && beta[1] !== undefined) {
          terms.push(formatTerm(beta[1], "x"));
        }
        terms.push(formatTerm(beta[0] ?? 0, ""));

        const equation = `y = ${terms.join("")}`;

        return {
          success: true,
          type: degree === 1 ? "linear" : `polynomial_${degree}`,
          sampleSize: n,
          coefficients,
          rSquared: Math.round(rSquared * 10000) / 10000,
          equation,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
