import {
  validateColumnsExist,
  validateTableExists,
  isNumericType,
  formatStatTable,
  buildStatWhereClause,
  extractBareColumnName,
  resolveStatWhereAliases,
  splitDottedTableColumn,
} from "./helpers.js";
/**
 * Summary Statistics Tool
 *
 * Get summary statistics (count, avg, min, max) for multiple columns at once.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { resolveAliasesMoved } from "../../types.js";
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
import {
  StatsSummaryOutputSchema,
  SummaryStatsSchema,
} from "../../schemas/stats.js";

/**
 * Summary statistics for all numeric columns
 */
export function createSummaryStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_summary",
    description: "Get summary statistics for multiple columns at once.",
    group: "stats",
    inputSchema: SummaryStatsSchema,
    outputSchema: StatsSummaryOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Summary Stats"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        let aliasedParams = resolveAliasesMoved(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          column: "columns",
          columnName: "columns",
          col: "columns",
          cols: "columns",
          columnNames: "columns",
          fields: "columns",
          field: "columns",
          selectColumns: "columns",
          selectColumn: "columns",
          returnColumns: "columns",
          select: "columns",
        });
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          const rawTable = rec["table"];
          if (
            (typeof rawTable !== "string" || rawTable.trim() === "") &&
            rec["columns"] !== undefined &&
            rec["columns"] !== null
          ) {
            const parsedCols = SummaryStatsSchema.shape.columns.safeParse(rec["columns"]);
            for (const item of parsedCols.data ?? []) {
              const split =
                splitDottedTableColumn(item) ??
                splitDottedTableColumn(unquoteIdentifier(item));
              if (split !== null) {
                rec["table"] = split.table;
                break;
              }
            }
          }
        }
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = SummaryStatsSchema.parse(aliasedParams);

        let tableName = input.table ?? input.tableName;
        if (tableName === undefined || tableName === null)
          throw new ValidationError("table is required");

        let effectiveColumns = input.columns;
        let tableCheck: { schema: string; table: string };
        try {
          tableCheck = await validateTableExists(adapter, tableName);
        } catch (tableErr: unknown) {
          let recovered: { schema: string; table: string } | undefined;
          if (
            effectiveColumns === undefined &&
            (tableName.includes(",") ||
              (tableName.trim().startsWith("[") && tableName.trim().endsWith("]")))
          ) {
            const parsedCols = SummaryStatsSchema.shape.columns.safeParse(tableName);
            for (const item of parsedCols.data ?? []) {
              const splitItem =
                splitDottedTableColumn(item) ??
                splitDottedTableColumn(unquoteIdentifier(item));
              if (splitItem !== null) {
                try {
                  recovered = await validateTableExists(adapter, splitItem.table);
                  tableName = splitItem.table;
                  effectiveColumns = parsedCols.data;
                } catch {
                  // ignore
                }
                break;
              }
            }
          }
          if (!recovered && tableName.includes(".")) {
            const dotIdx = tableName.indexOf(".");
            const swapped = `${tableName.slice(dotIdx + 1)}.${tableName.slice(0, dotIdx)}`;
            try {
              recovered = await validateTableExists(adapter, swapped);
              tableName = swapped;
            } catch {
              // ignore
            }
            const split = !recovered
              ? (splitDottedTableColumn(tableName) ??
                splitDottedTableColumn(unquoteIdentifier(tableName)))
              : null;
            if (split !== null) {
              if (effectiveColumns === undefined) {
                try {
                  recovered = await validateTableExists(adapter, split.table);
                  tableName = split.table;
                  effectiveColumns = [split.column];
                } catch {
                  // ignore
                }
              } else {
                try {
                  const splitTableCheck = await validateTableExists(adapter, split.table);
                  await validateColumnsExist(adapter, split.table, [
                    split.column,
                    ...effectiveColumns.filter((c) => c !== "*"),
                  ]);
                  recovered = splitTableCheck;
                  tableName = split.table;
                  effectiveColumns = [split.column, ...effectiveColumns];
                } catch {
                  const firstCol = effectiveColumns[0];
                  const restCols = effectiveColumns.slice(1);
                  if (firstCol !== undefined && !firstCol.includes(".") && !split.table.includes(".")) {
                    try {
                      const schemaTable = `${firstCol}.${split.table}`;
                      const schemaTableCheck = await validateTableExists(adapter, schemaTable);
                      await validateColumnsExist(adapter, schemaTable, [
                        split.column,
                        ...restCols.filter((c) => c !== "*"),
                      ]);
                      recovered = schemaTableCheck;
                      tableName = schemaTable;
                      effectiveColumns = [split.column, ...restCols];
                    } catch {
                      // ignore
                    }
                  }
                }
              }
            }
          } else if (!recovered && effectiveColumns !== undefined && effectiveColumns.length >= 1) {
            const firstCol = effectiveColumns[0];
            const restCols = effectiveColumns.length > 1 ? effectiveColumns.slice(1) : undefined;
            if (firstCol !== undefined && !firstCol.includes(".")) {
              for (const candidate of [`${tableName}.${firstCol}`, `${firstCol}.${tableName}`]) {
                try {
                  recovered = await validateTableExists(adapter, candidate);
                  tableName = candidate;
                  effectiveColumns = restCols;
                  break;
                } catch {
                  // ignore
                }
              }
            } else if (firstCol !== undefined) {
              const splitCol =
                splitDottedTableColumn(firstCol) ??
                splitDottedTableColumn(unquoteIdentifier(firstCol));
              if (splitCol !== null && !splitCol.table.includes(".")) {
                for (const candidate of [`${tableName}.${splitCol.table}`, `${splitCol.table}.${tableName}`]) {
                  try {
                    recovered = await validateTableExists(adapter, candidate);
                    tableName = candidate;
                    break;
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
        let table = formatStatTable(tableName, tableCheck);

        const fetchTableColumns = async (
          tc: { schema: string; table: string },
          tName: string,
        ): Promise<{ name: string; type: string; hidden: number }[]> => {
          const pragmaQuery = tc.schema
            ? "SELECT name, type, hidden FROM pragma_table_xinfo(?, ?)"
            : "SELECT name, type, hidden FROM pragma_table_xinfo(?)";
          const pragmaParams: unknown[] = tc.schema ? [tc.table, tc.schema] : [tc.table];
          let cols: { name: string; type: string; hidden: number }[];
          try {
            const pragmaRes = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
            cols = (pragmaRes.rows ?? [])
              .map((r) => ({
                name: typeof r["name"] === "string" ? r["name"] : "",
                type: typeof r["type"] === "string" ? r["type"] : "",
                hidden: Number(r["hidden"] ?? 0),
              }))
              .filter((c) => c.name !== "");
          } catch {
            cols = [];
          }
          if (cols.length === 0) {
            try {
              const tableInfo = await adapter.describeTable(tName);
              cols = (tableInfo.columns ?? []).map((c) => ({
                name: c.name,
                type: c.type ?? "",
                hidden: 0,
              }));
            } catch {
              cols = [];
            }
          }
          return cols;
        };

        let tableColumns = await fetchTableColumns(tableCheck, tableName);
        const buildColMap = (
          cols: { name: string; type: string; hidden: number }[],
        ): Map<string, { canonicalName: string; type: string; hidden: number }> =>
          new Map(
            cols.map((c) => [
              c.name.toLowerCase(),
              { canonicalName: c.name, type: c.type.toLowerCase(), hidden: c.hidden },
            ]),
          );
        let columnTypeMap = buildColMap(tableColumns);

        if (!tableName.includes(".") && effectiveColumns !== undefined && effectiveColumns.length >= 1) {
          const firstCol = effectiveColumns[0];
          if (
            firstCol !== undefined &&
            !firstCol.includes(".") &&
            !columnTypeMap.has(firstCol.toLowerCase()) &&
            !["rowid", "oid", "_rowid_", "*"].includes(firstCol.toLowerCase())
          ) {
            if (tableCheck.schema.toLowerCase() === firstCol.toLowerCase()) {
              tableName = `${tableCheck.schema}.${tableCheck.table}`;
              effectiveColumns = effectiveColumns.length > 1 ? effectiveColumns.slice(1) : undefined;
            } else {
              try {
                const altCheck = await validateTableExists(adapter, `${firstCol}.${tableName}`);
                tableName = `${firstCol}.${tableName}`;
                tableCheck = altCheck;
                table = formatStatTable(tableName, tableCheck);
                effectiveColumns = effectiveColumns.length > 1 ? effectiveColumns.slice(1) : undefined;
                tableColumns = await fetchTableColumns(tableCheck, tableName);
                columnTypeMap = buildColMap(tableColumns);
              } catch {
                // ignore
              }
            }
          }
        }

        const isFtsTable = tableColumns.some(
          (c) => c.hidden === 1 && c.name.toLowerCase() === tableCheck.table.toLowerCase(),
        );
        const isWildcardColumn = (col: string): boolean =>
          !columnTypeMap.has("*") &&
          (col === "*" ||
            (!/["'`\]]\s*$/.test(col) &&
              extractBareColumnName(col, tableCheck.table, tableCheck.schema) === "*"));

        let resolvedCols: {
          outputName: string;
          sqlCol: string;
          type: string;
          hidden: number;
          isExplicit: boolean;
        }[];
        if (effectiveColumns !== undefined) {
          const explicitColsToValidate = effectiveColumns.filter((c) => !isWildcardColumn(c));
          const validatedCols =
            explicitColsToValidate.length > 0
              ? await validateColumnsExist(adapter, tableName, explicitColsToValidate)
              : [];
          const seenWildcardCols = new Set<string>(validatedCols.map((c) => c.toLowerCase()));
          let validatedIdx = 0;
          resolvedCols = [];
          for (const rawInputCol of effectiveColumns) {
            if (isWildcardColumn(rawInputCol)) {
              for (const c of tableColumns) {
                if (c.hidden !== 1 && isNumericType(c.type)) {
                  const lower = c.name.toLowerCase();
                  if (!seenWildcardCols.has(lower)) {
                    seenWildcardCols.add(lower);
                    resolvedCols.push({
                      outputName: c.name,
                      sqlCol: c.name,
                      type: c.type.toLowerCase(),
                      hidden: c.hidden,
                      isExplicit: false,
                    });
                  }
                }
              }
              continue;
            }
            const rawColName = validatedCols[validatedIdx++] ?? rawInputCol;
            const isRowid = ["rowid", "oid", "_rowid_"].includes(rawColName.toLowerCase());
            const matched = columnTypeMap.get(rawColName.toLowerCase());
            const canonicalName = matched?.canonicalName ?? rawColName;
            resolvedCols.push({
              outputName: canonicalName,
              sqlCol: canonicalName,
              type: matched?.type ?? (isRowid ? "integer" : ""),
              hidden: matched?.hidden ?? 0,
              isExplicit: true,
            });
          }
        } else {
          resolvedCols = tableColumns
            .filter((c) => c.hidden !== 1 && isNumericType(c.type))
            .map((c) => ({
              outputName: c.name,
              sqlCol: c.name,
              type: c.type.toLowerCase(),
              hidden: c.hidden,
              isExplicit: false,
            }));
        }

        const { whereSql, whereParams: queryParams } = await buildStatWhereClause(
          adapter,
          tableName,
          tableCheck.table,
          input,
        );

        if (resolvedCols.length === 0) {
          return { success: true, table: tableName, summaries: [] };
        }
        if (resolvedCols.length > 100) {
          resolvedCols = resolvedCols.slice(0, 100);
        }

        const summaries: {
          column: string;
          count?: number;
          avg?: number | null;
          min?: number | string | null;
          max?: number | string | null;
          error?: string;
        }[] = [];

        const validColumns = resolvedCols
          .map((col, index) => ({ ...col, index }))
          .filter((col) => isNumericType(col.type) && !(isFtsTable && col.hidden === 1));

        const numericResults = new Map<
          number,
          { count: number; avg: number | null; min: number | string | null; max: number | string | null }
        >();

        if (validColumns.length > 0) {
          const unsafeIntBound = "9007199254740991";
          const maxSafeBig = BigInt(Number.MAX_SAFE_INTEGER);
          const exactIntExpr = (expr: string): string =>
            `CASE WHEN typeof(${expr}) = 'integer' AND (${expr} > ${unsafeIntBound} OR ${expr} < -${unsafeIntBound}) THEN CAST(${expr} AS TEXT) ELSE ${expr} END`;

          const selectParts = validColumns.map((col, i) => {
            const qc = quoteSingleIdentifier(col.sqlCol);
            const numCheck = `typeof(${qc}) IN ('integer', 'real') AND ${qc} > -9e999 AND ${qc} < 9e999`;
            const finiteExpr = `CASE WHEN ${numCheck} THEN ${qc} END`;
            const scaledExpr = `CASE WHEN ${numCheck} THEN ${qc} / 4294967296.0 END`;
            return `COUNT(CASE WHEN ${numCheck} THEN 1 END) as cnt_${i}, COUNT(CASE WHEN typeof(${qc}) IN ('text', 'blob') THEN 1 END) as nonnum_${i}, CASE WHEN ABS(AVG(${finiteExpr})) < 9e999 THEN AVG(${finiteExpr}) ELSE AVG(${scaledExpr}) * 4294967296.0 END as avg_${i}, ${exactIntExpr(`MIN(${finiteExpr})`)} as min_${i}, ${exactIntExpr(`MAX(${finiteExpr})`)} as max_${i}`;
          });

          const sql = `SELECT ${selectParts.join(", ")} FROM ${table}${whereSql !== "" ? ` WHERE ${whereSql}` : ""}`;
          const result = await adapter.executeReadQuery(sql, queryParams);
          const row = result.rows?.[0] ?? {};

          const zeroDynamicIndices: number[] = [];
          if (whereSql !== "") {
            for (const [i, col] of validColumns.entries()) {
              if (
                (col.type === "" || col.type === "any") &&
                Number(row[`cnt_${i}`] ?? 0) === 0 &&
                Number(row[`nonnum_${i}`] ?? 0) === 0
              ) {
                zeroDynamicIndices.push(i);
              }
            }
          }

          let unfilteredRow: Record<string, unknown> = {};
          if (zeroDynamicIndices.length > 0) {
            const unfilteredParts = zeroDynamicIndices.map((i) => {
              const qc = quoteSingleIdentifier(validColumns[i]?.sqlCol ?? "");
              const numCheck = `typeof(${qc}) IN ('integer', 'real') AND ${qc} > -9e999 AND ${qc} < 9e999`;
              return `COUNT(CASE WHEN ${numCheck} THEN 1 END) as ucnt_${i}, COUNT(CASE WHEN typeof(${qc}) IN ('text', 'blob') THEN 1 END) as unonnum_${i}`;
            });
            try {
              const uRes = await adapter.executeReadQuery(`SELECT ${unfilteredParts.join(", ")} FROM ${table}`);
              unfilteredRow = uRes.rows?.[0] ?? {};
            } catch {
              unfilteredRow = {};
            }
          }

          const toNumberOrNull = (val: unknown): number | null => {
            if (val === null || val === undefined) return null;
            const num = typeof val === "number" ? val : Number(val);
            return Number.isFinite(num) ? (num === 0 ? 0 : num) : null;
          };

          const toExactNumericOrNull = (val: unknown): number | string | null => {
            if (val === null || val === undefined) return null;
            const big =
              typeof val === "bigint"
                ? val
                : typeof val === "string" && /^-?\d+$/.test(val.trim())
                  ? BigInt(val.trim())
                  : null;
            if (big !== null) {
              return big > maxSafeBig || big < -maxSafeBig ? big.toString() : Number(big) === 0 ? 0 : Number(big);
            }
            return toNumberOrNull(val);
          };

          for (const [i, col] of validColumns.entries()) {
            const count = Number(row[`cnt_${i}`] ?? 0);
            const nonnumCount = Number(row[`nonnum_${i}`] ?? 0);
            const isDynamicType = col.type === "" || col.type === "any";
            if (isDynamicType && count === 0) {
              if (nonnumCount > 0) continue;
              if (whereSql !== "") {
                const uCnt = Number(unfilteredRow[`ucnt_${i}`] ?? 0);
                const uNonnum = Number(unfilteredRow[`unonnum_${i}`] ?? 0);
                if (uCnt === 0 && (uNonnum > 0 || (isFtsTable && col.type === ""))) {
                  continue;
                }
              } else if (isFtsTable && col.type === "") {
                continue;
              }
            }
            numericResults.set(col.index, {
              count,
              avg: toNumberOrNull(row[`avg_${i}`]),
              min: toExactNumericOrNull(row[`min_${i}`]),
              max: toExactNumericOrNull(row[`max_${i}`]),
            });
          }
        }

        for (const [index, col] of resolvedCols.entries()) {
          const numRes = numericResults.get(index);
          if (numRes !== undefined) {
            summaries.push({ column: col.outputName, ...numRes });
          } else if (col.isExplicit) {
            summaries.push({ column: col.outputName, error: "Not numeric" });
          }
        }

        return { success: true, table: tableName, summaries };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
