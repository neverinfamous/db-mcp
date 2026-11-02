import {
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
  extractBareColumnName,
  resolveStatWhereAliases,
  splitDottedTableColumn,
} from "./helpers.js";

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
  StatsCorrelationOutputSchema,
  CorrelationSchema,
} from "../../schemas/stats.js";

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

function parseCorrelationColumns(rawCols: unknown): string[] | null {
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
      trimmed.includes(",")



    ) {
      return splitCommaColumns(trimmed);



    }
  }
  return null;
}

/**
 * Correlation between two columns
 */
export function createCorrelationTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_correlation",
    description:
      "Calculate Pearson correlation coefficient between two numeric columns.",
    group: "stats",
    inputSchema: CorrelationSchema,
    outputSchema: StatsCorrelationOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Correlation"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        let rawParams = params;
        if (
          typeof rawParams === "object" &&
          rawParams !== null &&
          !Array.isArray(rawParams)
        ) {
          const rec = rawParams as Record<string, unknown>;
          // Check columns/cols tuple
          if (
            (rec["columns"] !== undefined && rec["columns"] !== null) ||
            (rec["cols"] !== undefined && rec["cols"] !== null)
          ) {
            const parsedCols = parseCorrelationColumns(rec["columns"] ?? rec["cols"]);
            const col1Candidate =
              rec["column1"] ??
              rec["col1"] ??
              rec["columnName1"] ??
              rec["field1"] ??
              rec["xColumnName"] ??
              rec["xColumn"] ??
              rec["columnX"] ??
              rec["colX"] ??
              rec["column1Name"] ??
              rec["targetColumn1"] ??
              rec["x"];
            const col2Candidate =
              rec["column2"] ??
              rec["col2"] ??
              rec["columnName2"] ??
              rec["field2"] ??
              rec["yColumnName"] ??
              rec["yColumn"] ??
              rec["columnY"] ??
              rec["colY"] ??
              rec["column2Name"] ??
              rec["targetColumn2"] ??
              rec["y"];
            const hasCol1 =
              typeof col1Candidate === "string" &&
              col1Candidate.trim() !== "";
            const hasCol2 =
              typeof col2Candidate === "string" &&
              col2Candidate.trim() !== "";
            if (parsedCols !== null && parsedCols.length === 2) {
              rawParams = {
                ...rec,
                column1: hasCol1 ? col1Candidate : parsedCols[0],
                column2: hasCol2 ? col2Candidate : parsedCols[1],
              };
            } else if (!hasCol1 || !hasCol2) {
              throw new ValidationError(
                "'columns' must contain exactly 2 column names for correlation",
                "VALIDATION_ERROR",
              );
            }
          }
        }
        let aliasedParams = resolveAliasesMoved(rawParams, {
          tableName: "table",
          name: "table",
          tbl: "table",
          col1: "column1",
          columnName1: "column1",
          field1: "column1",
          xColumnName: "column1",
          column1Name: "column1",
          targetColumn1: "column1",
          columnX: "column1",
          colX: "column1",
          xColumn: "column1",
          x: "column1",
          col2: "column2",
          columnName2: "column2",
          field2: "column2",
          yColumnName: "column2",
          column2Name: "column2",
          targetColumn2: "column2",
          columnY: "column2",
          colY: "column2",
          yColumn: "column2",
          y: "column2",
        });
        let unsplitTableCandidate: string | undefined;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (
            typeof rec["table"] === "string" &&
            rec["column1"] === undefined &&
            rec["column2"] === undefined
          ) {
            const parsedFromTable = parseCorrelationColumns(rec["table"]);
            if (parsedFromTable !== null && parsedFromTable.length === 2) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = undefined;
              rec["column1"] = parsedFromTable[0];
              rec["column2"] = parsedFromTable[1];
            }
          }
          const hasTable =
            typeof rec["table"] === "string" && rec["table"].trim() !== "";
          if (!hasTable) {
            if (
              typeof rec["column1"] === "string" &&
              rec["column1"].includes(".")
            ) {
              const split =
                splitDottedTableColumn(rec["column1"]) ??
                splitDottedTableColumn(unquoteIdentifier(rec["column1"]));
              if (split !== null) {
                rec["table"] = split.table;
                rec["column1"] = split.column;
              }
            } else if (
              typeof rec["column2"] === "string" &&
              rec["column2"].includes(".")
            ) {
              const split =
                splitDottedTableColumn(rec["column2"]) ??
                splitDottedTableColumn(unquoteIdentifier(rec["column2"]));
              if (split !== null) {
                rec["table"] = split.table;
                rec["column2"] = split.column;
              }
            }
          } else if (
            typeof rec["table"] === "string" &&
            rec["column1"] === undefined &&
            typeof rec["column2"] === "string"
          ) {
            const split =
              splitDottedTableColumn(rec["table"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["table"]));
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = split.table;
              rec["column1"] = split.column;
            }
          } else if (
            typeof rec["table"] === "string" &&
            typeof rec["column1"] === "string" &&
            rec["column2"] === undefined
          ) {
            const split =
              splitDottedTableColumn(rec["table"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["table"]));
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
              rec["column2"] = rec["column1"];
              rec["column1"] = split.column;
            }
          }
        }
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = CorrelationSchema.parse(aliasedParams);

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
              CorrelationSchema.parse({
                ...(typeof aliasedParams === "object" && aliasedParams !== null
                  ? aliasedParams
                  : {}),
                table: unsplitTableCandidate,
                column2: undefined,
              });
            }
          }
          let recovered: { schema: string; table: string } | undefined;
          if (!input.table.includes(".") && input.column1.includes(".")) {
            const splitCol =
              splitDottedTableColumn(input.column1) ??
              splitDottedTableColumn(unquoteIdentifier(input.column1));
            if (splitCol !== null) {
              for (const candidate of [
                `${input.table}.${splitCol.table}`,
                `${splitCol.table}.${input.table}`,
              ]) {
                try {
                  recovered = await validateTableExists(adapter, candidate);
                  input.table = candidate;
                  input.column1 = splitCol.column;
                  break;
                } catch {
                  // ignore
                }
              }
            }
          }
          if (!recovered && !input.table.includes(".") && input.column2.includes(".")) {
            const splitCol =
              splitDottedTableColumn(input.column2) ??
              splitDottedTableColumn(unquoteIdentifier(input.column2));
            if (splitCol !== null) {
              for (const candidate of [
                `${input.table}.${splitCol.table}`,
                `${splitCol.table}.${input.table}`,
              ]) {
                try {
                  recovered = await validateTableExists(adapter, candidate);
                  input.table = candidate;
                  input.column2 = splitCol.column;
                  break;
                } catch {
                  // ignore
                }
              }
            }
          }
          if (!recovered && input.table.includes(".")) {
            const splitTbl =
              splitDottedTableColumn(input.table) ??
              splitDottedTableColumn(unquoteIdentifier(input.table));
            const dotIdx = input.table.indexOf(".");
            const partA = splitTbl?.table ?? input.table.slice(0, dotIdx);
            const partB = splitTbl?.column ?? input.table.slice(dotIdx + 1);
            try {
              recovered = await validateTableExists(
                adapter,
                `${partB}.${partA}`,
              );
              input.table = `${partB}.${partA}`;
            } catch {
              if (!input.column1.includes(".")) {
                try {
                  recovered = await validateTableExists(
                    adapter,
                    `${input.column1}.${partA}`,
                  );
                  input.table = `${input.column1}.${partA}`;
                  input.column1 = partB;
                } catch {
                  // ignore
                }
              }
            }
          }
          if (!recovered) throw tableErr;
          tableCheck = recovered;
        }
        const [resolvedCol1, resolvedCol2] = await validateColumnsExist(
          adapter,
          input.table,
          [input.column1, input.column2],
        );
        const bareCol1 =
          resolvedCol1 ?? extractBareColumnName(input.column1, tableCheck.table);
        await validateNumericColumn(adapter, input.table, input.column1);
        const bareCol2 =
          resolvedCol2 ?? extractBareColumnName(input.column2, tableCheck.table);
        await validateNumericColumn(adapter, input.table, input.column2);

        const table = formatStatTable(input.table, tableCheck);
        const col1 = quoteSingleIdentifier(
          bareCol1,
        );
        const col2 = quoteSingleIdentifier(
          bareCol2,
        );

        let baseWhere = `WHERE ${col1} IS NOT NULL AND typeof(${col1}) IN ('integer', 'real') AND ${col1} > -9e999 AND ${col1} < 9e999 
            AND ${col2} IS NOT NULL AND typeof(${col2}) IN ('integer', 'real') AND ${col2} > -9e999 AND ${col2} < 9e999`;
        const { whereSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            input.table,
            tableCheck.table,
            input,
          );
        if (whereSql !== "") {
          baseWhere += ` AND (${whereSql})`;
        }

        const avgSql = `SELECT 
          COUNT(*) as n,
          AVG(CAST(${col1} AS REAL)) as avgX,
          AVG(CAST(${col2} AS REAL)) as avgY,
          MAX(ABS(CAST(${col1} AS REAL))) as maxAbsX,
          MAX(ABS(CAST(${col2} AS REAL))) as maxAbsY,
          MIN(CAST(${col1} AS REAL)) as minX,
          MAX(CAST(${col1} AS REAL)) as maxX,
          CAST(MIN(CASE WHEN typeof(${col1}) = 'integer' THEN ${col1} END) AS TEXT) as intMinX,
          CAST(MAX(CASE WHEN typeof(${col1}) = 'integer' THEN ${col1} END) AS TEXT) as intMaxX,
          COUNT(CASE WHEN typeof(${col1}) = 'real' THEN 1 END) as realCountX,
          MIN(CAST(${col2} AS REAL)) as minY,
          MAX(CAST(${col2} AS REAL)) as maxY,
          CAST(MIN(CASE WHEN typeof(${col2}) = 'integer' THEN ${col2} END) AS TEXT) as intMinY,
          CAST(MAX(CASE WHEN typeof(${col2}) = 'integer' THEN ${col2} END) AS TEXT) as intMaxY,
          COUNT(CASE WHEN typeof(${col2}) = 'real' THEN 1 END) as realCountY
          FROM ${table}
          ${baseWhere}`;

        const avgResult = await adapter.executeReadQuery(avgSql, queryParams);
        const avgRow = avgResult.rows?.[0];

        if (!avgRow || Number(avgRow["n"]) < 2) {
          const sampleCount = avgRow ? Number(avgRow["n"]) : 0;
          return {
            success: true,
            column1: bareCol1,
            column2: bareCol2,
            n: sampleCount,
            sampleSize: sampleCount,
            correlation: null,
            message: "Need at least 2 data points",
          };
        }

        const n = Number(avgRow["n"]);
        const maxAbsX = Number(avgRow["maxAbsX"] ?? 0);
        const maxAbsY = Number(avgRow["maxAbsY"] ?? 0);
        const scaleX = computePowerOf2Scale(maxAbsX);
        const scaleY = computePowerOf2Scale(maxAbsY);

        const rawAvgX = avgRow["avgX"];
        const rawAvgY = avgRow["avgY"];
        const avgX =
          rawAvgX !== null && rawAvgX !== undefined ? Number(rawAvgX) : NaN;
        const avgY =
          rawAvgY !== null && rawAvgY !== undefined ? Number(rawAvgY) : NaN;

        const intMinX =
          typeof avgRow["intMinX"] === "string" &&
          /^-?\d+$/.test(avgRow["intMinX"])
            ? avgRow["intMinX"]
            : null;
        const intMinY =
          typeof avgRow["intMinY"] === "string" &&
          /^-?\d+$/.test(avgRow["intMinY"])
            ? avgRow["intMinY"]
            : null;
        const minX = Number(avgRow["minX"] ?? 0);
        const maxX = Number(avgRow["maxX"] ?? 0);
        const minY = Number(avgRow["minY"] ?? 0);
        const maxY = Number(avgRow["maxY"] ?? 0);
        const intMaxX =
          typeof avgRow["intMaxX"] === "string" &&
          /^-?\d+$/.test(avgRow["intMaxX"])
            ? avgRow["intMaxX"]
            : null;
        const intMaxY =
          typeof avgRow["intMaxY"] === "string" &&
          /^-?\d+$/.test(avgRow["intMaxY"])
            ? avgRow["intMaxY"]
            : null;
        const realCountX = Number(avgRow["realCountX"] ?? 0);
        const realCountY = Number(avgRow["realCountY"] ?? 0);
        const isConstX =
          (realCountX === 0 && intMinX !== null && intMinX === intMaxX) ||
          (intMinX === null && minX === maxX) ||
          (realCountX > 0 &&
            intMinX !== null &&
            intMinX === intMaxX &&
            minX === maxX &&
            Number.isInteger(minX) &&
            BigInt(minX).toString() === intMinX);
        const isConstY =
          (realCountY === 0 && intMinY !== null && intMinY === intMaxY) ||
          (intMinY === null && minY === maxY) ||
          (realCountY > 0 &&
            intMinY !== null &&
            intMinY === intMaxY &&
            minY === maxY &&
            Number.isInteger(minY) &&
            BigInt(minY).toString() === intMinY);
        if (isConstX || isConstY) {
          return {
            success: true,
            column1: bareCol1,
            column2: bareCol2,
            n,
            sampleSize: n,
            correlation: null,
          };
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

        let varResult;
        if (

          (useIntShiftX || useIntShiftY)

        ) {
          const exprX = useIntShiftX
            ? `(CASE WHEN typeof(${col1}) = 'integer' THEN CAST(${col1} - CAST(${intMinX} AS INTEGER) AS REAL) WHEN typeof(${col1}) = 'real' AND ${col1} >= -9223372036854774784.0 AND ${col1} <= 9223372036854774784.0 THEN CAST(CAST(${col1} AS INTEGER) - CAST(${intMinX} AS INTEGER) AS REAL) + (${col1} - CAST(CAST(${col1} AS INTEGER) AS REAL)) ELSE CAST(${col1} AS REAL) - CAST(CAST(${intMinX} AS INTEGER) AS REAL) END)`
            : scaleX !== 1
              ? `(CAST(${col1} AS REAL) / ${String(scaleX)})`
              : `CAST(${col1} AS REAL)`;
          const exprY = useIntShiftY
            ? `(CASE WHEN typeof(${col2}) = 'integer' THEN CAST(${col2} - CAST(${intMinY} AS INTEGER) AS REAL) WHEN typeof(${col2}) = 'real' AND ${col2} >= -9223372036854774784.0 AND ${col2} <= 9223372036854774784.0 THEN CAST(CAST(${col2} AS INTEGER) - CAST(${intMinY} AS INTEGER) AS REAL) + (${col2} - CAST(CAST(${col2} AS INTEGER) AS REAL)) ELSE CAST(${col2} AS REAL) - CAST(CAST(${intMinY} AS INTEGER) AS REAL) END)`
            : scaleY !== 1
              ? `(CAST(${col2} AS REAL) / ${String(scaleY)})`
              : `CAST(${col2} AS REAL)`;
          const shiftedVarSql = `WITH _mcp_shifted AS (
            SELECT ${exprX} AS sx, ${exprY} AS sy
            FROM ${table}
            ${baseWhere}
          ),
          _mcp_means AS (
            SELECT AVG(sx) AS mx, AVG(sy) AS my FROM _mcp_shifted
          )
          SELECT
            SUM((sx - mx) * (sy - my)) as covXY,
            SUM((sx - mx) * (sx - mx)) as varX,
            SUM((sy - my) * (sy - my)) as varY
          FROM _mcp_shifted, _mcp_means`;
          varResult = await adapter.executeReadQuery(
            shiftedVarSql,
            queryParams,
          );
        } else if (

          (useIntShiftX || useIntShiftY)
          || (scaleX === 1 && scaleY === 1 && Number.isFinite(avgX) &&
          Number.isFinite(avgY))
        ) {
          // Second pass: Calculate covariance and variance using the mean (two-pass algorithm)
          // This completely eliminates catastrophic cancellation for large values with small variances
          const varSql = `SELECT 
            SUM((CAST(${col1} AS REAL) - (?)) * (CAST(${col2} AS REAL) - (?))) as covXY,
            SUM((CAST(${col1} AS REAL) - (?)) * (CAST(${col1} AS REAL) - (?))) as varX,
            SUM((CAST(${col2} AS REAL) - (?)) * (CAST(${col2} AS REAL) - (?))) as varY
            FROM ${table}
            ${baseWhere}`;

          varResult = await adapter.executeReadQuery(varSql, [
            avgX,
            avgY,
            avgX,
            avgX,
            avgY,
            avgY,
            ...queryParams,
          ]);
        } else {
          let scaledAvgX = Number.isFinite(avgX) ? avgX / scaleX : NaN;
          let scaledAvgY = Number.isFinite(avgY) ? avgY / scaleY : NaN;
          if (!Number.isFinite(scaledAvgX) || !Number.isFinite(scaledAvgY)) {
            const scaledAvgSql = `SELECT 
              AVG(CAST(${col1} AS REAL) / (?)) as avgX,
              AVG(CAST(${col2} AS REAL) / (?)) as avgY
              FROM ${table}
              ${baseWhere}`;
            const scaledAvgRes = await adapter.executeReadQuery(scaledAvgSql, [
              scaleX,
              scaleY,
              ...queryParams,
            ]);
            const sRow = scaledAvgRes.rows?.[0];
            scaledAvgX = Number(sRow?.["avgX"] ?? 0);
            scaledAvgY = Number(sRow?.["avgY"] ?? 0);
            if (!Number.isFinite(scaledAvgX)) scaledAvgX = 0;
            if (!Number.isFinite(scaledAvgY)) scaledAvgY = 0;
          }

          const scaledVarSql = `SELECT 
            SUM(((CAST(${col1} AS REAL) / (?)) - (?)) * ((CAST(${col2} AS REAL) / (?)) - (?))) as covXY,
            SUM(((CAST(${col1} AS REAL) / (?)) - (?)) * ((CAST(${col1} AS REAL) / (?)) - (?))) as varX,
            SUM(((CAST(${col2} AS REAL) / (?)) - (?)) * ((CAST(${col2} AS REAL) / (?)) - (?))) as varY
            FROM ${table}
            ${baseWhere}`;

          varResult = await adapter.executeReadQuery(scaledVarSql, [
            scaleX,
            scaledAvgX,
            scaleY,
            scaledAvgY,
            scaleX,
            scaledAvgX,
            scaleX,
            scaledAvgX,
            scaleY,
            scaledAvgY,
            scaleY,
            scaledAvgY,
            ...queryParams,
          ]);
        }

        const varRow = varResult.rows?.[0];

        const covXY = Number(varRow?.["covXY"] ?? 0);
        const varX = Math.max(0, Number(varRow?.["varX"] ?? 0));
        const varY = Math.max(0, Number(varRow?.["varY"] ?? 0));

        // Apply Math.sqrt independently to prevent varX * varY from overflowing Number.MAX_VALUE
        const denominator = Math.sqrt(varX) * Math.sqrt(varY);

        let correlation = denominator === 0 ? null : covXY / denominator;

        if (correlation !== null && !Number.isNaN(correlation)) {
          // Clamp to [-1, 1] to correct for floating-point inaccuracies
          correlation = Math.max(-1, Math.min(1, correlation));
        }

        const roundedCorrelation =
          correlation === null || Number.isNaN(correlation)
            ? null
            : Math.round(correlation * 10000) / 10000 + 0;

        let strength: string | undefined;
        let direction: string | undefined;
        if (roundedCorrelation !== null) {
          const abs = Math.abs(roundedCorrelation);
          if (abs >= 0.8) strength = "very strong";
          else if (abs >= 0.6) strength = "strong";
          else if (abs >= 0.4) strength = "moderate";
          else if (abs >= 0.2) strength = "weak";
          else strength = "very weak";

          if (roundedCorrelation > 0) direction = "positive";
          else if (roundedCorrelation < 0) direction = "negative";
          else direction = "none";
        }

        return {
          success: true,
          column1: bareCol1,
          column2: bareCol2,
          n,
          sampleSize: n,
          correlation: roundedCorrelation,
          strength,
          direction,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

