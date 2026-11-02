import {
  validateColumnExists,
  validateTableExists,
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
  resolveStatWhereAliases,
  splitDottedTableColumn,
} from "./helpers.js";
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
import { quoteSingleIdentifier, unquoteIdentifier } from "../../../../utils/index.js";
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
        let unsplitTableCandidate: string | undefined;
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
              unsplitTableCandidate = rec["table"];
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
              unsplitTableCandidate = rec["column"];
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          }
        }
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = DistinctValuesSchema.parse(aliasedParams);

        let tableName = input.table;
        let columnName = input.column;

        if (tableName === undefined || tableName === null) throw new ValidationError("table is required");
        if (columnName === undefined || columnName === null) throw new ValidationError("column is required");

        let tableCheck: { schema: string; table: string };
        try {
          tableCheck = await validateTableExists(adapter, tableName);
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
              DistinctValuesSchema.parse({
                ...(typeof aliasedParams === "object" && aliasedParams !== null
                  ? aliasedParams
                  : {}),
                table: unsplitTableCandidate,
                column: undefined,
              });
            }
          }
          let recovered: { schema: string; table: string } | undefined;
          if (!tableName.includes(".") && columnName.includes(".")) {
            const splitCol = splitDottedTableColumn(columnName);
            if (splitCol !== null) {
              try {
                recovered = await validateTableExists(
                  adapter,
                  `${tableName}.${splitCol.table}`,
                );
                tableName = `${tableName}.${splitCol.table}`;
                columnName = splitCol.column;
              } catch {
                try {
                  recovered = await validateTableExists(
                    adapter,
                    `${splitCol.table}.${tableName}`,
                  );
                  tableName = `${splitCol.table}.${tableName}`;
                  columnName = splitCol.column;
                } catch {
                  // ignore
                }
              }
            }
          }
          if (!recovered && tableName.includes(".")) {
            const dotIdx = tableName.indexOf(".");
            const partA = tableName.slice(0, dotIdx);
            const partB = tableName.slice(dotIdx + 1);
            try {
              recovered = await validateTableExists(
                adapter,
                `${partB}.${partA}`,
              );
              tableName = `${partB}.${partA}`;
            } catch {
              if (!columnName.includes(".")) {
                try {
                  recovered = await validateTableExists(
                    adapter,
                    `${columnName}.${partA}`,
                  );
                  tableName = `${columnName}.${partA}`;
                  columnName = partB;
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
              let partACheck: { schema: string; table: string } | undefined;
              try {
                partACheck = await validateTableExists(adapter, partA);
              } catch {
                // ignore
              }
              if (partACheck) {
                const splitColOrig: unknown = Reflect.get(
                  params,
                  "_speculativeSplitCol",
                );
                if (typeof splitColOrig === "string") {
                  recovered = partACheck;
                  tableName = partA;
                  columnName = splitColOrig;
                } else {
                  DistinctValuesSchema.parse({
                    ...(typeof aliasedParams === "object" &&
                    aliasedParams !== null
                      ? aliasedParams
                      : {}),
                    table: partA,
                    column: partB,
                    limit: columnName,
                  });
                }
              }
            }
          }
          if (!recovered) throw tableErr;
          tableCheck = recovered;
        }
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
        let unsplitTableCandidate: string | undefined;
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
              unsplitTableCandidate = rec["table"];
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
              unsplitTableCandidate = rec["column"];
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          }
        }
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = FrequencySchema.parse(aliasedParams);

        let tableName = input.table;
        let columnName = input.column;

        if (tableName === undefined || tableName === null)
          throw new ValidationError("table is required");
        if (columnName === undefined || columnName === null)
          throw new ValidationError("column is required");

        let tableCheck: { schema: string; table: string };
        try {
          tableCheck = await validateTableExists(adapter, tableName);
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
              FrequencySchema.parse({
                ...(typeof aliasedParams === "object" && aliasedParams !== null
                  ? aliasedParams
                  : {}),
                table: unsplitTableCandidate,
                column: undefined,
              });
            }
          }
          let recovered: { schema: string; table: string } | undefined;
          if (!tableName.includes(".") && columnName.includes(".")) {
            const splitCol = splitDottedTableColumn(columnName);
            if (splitCol !== null) {
              try {
                recovered = await validateTableExists(
                  adapter,
                  `${tableName}.${splitCol.table}`,
                );
                tableName = `${tableName}.${splitCol.table}`;
                columnName = splitCol.column;
              } catch {
                try {
                  recovered = await validateTableExists(
                    adapter,
                    `${splitCol.table}.${tableName}`,
                  );
                  tableName = `${splitCol.table}.${tableName}`;
                  columnName = splitCol.column;
                } catch {
                  // ignore
                }
              }
            }
          }
          if (!recovered && tableName.includes(".")) {
            const dotIdx = tableName.indexOf(".");
            const partA = tableName.slice(0, dotIdx);
            const partB = tableName.slice(dotIdx + 1);
            try {
              recovered = await validateTableExists(
                adapter,
                `${partB}.${partA}`,
              );
              tableName = `${partB}.${partA}`;
            } catch {
              if (!columnName.includes(".")) {
                try {
                  recovered = await validateTableExists(
                    adapter,
                    `${columnName}.${partA}`,
                  );
                  tableName = `${columnName}.${partA}`;
                  columnName = partB;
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
              let partACheck: { schema: string; table: string } | undefined;
              try {
                partACheck = await validateTableExists(adapter, partA);
              } catch {
                // ignore
              }
              if (partACheck) {
                const splitColOrig: unknown = Reflect.get(
                  params,
                  "_speculativeSplitCol",
                );
                if (typeof splitColOrig === "string") {
                  recovered = partACheck;
                  tableName = partA;
                  columnName = splitColOrig;
                } else {
                  FrequencySchema.parse({
                    ...(typeof aliasedParams === "object" &&
                    aliasedParams !== null
                      ? aliasedParams
                      : {}),
                    table: partA,
                    column: partB,
                    limit: columnName,
                  });
                }
              }
            }
          }
          if (!recovered) throw tableErr;
          tableCheck = recovered;
        }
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

