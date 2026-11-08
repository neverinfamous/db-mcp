import {
  validateColumnExists,
  validateTableExists,
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
  resolveStatWhereAliases,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
} from "./helpers.js";

export async function preprocessSingleColumnStatParams(
  adapter: SqliteAdapter,
  aliasedParams: unknown,
): Promise<{
  aliasedParams: unknown;
  unsplitTableCandidate: string | undefined;
}> {
  let unsplitTableCandidate: string | undefined;
  if (
    typeof aliasedParams === "object" &&
    aliasedParams !== null &&
    !Array.isArray(aliasedParams)
  ) {
    const rec = aliasedParams as Record<string, unknown>;
    const rawSchemaHint =
      rec["schema"] ?? rec["database"] ?? rec["db"] ?? rec["alias"];
    const cleanSchemaHint =
      typeof rawSchemaHint === "string" && rawSchemaHint.trim() !== ""
        ? unquoteIdentifier(rawSchemaHint.trim())
        : "";
    for (const [targetKey, otherKey] of [
      ["table", "column"],
      ["column", "table"],
    ] as const) {
      const rawVal = rec[targetKey];
      if (typeof rawVal === "string" && rec[otherKey] === undefined) {
        const split =
          (cleanSchemaHint !== ""
            ? await resolveDottedTableAndColumn(
                adapter,
                `${cleanSchemaHint}.${unquoteIdentifier(rawVal)}`,
              )
            : null) ??
          (await resolveDottedTableAndColumn(adapter, rawVal)) ??
          splitDottedTableColumn(rawVal) ??
          splitDottedTableColumn(unquoteIdentifier(rawVal));
        if (split !== null) {
          unsplitTableCandidate = rawVal;
          rec["table"] = split.table;
          rec["column"] = split.column;
        }
        break;
      }
    }
  }
  return {
    aliasedParams: resolveStatWhereAliases(aliasedParams),
    unsplitTableCandidate,
  };
}

