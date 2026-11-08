import {
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
  splitDottedTableColumn,
} from "../helpers.js";
import { pickSafeWindowAlias, getWindowColumnList } from "./helpers.js";
import { resolveOrderOnlyWindowClauses } from "./resolution.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { resolveAliases } from "../../../types.js";
import type { ToolDefinition } from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import { WindowNtileSchema } from "../../../schemas/stats/advanced.js";
import { WindowNtileOutputSchema } from "../../../schemas/native.js";

export function createWindowNtileTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_windowNtile",
    description: "Calculate ntile buckets over a partition.",
    group: "stats",
    inputSchema: WindowNtileSchema,
    outputSchema: WindowNtileOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Ntile"),
    handler: async (params: unknown) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          numBuckets: "buckets",
          tiles: "buckets",
          bucketCount: "buckets",
          ntiles: "buckets",
          quantiles: "buckets",
          groups: "buckets",
          order: "orderBy",
          sort: "orderBy",
          sortBy: "orderBy",
          orderColumn: "orderBy",
          sortColumn: "orderBy",
          column: "orderBy",
          col: "orderBy",
          columnName: "orderBy",
          field: "orderBy",
          valueColumn: "orderBy",
          targetColumn: "orderBy",
        });
        let unsplitTableCandidate: string | undefined;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          const splitWithOuterUnwrap = (
            val: string,
          ): { table: string; column: string } | null => {
            const direct =
              splitDottedTableColumn(val) ??
              splitDottedTableColumn(unquoteIdentifier(val));
            if (
              direct !== null &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(direct.table.trim()) &&
              /^["'`[].*["'`\]]$/.test(direct.column.trim())
            ) {
              const inner = splitDottedTableColumn(
                unquoteIdentifier(direct.column),
              );
              if (inner !== null) {
                return {
                  table: `${direct.table}.${inner.table}`,
                  column: inner.column,
                };
              }
            }
            return direct;
          };
          if (typeof rec["table"] === "string" && rec["orderBy"] === undefined) {
            const split = splitWithOuterUnwrap(rec["table"]);
            if (split !== null) {
              const rawSchema =
                rec["schema"] ?? rec["database"] ?? rec["db"] ?? rec["alias"];
              unsplitTableCandidate =
                typeof rawSchema === "string" && rawSchema.trim() !== ""
                  ? `${unquoteIdentifier(rawSchema.trim())}.${quoteSingleIdentifier(unquoteIdentifier(rec["table"]))}`
                  : rec["table"];
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          } else if (
            typeof rec["orderBy"] === "string" &&
            rec["table"] === undefined
          ) {
            const split = splitWithOuterUnwrap(rec["orderBy"]);
            if (split !== null) {
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          }
        }
        const input = WindowNtileSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        const { tableCheck, orderByExpr, partitionExpr } =
          await resolveOrderOnlyWindowClauses(
            adapter,
            input,
            unsplitTableCandidate,
          );

        const table = formatStatTable(input.table, tableCheck);
        const partitionSql = partitionExpr
          ? `PARTITION BY ${partitionExpr}`
          : "";
        const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${orderByExpr})`;

        const { columnList, hint, projectedColumns } =
          await getWindowColumnList(
            adapter,
            input.table,
            input.selectColumns,
            tableCheck.table,
            undefined,
            tableCheck.schema,
          );

        const internalAlias = pickSafeWindowAlias(
          "_mcp_ntile_",
          projectedColumns,
        );
        const qInternalAlias = quoteSingleIdentifier(internalAlias);
        let sql = `SELECT ${columnList}, NTILE(${input.buckets}) ${overClause} as ${qInternalAlias} FROM ${table}`;
        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          input.table,
          tableCheck.table,
          input,
        );
        if (whereSql !== "") {
          sql += ` WHERE ${whereSql}`;
          queryParams.push(...whereParams);
        }
        const outerOrderBy = partitionExpr
          ? `ORDER BY ${partitionExpr}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;
        sql += ` ${outerOrderBy}`;
        if (input.limit) sql += ` LIMIT ${input.limit}`;
        if (input.offset !== undefined && input.offset > 0)
          sql += ` OFFSET ${input.offset}`;

        const uniqueProjectedCols = [
          ...new Set(
            (projectedColumns ?? []).filter(
              (col) => col.toLowerCase() !== "ntile",
            ),
          ),
        ];
        const finalSql =
          (projectedColumns ?? []).length > 0
            ? `SELECT ${uniqueProjectedCols
                .map((col) => {
                  const qc = quoteSingleIdentifier(col);
                  return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
                })
                .concat([`${qInternalAlias} AS "ntile"`])
                .join(", ")} FROM (${sql})`
            : sql.replace(`as ${qInternalAlias}`, "as ntile");

        const result = await adapter.executeReadQuery(finalSql, queryParams);
        return {
          success: true,
          buckets: input.buckets,
          rowCount: result.rows?.length ?? 0,
          rows:
            result.rows?.map((row) => {
              const formatted: Record<string, unknown> = {};
              for (const k in row) {
                formatted[k] = formatCellValue(row[k]);
              }
              return formatted;
            }) ?? [],
          ...(hint ? { hint } : {}),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
