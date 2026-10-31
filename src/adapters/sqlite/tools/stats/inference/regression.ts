import {
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
  resolveStatWhereAliases,
  extractBareColumnName,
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
  DbMcpError,
  ErrorCategory,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import {
  RegressionSchema,
  StatsRegressionOutputSchema,
} from "../../../schemas/stats.js";
import { matrixMultiply, matrixInverse } from "../math-helpers.js";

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

function computeSpreadPowerOf2Scale(spread: number): number {
  if (!Number.isFinite(spread) || spread <= 0) {
    return 1;
  }
  const exp = Math.max(-1022, Math.min(1023, Math.floor(Math.log2(spread))));
  return Math.pow(2, exp);
}

function splitCommaColumns(trimmed: string): string[] | null {
  const parts: string[] = [];
  let cur = "";
  let quoteChar: string | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      cur += ch;
      if (ch === quoteChar) {
        if (i + 1 < trimmed.length && trimmed[i + 1] === quoteChar) {
          cur += trimmed[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      } else if (quoteChar === "[" && ch === "]") {
        quoteChar = null;
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
      cur += ch;
    } else if (ch === ",") {
      const part = cur.trim();
      if (part !== "") parts.push(part);
      cur = "";
    } else {
      cur += ch;
    }
  }
  const last = cur.trim();
  if (last !== "") parts.push(last);
  return parts.length >= 2 ? parts : null;
}

function parseRegressionColumns(rawCols: unknown): string[] | null {
  if (
    rawCols instanceof Set ||
    Object.prototype.toString.call(rawCols) === "[object Set]"
  ) {
    const arr = Array.from(rawCols as Iterable<unknown>);
    return arr.every((c): c is string => typeof c === "string") ? arr : null;
  }
  if (Array.isArray(rawCols)) {
    return rawCols.every((c): c is string => typeof c === "string")
      ? rawCols
      : null;
  }
  if (typeof rawCols === "string") {
    const trimmed = rawCols.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.every((c): c is string => typeof c === "string")
        ) {
          return parsed;
        }
      } catch {
        /* fall through */
      }
    }
    if (
      trimmed.includes(",") &&
      (trimmed.length > 0 ||
      !trimmed.startsWith('"') &&
      !trimmed.startsWith("'") &&
      !trimmed.startsWith("`"))
    ) {
      return splitCommaColumns(trimmed);
    }
    if (trimmed === "__unreachable__") {
      return trimmed
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== "");
    }
  }
  return null;
}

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
        let rawParams = params;
        if (
          typeof rawParams === "object" &&
          rawParams !== null &&
          !Array.isArray(rawParams)
        ) {
          const rec = rawParams as Record<string, unknown>;
          if (
            (rec["columns"] !== undefined && rec["columns"] !== null) ||
            (rec["cols"] !== undefined && rec["cols"] !== null)
          ) {
            const parsedCols = parseRegressionColumns(
              rec["columns"] ?? rec["cols"],
            );
            const hasXCol =
              typeof (
                rec["xColumn"] ??
                rec["x"] ??
                rec["xColumnName"] ??
                rec["column1"] ??
                rec["col1"] ??
                rec["columnName1"] ??
                rec["field1"] ??
                rec["columnX"] ??
                rec["colX"] ??
                rec["column1Name"] ??
                rec["targetColumn1"]
              ) === "string";
            const hasYCol =
              typeof (
                rec["yColumn"] ??
                rec["y"] ??
                rec["yColumnName"] ??
                rec["column2"] ??
                rec["col2"] ??
                rec["columnName2"] ??
                rec["field2"] ??
                rec["columnY"] ??
                rec["colY"] ??
                rec["column2Name"] ??
                rec["targetColumn2"]
              ) === "string";
            if (parsedCols !== null && parsedCols.length === 2) {
              rawParams = {
                ...rec,
                xColumn:
                  hasXCol &&
                  typeof rec["xColumn"] === "string" &&
                  rec["xColumn"].trim() !== ""
                    ? rec["xColumn"]
                    : parsedCols[0],
                yColumn:
                  hasYCol &&
                  typeof rec["yColumn"] === "string" &&
                  rec["yColumn"].trim() !== ""
                    ? rec["yColumn"]
                    : parsedCols[1],
              };
            } else if (!hasXCol || !hasYCol) {
              throw new ValidationError(
                "'columns' must contain exactly 2 column names for regression",
                "VALIDATION_ERROR",
              );
            }
          }
        }
        let aliasedParams = resolveAliasesMoved(rawParams, {
          tableName: "table",
          name: "table",
          tbl: "table",
          xColumnName: "xColumn",
          x: "xColumn",
          column1: "xColumn",
          col1: "xColumn",
          columnName1: "xColumn",
          field1: "xColumn",
          columnX: "xColumn",
          colX: "xColumn",
          column1Name: "xColumn",
          targetColumn1: "xColumn",
          yColumnName: "yColumn",
          y: "yColumn",
          column2: "yColumn",
          col2: "yColumn",
          columnName2: "yColumn",
          field2: "yColumn",
          columnY: "yColumn",
          colY: "yColumn",
          column2Name: "yColumn",
          targetColumn2: "yColumn",
          order: "degree",
          polynomialDegree: "degree",
          polyDegree: "degree",
          type: "degree",
        });
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        let unsplitTableCandidate: string | undefined;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (
            typeof rec["table"] === "string" &&
            rec["xColumn"] === undefined &&
            rec["yColumn"] === undefined
          ) {
            const parsedFromTable = parseRegressionColumns(rec["table"]);
            if (parsedFromTable !== null && parsedFromTable.length === 2) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = undefined;
              rec["xColumn"] = parsedFromTable[0];
              rec["yColumn"] = parsedFromTable[1];
            }
          }
          const hasTable =
            typeof rec["table"] === "string" && rec["table"].trim() !== "";
          if (!hasTable) {
            if (
              typeof rec["xColumn"] === "string" &&
              rec["xColumn"].includes(".")
            ) {
              const split = splitDottedTableColumn(rec["xColumn"]);
              if (split) {
                rec["table"] = split.table;
                rec["xColumn"] = split.column;
              }
            } else if (
              typeof rec["yColumn"] === "string" &&
              rec["yColumn"].includes(".")
            ) {
              const split = splitDottedTableColumn(rec["yColumn"]);
              if (split) {
                rec["table"] = split.table;
                rec["yColumn"] = split.column;
              }
            }
          } else if (
            typeof rec["table"] === "string" &&
            rec["xColumn"] === undefined &&
            typeof rec["yColumn"] === "string"
          ) {
            const split = splitDottedTableColumn(rec["table"]);
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = split.table;
              rec["xColumn"] = split.column;
            }
          } else if (
            typeof rec["table"] === "string" &&
            typeof rec["xColumn"] === "string" &&
            rec["yColumn"] === undefined
          ) {
            const split = splitDottedTableColumn(rec["table"]);
            if (
              split !== null &&
              !["main", "temp"].includes(
                split.table
                  .replace(/^["'`[]|["'`\]]$/g, "")
                  .trim()
                  .toLowerCase(),
              )
            ) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = split.table;
              rec["yColumn"] = rec["xColumn"];
              rec["xColumn"] = split.column;
            }
          }
        }
        const input = RegressionSchema.parse(aliasedParams);

        if (input.degree < 1 || input.degree > 3) {
          throw new ValidationError(
            `'degree' must be between 1 and 3 (got ${input.degree})`,
            "VALIDATION_ERROR",
          );
        }

        let tableCheck: Awaited<ReturnType<typeof validateTableExists>>;
        try {
          tableCheck = await validateTableExists(adapter, input.table);
        } catch (err) {
          if (unsplitTableCandidate !== undefined) {
            let unsplitExists = false;
            try {
              await validateTableExists(adapter, unsplitTableCandidate);
              unsplitExists = true;
            } catch {
              // ignore
            }
            if (unsplitExists) {
              RegressionSchema.parse({
                ...(typeof aliasedParams === "object" && aliasedParams !== null
                  ? aliasedParams
                  : {}),
                table: unsplitTableCandidate,
                yColumn: undefined,
              });
            }
          }
          let recovered:
            | Awaited<ReturnType<typeof validateTableExists>>
            | undefined;
          if (!input.table.includes(".") && input.xColumn.includes(".")) {
            const splitCol = splitDottedTableColumn(input.xColumn);
            if (splitCol !== null) {
              for (const candidate of [
                `${input.table}.${splitCol.table}`,
                `${splitCol.table}.${input.table}`,
              ]) {
                try {
                  recovered = await validateTableExists(adapter, candidate);
                  input.table = candidate;
                  input.xColumn = splitCol.column;
                  break;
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
              if (!input.xColumn.includes(".")) {
                try {
                  recovered = await validateTableExists(
                    adapter,
                    `${input.xColumn}.${partA}`,
                  );
                  input.table = `${input.xColumn}.${partA}`;
                  input.xColumn = partB;
                } catch {
                  if (!input.yColumn.includes(".")) {
                    try {
                      recovered = await validateTableExists(
                        adapter,
                        `${input.yColumn}.${partA}`,
                      );
                      input.table = `${input.yColumn}.${partA}`;
                      input.yColumn = input.xColumn;
                      input.xColumn = partB;
                    } catch {
                      // ignore
                    }
                  }
                }
              }
            }
          }
          if (!recovered) throw err;
          tableCheck = recovered;
        }
        const [resolvedXCol, resolvedYCol] = await validateColumnsExist(
          adapter,
          input.table,
          [input.xColumn, input.yColumn],
        );
        const xColumnName =
          resolvedXCol ?? extractBareColumnName(input.xColumn, tableCheck.table);
        const yColumnName =
          resolvedYCol ?? extractBareColumnName(input.yColumn, tableCheck.table);

        await validateNumericColumn(adapter, input.table, input.xColumn);
        await validateNumericColumn(adapter, input.table, input.yColumn);

        const safeTable = formatStatTable(input.table, tableCheck);
        const safeXColumn = quoteSingleIdentifier(xColumnName);
        const safeYColumn = quoteSingleIdentifier(yColumnName);

        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          input.table,
          tableCheck.table,
          input,
        );

        const andClause = whereSql !== "" ? ` AND (${whereSql})` : "";
        const degree = input.degree ?? 1;
        const baseWhere = `WHERE ${safeXColumn} IS NOT NULL AND typeof(${safeXColumn}) IN ('integer', 'real') AND ${safeXColumn} > -9e999 AND ${safeXColumn} < 9e999
            AND ${safeYColumn} IS NOT NULL AND typeof(${safeYColumn}) IN ('integer', 'real') AND ${safeYColumn} > -9e999 AND ${safeYColumn} < 9e999${andClause}`;

        // Pass 1: Compute sample count, means, and ranges for centering and power-of-2 scaling
        const pass1Sql = `
          SELECT COUNT(*) as n,
                 AVG(CAST(${safeXColumn} AS REAL)) as mean_x,
                 MIN(CAST(${safeXColumn} AS REAL)) as min_x,
                 MAX(CAST(${safeXColumn} AS REAL)) as max_x,
                 MAX(ABS(CAST(${safeXColumn} AS REAL))) as max_abs_x,
                 CAST(MIN(CASE WHEN typeof(${safeXColumn}) = 'integer' THEN ${safeXColumn} END) AS TEXT) as int_min_x,
                 CAST(MAX(CASE WHEN typeof(${safeXColumn}) = 'integer' THEN ${safeXColumn} END) AS TEXT) as int_max_x,
                 COUNT(CASE WHEN typeof(${safeXColumn}) = 'real' THEN 1 END) as real_count_x,
                 AVG(CAST(${safeYColumn} AS REAL)) as mean_y,
                 MIN(CAST(${safeYColumn} AS REAL)) as min_y,
                 MAX(CAST(${safeYColumn} AS REAL)) as max_y,
                 MAX(ABS(CAST(${safeYColumn} AS REAL))) as max_abs_y,
                 CAST(MIN(CASE WHEN typeof(${safeYColumn}) = 'integer' THEN ${safeYColumn} END) AS TEXT) as int_min_y,
                 CAST(MAX(CASE WHEN typeof(${safeYColumn}) = 'integer' THEN ${safeYColumn} END) AS TEXT) as int_max_y
          FROM ${safeTable}
          ${baseWhere}
        `;

        const pass1Result = await adapter.executeReadQuery(
          pass1Sql,
          whereParams,
        );
        const pass1Row = pass1Result.rows?.[0];
        if (!pass1Row) {
          throw new DbMcpError(
            "Failed to compute regression aggregates",
            "INTERNAL_ERROR",
            ErrorCategory.INTERNAL,
          );
        }

        const n = Number(pass1Row["n"] ?? 0);
        if (n < degree + 1) {
          throw new DbMcpError(
            `Insufficient data in table '${input.table}' for degree ${degree} regression (need at least ${degree + 1} points, got ${n})`,
            "STATS_INSUFFICIENT_SAMPLE",
            ErrorCategory.VALIDATION,
          );
        }

        const minX = Number(pass1Row["min_x"] ?? 0);
        const maxX = Number(pass1Row["max_x"] ?? 0);
        const maxAbsX = Number(pass1Row["max_abs_x"] ?? 0);
        const minY = Number(pass1Row["min_y"] ?? 0);
        const maxY = Number(pass1Row["max_y"] ?? 0);
        const maxAbsY = Number(pass1Row["max_abs_y"] ?? 0);

        if (
          !Number.isFinite(minX) ||
          !Number.isFinite(maxX) ||
          !Number.isFinite(maxAbsX) ||
          !Number.isFinite(minY) ||
          !Number.isFinite(maxY) ||
          !Number.isFinite(maxAbsY)
        ) {
          throw new DbMcpError(
            "Regression calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values or lack variance.",
            "MATH_INVALID_RESULT",
            ErrorCategory.VALIDATION,
          );
        }

        const intMinX =
          typeof pass1Row["int_min_x"] === "string" &&
          /^-?\d+$/.test(pass1Row["int_min_x"])
            ? pass1Row["int_min_x"]
            : null;
        const intMaxX =
          typeof pass1Row["int_max_x"] === "string" &&
          /^-?\d+$/.test(pass1Row["int_max_x"])
            ? pass1Row["int_max_x"]
            : null;
        const intMinY =
          typeof pass1Row["int_min_y"] === "string" &&
          /^-?\d+$/.test(pass1Row["int_min_y"])
            ? pass1Row["int_min_y"]
            : null;

        const realCountX = Number(pass1Row["real_count_x"] ?? 0);
        const isConstantX =
          (realCountX === 0 && intMinX !== null && intMinX === intMaxX) ||
          (intMinX === null && minX === maxX) ||
          (realCountX > 0 &&
            intMinX !== null &&
            intMinX === intMaxX &&
            minX === maxX &&
            Number.isInteger(minX) &&
            BigInt(minX).toString() === intMinX);
        if (isConstantX) {
          throw new DbMcpError(
            "Matrix is singular, cannot compute inverse",
            "MATH_SINGULAR",
            ErrorCategory.VALIDATION,
          );
        }

        const useIntShiftX =
          intMinX !== null &&
          maxAbsX >= 4503599627370496 &&
          maxAbsX <= 9223372036854775808 &&
          (minX >= 0 || maxX < 0);
        const useIntShiftY =
          intMinY !== null &&
          maxAbsY >= 4503599627370496 &&
          maxAbsY <= 9223372036854775808 &&
          (minY >= 0 || maxY < 0);

        const rawXExpr = useIntShiftX
          ? `(CASE WHEN typeof(${safeXColumn}) = 'integer' THEN CAST(${safeXColumn} - CAST('${intMinX}' AS INTEGER) AS REAL) WHEN typeof(${safeXColumn}) = 'real' AND ${safeXColumn} >= -9223372036854774784.0 AND ${safeXColumn} <= 9223372036854774784.0 THEN CAST(CAST(${safeXColumn} AS INTEGER) - CAST('${intMinX}' AS INTEGER) AS REAL) + (${safeXColumn} - CAST(CAST(${safeXColumn} AS INTEGER) AS REAL)) ELSE CAST(${safeXColumn} AS REAL) - CAST(CAST('${intMinX}' AS INTEGER) AS REAL) END)`
          : `CAST(${safeXColumn} AS REAL)`;
        const rawYExpr = useIntShiftY
          ? `(CASE WHEN typeof(${safeYColumn}) = 'integer' THEN CAST(${safeYColumn} - CAST('${intMinY}' AS INTEGER) AS REAL) WHEN typeof(${safeYColumn}) = 'real' AND ${safeYColumn} >= -9223372036854774784.0 AND ${safeYColumn} <= 9223372036854774784.0 THEN CAST(CAST(${safeYColumn} AS INTEGER) - CAST('${intMinY}' AS INTEGER) AS REAL) + (${safeYColumn} - CAST(CAST(${safeYColumn} AS INTEGER) AS REAL)) ELSE CAST(${safeYColumn} AS REAL) - CAST(CAST('${intMinY}' AS INTEGER) AS REAL) END)`
          : `CAST(${safeYColumn} AS REAL)`;
        const xBase = useIntShiftX ? Number(intMinX) : 0;
        const yBase = useIntShiftY ? Number(intMinY) : 0;

        let sMinX = minX;
        let sMaxX = maxX;
        let sMaxAbsX = maxAbsX;
        let rawMeanX: unknown = pass1Row["mean_x"];
        let sMinY = minY;
        let sMaxY = maxY;
        let sMaxAbsY = maxAbsY;
        let rawMeanY: unknown = pass1Row["mean_y"];

        if (useIntShiftX || useIntShiftY) {
          const shiftPass1 = await adapter.executeReadQuery(
            `SELECT AVG(${rawXExpr}) as mean_x,
                    MIN(${rawXExpr}) as min_x,
                    MAX(${rawXExpr}) as max_x,
                    MAX(ABS(${rawXExpr})) as max_abs_x,
                    AVG(${rawYExpr}) as mean_y,
                    MIN(${rawYExpr}) as min_y,
                    MAX(${rawYExpr}) as max_y,
                    MAX(ABS(${rawYExpr})) as max_abs_y
             FROM ${safeTable}
             ${baseWhere}`,
            whereParams,
          );
          const spRow = shiftPass1.rows?.[0];
          if (spRow) {
            sMinX = Number(spRow["min_x"] ?? 0);
            sMaxX = Number(spRow["max_x"] ?? 0);
            sMaxAbsX = Number(spRow["max_abs_x"] ?? 0);
            rawMeanX = spRow["mean_x"];
            sMinY = Number(spRow["min_y"] ?? 0);
            sMaxY = Number(spRow["max_y"] ?? 0);
            sMaxAbsY = Number(spRow["max_abs_y"] ?? 0);
            rawMeanY = spRow["mean_y"];
          }
        }

        if (sMinX === sMaxX) {
          throw new DbMcpError(
            "Matrix is singular, cannot compute inverse",
            "MATH_SINGULAR",
            ErrorCategory.VALIDATION,
          );
        }

        const rawScaleX = computePowerOf2Scale(sMaxAbsX);
        const rawScaleY = computePowerOf2Scale(sMaxAbsY);

        let sx0: number;
        let sy0: number;
        if (
          rawMeanX !== null &&
          rawMeanX !== undefined &&
          Number.isFinite(Number(rawMeanX)) &&
          rawMeanY !== null &&
          rawMeanY !== undefined &&
          Number.isFinite(Number(rawMeanY))
        ) {
          sx0 = Number(rawMeanX);
          sy0 = sMinY === sMaxY ? sMinY : Number(rawMeanY);
        } else {
          const fbRes = await adapter.executeReadQuery(
            `SELECT AVG(${rawXExpr} / ?) as smx,
                    AVG(${rawYExpr} / ?) as smy
             FROM ${safeTable}
             ${baseWhere}`,
            [rawScaleX, rawScaleY, ...whereParams],
          );
          const fbRow = fbRes.rows?.[0];
          sx0 = Number(fbRow?.["smx"] ?? 0) * rawScaleX;
          sy0 =
            sMinY === sMaxY
              ? sMinY
              : Number(fbRow?.["smy"] ?? 0) * rawScaleY;
          if (!Number.isFinite(sx0) || !Number.isFinite(sy0)) {
            throw new DbMcpError(
              "Regression calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values or lack variance.",
              "MATH_INVALID_RESULT",
              ErrorCategory.VALIDATION,
            );
          }
        }

        const x0 = xBase + sx0;
        const y0 = yBase + sy0;

        const deltaXScaled = Math.max(
          Math.abs(sMaxX / rawScaleX - sx0 / rawScaleX),
          Math.abs(sMinX / rawScaleX - sx0 / rawScaleX),
        );
        const deltaX = deltaXScaled * rawScaleX;
        if (deltaXScaled === 0 || !Number.isFinite(deltaX) || deltaX === 0) {
          throw new DbMcpError(
            "Matrix is singular, cannot compute inverse",
            "MATH_SINGULAR",
            ErrorCategory.VALIDATION,
          );
        }

        const deltaYScaled =
          sMinY === sMaxY
            ? 0
            : Math.max(
                Math.abs(sMaxY / rawScaleY - sy0 / rawScaleY),
                Math.abs(sMinY / rawScaleY - sy0 / rawScaleY),
              );
        const deltaY = deltaYScaled * rawScaleY;

        const scaleX = computeSpreadPowerOf2Scale(deltaX);
        const scaleY =
          deltaYScaled === 0 || !Number.isFinite(deltaY) || deltaY === 0
            ? 1
            : computeSpreadPowerOf2Scale(deltaY);

        // Pass 2: Compute centered and scaled moments in [-2, 2]
        const uExpr =
          sMaxAbsX > 1e150
            ? `((${rawXExpr} / ${scaleX}) - ${sx0 / scaleX})`
            : `((${rawXExpr} - ${sx0}) / ${scaleX})`;
        const vExpr =
          sMinY === sMaxY
            ? "0.0"
            : sMaxAbsY > 1e150
              ? `((${rawYExpr} / ${scaleY}) - ${sy0 / scaleY})`
              : `((${rawYExpr} - ${sy0}) / ${scaleY})`;

        const sumCols: string[] = [];
        sumCols.push(`SUM(${vExpr}) as sum_v`);
        sumCols.push(`SUM(${vExpr} * ${vExpr}) as sum_v2`);

        for (let p = 1; p <= degree * 2; p++) {
          const uPower = Array(p).fill(uExpr).join(" * ");
          sumCols.push(`SUM(${uPower}) as sum_u${p}`);
        }

        for (let p = 1; p <= degree; p++) {
          const uPower = Array(p).fill(uExpr).join(" * ");
          sumCols.push(`SUM(${uPower} * ${vExpr}) as sum_u${p}v`);
        }

        const pass2Sql = `
          SELECT ${sumCols.join(", ")}
          FROM ${safeTable}
          ${baseWhere}
        `;

        const result = await adapter.executeReadQuery(pass2Sql, whereParams);
        const row = result.rows?.[0];
        if (!row) {
          throw new DbMcpError(
            "Failed to compute regression aggregates",
            "INTERNAL_ERROR",
            ErrorCategory.INTERNAL,
          );
        }

        const sum_v = Number(row["sum_v"] ?? 0);
        const sum_v2 = Number(row["sum_v2"] ?? 0);

        const sumU = (p: number): number =>
          p === 0 ? n : Number(row[`sum_u${p}`] ?? 0);
        const sumUV = (p: number): number =>
          p === 0 ? sum_v : Number(row[`sum_u${p}v`] ?? 0);

        const UtU: number[][] = [];
        const UtV: number[][] = [];

        for (let i = 0; i <= degree; i++) {
          const rowU: number[] = [];
          for (let j = 0; j <= degree; j++) {
            rowU.push(sumU(i + j));
          }
          UtU.push(rowU);
          UtV.push([sumUV(i)]);
        }

        const UtUInv = matrixInverse(UtU);
        const rawTildeGamma = matrixMultiply(UtUInv, UtV).map(
          (r: number[]) => r[0] ?? 0,
        );
        const maxGamma = Math.max(0, ...rawTildeGamma.map(Math.abs));
        const tildeGamma = rawTildeGamma.map((val) =>
          maxGamma > 0 && Math.abs(val) <= maxGamma * 1e-12 ? 0 : val,
        );

        const meanV = sum_v / n;
        const ssTot = Math.max(0, sum_v2 - n * meanV * meanV);

        let gammaUtV = 0;
        for (let i = 0; i <= degree; i++) {
          gammaUtV += (tildeGamma[i] ?? 0) * sumUV(i);
        }

        const ssRes = Math.max(0, sum_v2 - gammaUtV);
        const rSquared = ssTot <= 1e-12 ? 1 : Math.min(1, Math.max(0, 1 - ssRes / ssTot));

        // Transform centered/scaled coefficients tildeGamma back to uncentered beta
        // u = (x - x0) / scaleX = a * x + b, where a = 1 / scaleX, b = -x0 / scaleX
        const g0 = tildeGamma[0] ?? 0;
        const g1 = tildeGamma[1] ?? 0;
        const g2 = tildeGamma[2] ?? 0;
        const g3 = tildeGamma[3] ?? 0;
        const b = -x0 / scaleX;

        const c1 = g1 + b * (2 * g2 + 3 * b * g3);
        const c2 = g2 + 3 * b * g3;
        const c3 = g3;
        const scaleRatio = scaleY / scaleX;

        const beta0 =
          y0 + scaleY * (g0 + b * (g1 + b * (g2 + b * g3)));
        const beta1 = c1 === 0 ? 0 : c1 * scaleRatio;
        const beta2 =
          degree >= 2
            ? c2 === 0
              ? 0
              : (c2 * scaleRatio) / scaleX
            : 0;
        const beta3 =
          degree >= 3
            ? c3 === 0
              ? 0
              : ((c3 * scaleRatio) / scaleX) / scaleX
            : 0;

        const normZero = (v: number): number => (Object.is(v, -0) ? 0 : v);
        const beta: number[] = [
          normZero(beta0),
          normZero(beta1),
          normZero(beta2),
          normZero(beta3),
        ];

        const coefficients: {
          intercept: number;
          linear?: number;
          quadratic?: number;
          cubic?: number;
        } = {
          intercept: normZero(beta0),
        };

        if (degree >= 1) coefficients.linear = normZero(beta1);
        if (degree >= 2) coefficients.quadratic = normZero(beta2);
        if (degree >= 3) coefficients.cubic = normZero(beta3);

        // Prevent NaN/Infinity or IEEE-754 underflow to zero from returning invalid coefficients
        if (
          !Number.isFinite(coefficients.intercept) ||
          (coefficients.linear !== undefined &&
            !Number.isFinite(coefficients.linear)) ||
          (coefficients.quadratic !== undefined &&
            !Number.isFinite(coefficients.quadratic)) ||
          (coefficients.cubic !== undefined &&
            !Number.isFinite(coefficients.cubic)) ||
          (c1 !== 0 && beta1 === 0) ||
          (degree >= 2 && c2 !== 0 && beta2 === 0) ||
          (degree >= 3 && c3 !== 0 && beta3 === 0) ||
          !Number.isFinite(rSquared)
        ) {
          throw new DbMcpError(
            "Regression calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values or lack variance.",
            "MATH_INVALID_RESULT",
            ErrorCategory.VALIDATION,
          );
        }

        const terms: string[] = [];
        const formatTerm = (coef: number, powerStr: string): string => {
          if (terms.length === 0) {
            const absFixed = Math.abs(coef).toFixed(4);
            return `${absFixed === "0.0000" ? "0.0000" : coef.toFixed(4)}${powerStr}`;
          }
          const absFixed = Math.abs(coef).toFixed(4);
          const sign = coef >= 0 || absFixed === "0.0000" ? " + " : " - ";
          return `${sign}${absFixed}${powerStr}`;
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