export async function resolveSingleColumnStatTarget(
  adapter: SqliteAdapter,
  params: unknown,
  aliasedParams: unknown,
  initialTable: string,
  initialColumn: string,
  unsplitTableCandidate: string | undefined,
  limitKey: "n" | "limit",
  reparseWithOverrides: (overrides: Record<string, unknown>) => void,
): Promise<{
  tableName: string;
  columnName: string;
  tableCheck: { schema: string; table: string };
  recoveredOrderDirection?: "asc" | "desc";
}> {
  let tableName = initialTable;
  let columnName = initialColumn;
  let recoveredOrderDirection: "asc" | "desc" | undefined;
  let tableCheck: { schema: string; table: string };
  try {
    tableCheck = await validateTableExists(adapter, tableName);
  } catch (tableErr: unknown) {
    if (unsplitTableCandidate !== undefined) {
      let unsplitExists = false;
      try {
        await validateTableExists(adapter, unsplitTableCandidate);
        unsplitExists = true;
      } catch { /* ignore */ }
      if (unsplitExists) {
        reparseWithOverrides({
          ...(typeof aliasedParams === "object" && aliasedParams !== null
            ? aliasedParams
            : {}),
          table: unsplitTableCandidate,
          column: undefined,
        });
      }
    }
    let recovered: { schema: string; table: string } | undefined;
    const specDot: unknown =
      typeof params === "object" && params !== null
        ? Reflect.get(params, "_speculativeDotSplit")
        : undefined;
    if (typeof specDot === "object" && specDot !== null) {
      const origTbl: unknown = Reflect.get(specDot, "table");
      const origCol: unknown = Reflect.get(specDot, "column");
      const origDir: unknown = Reflect.get(specDot, "orderDirection");
      if (typeof origTbl === "string" && typeof origCol === "string") {
        try {
          recovered = await validateTableExists(adapter, origTbl);
          tableName = origTbl;
          columnName = origCol;
          recoveredOrderDirection = origDir === "asc" ? "asc" : "desc";
        } catch { /* ignore */ }
      }
    }
    const fmtRef = (s: string): string => {
      const u = unquoteIdentifier(s.trim());
      return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(u)
        ? u
        : quoteSingleIdentifier(u);
    };
    if (!recovered && !tableName.includes(".") && columnName.includes(".")) {
      const splitCol =
        (await resolveDottedTableAndColumn(
          adapter,
          `${unquoteIdentifier(tableName)}.${unquoteIdentifier(columnName)}`,
        )) ??
        (await resolveDottedTableAndColumn(adapter, columnName)) ??
        splitDottedTableColumn(columnName) ??
        splitDottedTableColumn(unquoteIdentifier(columnName));
      if (splitCol !== null) {
        const cleanTbl = unquoteIdentifier(tableName);
        const cleanSplitTbl = unquoteIdentifier(splitCol.table);
        const splitHasSchema =
          cleanSplitTbl
            .toLowerCase()
            .startsWith(`${cleanTbl.toLowerCase()}.`) &&
          cleanSplitTbl.length > cleanTbl.length + 1;
        const baseSplitTbl = splitHasSchema
          ? cleanSplitTbl.slice(cleanTbl.length + 1)
          : cleanSplitTbl;
        for (const cand of [
          `${fmtRef(cleanTbl)}.${fmtRef(baseSplitTbl)}`,
          `${fmtRef(baseSplitTbl)}.${fmtRef(cleanTbl)}`,
        ]) {
          try {
            recovered = await validateTableExists(adapter, cand);
            tableName = cand;
            columnName = splitCol.column;
            break;
          } catch { /* ignore */ }
        }
      }
    }
    if (!recovered && tableName.includes(".")) {
      const splitTbl =
        splitDottedTableColumn(tableName) ??
        splitDottedTableColumn(unquoteIdentifier(tableName));
      const dotIdx = tableName.indexOf(".");
      const partA = splitTbl?.table ?? tableName.slice(0, dotIdx);
      const partB = splitTbl?.column ?? tableName.slice(dotIdx + 1);
      const swappedTbl = `${fmtRef(partB)}.${fmtRef(partA)}`;
      try {
        recovered = await validateTableExists(adapter, swappedTbl);
        tableName = swappedTbl;
      } catch {
        if (!columnName.includes(".")) {
          const colPrefixedTbl = `${fmtRef(columnName)}.${fmtRef(partA)}`;
          try {
            recovered = await validateTableExists(adapter, colPrefixedTbl);
            tableName = colPrefixedTbl;
            columnName = partB;
          } catch { /* ignore */ }
        }
        if (!recovered) {
          const parsedTbl = parseTableReference(tableName);
          const combinedCandidates = [
            ...(!columnName.includes(".")
              ? [`${unquoteIdentifier(columnName)}.${unquoteIdentifier(tableName)}`]
              : []),
            `${tableName}.${columnName}`,
            ...(parsedTbl.schema !== undefined && parsedTbl.schema !== ""
              ? [`${parsedTbl.schema}.${parsedTbl.table}.${unquoteIdentifier(columnName)}`]
              : []),
          ];
          for (const cand of combinedCandidates) {
            const resolvedCombined = await resolveDottedTableAndColumn(adapter, cand);
            if (resolvedCombined !== null) {
              try {
                const candCheck = await validateTableExists(adapter, resolvedCombined.table);
                await validateColumnExists(adapter, resolvedCombined.table, resolvedCombined.column);
                recovered = candCheck;
                tableName = resolvedCombined.table;
                columnName = resolvedCombined.column;
                break;
              } catch { /* ignore */ }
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
        let partACheck: { schema: string; table: string } | undefined;
        try {
          partACheck = await validateTableExists(adapter, partA);
        } catch { /* ignore */ }
        if (partACheck) {
          const splitColOrig: unknown = Reflect.get(params, "_speculativeSplitCol");
          if (typeof splitColOrig === "string") {
            recovered = partACheck;
            tableName = partA;
            columnName = splitColOrig;
          } else {
            reparseWithOverrides({
              ...(typeof aliasedParams === "object" && aliasedParams !== null
                ? aliasedParams
                : {}),
              table: partA,
              column: partB,
              [limitKey]: columnName,
            });
          }
        }
      }
    }
    if (!recovered) throw tableErr;
    tableCheck = recovered;
  }
  const result: {
    tableName: string;
    columnName: string;
    tableCheck: { schema: string; table: string };
    recoveredOrderDirection?: "asc" | "desc";
  } = { tableName, columnName, tableCheck };
  if (recoveredOrderDirection !== undefined) {
    result.recoveredOrderDirection = recoveredOrderDirection;
  }
  return result;
}
/**
 * Advanced Statistics Tools
 *
 * Analytical tools: correlation, top-N, distinct values, summary stats, frequency.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { resolveAliasesMoved } from "../../types.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  StatsDistinctOutputSchema,
  StatsFrequencyOutputSchema,
} from "../../schemas/stats.js";
import {
  DistinctValuesSchema,
  FrequencySchema,
} from "../../schemas/stats.js";

export { createCorrelationTool } from "./correlation.js";
export { createTopNTool } from "./top-n.js";
export { createSummaryStatsTool } from "./summary.js";

/**
 * Distinct values
 */
export function createDistinctValuesTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_stats_distinct",
    description: "Get distinct values from a column.",
    group: "stats",
    inputSchema: DistinctValuesSchema,
    outputSchema: StatsDistinctOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Distinct Values"),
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
          n: "limit",
          top: "limit",
          count: "limit",
          max: "limit",
          maxResults: "limit",
          maxRows: "limit",
        });
        const pre = await preprocessSingleColumnStatParams(
          adapter,
          aliasedParams,
        );
        aliasedParams = pre.aliasedParams;
        const input = DistinctValuesSchema.parse(aliasedParams);

        if (input.table === undefined || input.table === null)
          throw new ValidationError("table is required");
        if (input.column === undefined || input.column === null)
          throw new ValidationError("column is required");

        const target = await resolveSingleColumnStatTarget(
          adapter,
          params,
          aliasedParams,
          input.table,
          input.column,
          pre.unsplitTableCandidate,
          "limit",
          (overrides) => {
            DistinctValuesSchema.parse(overrides);
          },
        );
        const tableName = target.tableName;
        const columnName = target.columnName;
        const tableCheck = target.tableCheck;
        const rawColName = await validateColumnExists(
          adapter,
          tableName,
          columnName,
        );

        const table = formatStatTable(tableName, tableCheck);
        const column = quoteSingleIdentifier(rawColName);

        const { whereSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            tableName,
            tableCheck.table,
            input,
          );
        const whereSqlStr = whereSql !== "" ? ` WHERE ${whereSql}` : "";
        const selectExpr =
          "CASE WHEN typeof(_mcp_val) = 'integer' AND (_mcp_val > 9007199254740991 OR _mcp_val < -9007199254740991) THEN CAST(_mcp_val AS TEXT) ELSE _mcp_val END";
        const sql = `SELECT ${selectExpr} as value FROM (SELECT DISTINCT ${column} as _mcp_val FROM ${table}${whereSqlStr} ORDER BY ${column} ASC LIMIT ${input.limit})`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const distinctSql = `SELECT COUNT(*) as cnt FROM (SELECT DISTINCT ${column} FROM ${table}${whereSqlStr})`;
        const distinctResult = await adapter.executeReadQuery(distinctSql, queryParams);
        const distinctCount = Number(distinctResult.rows?.[0]?.["cnt"] ?? 0);

        const rawValues = result.rows?.map((r) => formatCellValue(r["value"])) ?? [];

        return {
          success: true,
          column: rawColName,
          distinctCount: distinctCount,
          values: rawValues,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Value frequency distribution
 */
export function createFrequencyTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_frequency",
    description: "Get frequency distribution of values in a column.",
    group: "stats",
    inputSchema: FrequencySchema,
    outputSchema: StatsFrequencyOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Frequency"),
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
          n: "limit",
          top: "limit",
          count: "limit",
          max: "limit",
          maxResults: "limit",
          maxRows: "limit",
        });
        const pre = await preprocessSingleColumnStatParams(
          adapter,
          aliasedParams,
        );
        aliasedParams = pre.aliasedParams;
        const input = FrequencySchema.parse(aliasedParams);

        let tableName = input.table;
        let columnName = input.column;

        if (tableName === undefined || tableName === null)
          throw new ValidationError("table is required");
        if (columnName === undefined || columnName === null)
          throw new ValidationError("column is required");

        const target = await resolveSingleColumnStatTarget(
          adapter,
          params,
          aliasedParams,
          tableName,
          columnName,
          pre.unsplitTableCandidate,
          "limit",
          (overrides) => {
            FrequencySchema.parse(overrides);
          },
        );
        tableName = target.tableName;
        columnName = target.columnName;
        const tableCheck = target.tableCheck;
        const rawColName = await validateColumnExists(
          adapter,
          tableName,
          columnName,
        );

        const table = formatStatTable(tableName, tableCheck);
        const column = quoteSingleIdentifier(rawColName);
        const valueExpr = `CASE WHEN typeof(${column}) = 'integer' AND (${column} > 9007199254740991 OR ${column} < -9007199254740991) THEN CAST(${column} AS TEXT) ELSE ${column} END`;

        let sql = `SELECT ${valueExpr} as _mcp_val, COUNT(*) as _mcp_freq
                  FROM ${table}`;
        const { whereSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            tableName,
            tableCheck.table,
            input,
          );
        let whereSqlStr = "";
        if (whereSql !== "") {
          whereSqlStr = ` WHERE ${whereSql}`;
          sql += whereSqlStr;
        }
        sql += ` GROUP BY ${column} ORDER BY _mcp_freq DESC LIMIT ${input.limit}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const distinctSql = `SELECT COUNT(*) as cnt FROM (SELECT DISTINCT ${column} FROM ${table}${whereSqlStr})`;
        const distinctResult = await adapter.executeReadQuery(distinctSql, queryParams);
        const distinctValues = Number(distinctResult.rows?.[0]?.["cnt"] ?? 0);

        return {
          success: true,
          column: rawColName,
          distinctValues: distinctValues,
          distribution: result.rows?.map((r) => ({
            value: formatCellValue(r["_mcp_val"]),
            frequency: Number(r["_mcp_freq"]),
          })),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

