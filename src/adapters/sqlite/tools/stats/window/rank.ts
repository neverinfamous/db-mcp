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
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
   quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import { WindowRankSchema } from "../../../schemas/stats/advanced.js";
import { WindowRankOutputSchema } from "../../../schemas/native.js";

export function createWindowRankTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_windowRank",
    description:
      "Calculate window ranking functions (rank, dense_rank, percent_rank, cume_dist) over a partition.",
    group: "stats",
    inputSchema: WindowRankSchema,
    outputSchema: WindowRankOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Rank"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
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
          rankColumn: "orderBy",
          type: "rankType",
          method: "rankType",
          function: "rankType",
          rankFunction: "rankType",
          func: "rankType",
          mode: "rankType",
          rank: "rankType",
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
        const input = WindowRankSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        const { tableCheck, orderByExpr, partitionExpr } =
          await resolveOrderOnlyWindowClauses(
            adapter,
            input,
            unsplitTableCandidate,
          );

        const table = formatStatTable(input.table, tableCheck);
        const rankFunc = input.rankType.toUpperCase();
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
          `_mcp_${input.rankType}_`,
          projectedColumns,
        );
        const qInternalAlias = quoteSingleIdentifier(internalAlias);
        let sql = `SELECT ${columnList}, ${rankFunc}() ${overClause} as ${qInternalAlias} FROM ${table}`;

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
        if (input.limit) {
          sql += ` LIMIT ${input.limit}`;
        }
        if (input.offset !== undefined && input.offset > 0) {
          sql += ` OFFSET ${input.offset}`;
        }

        const uniqueProjectedCols = [
          ...new Set(
            (projectedColumns ?? []).filter(
              (col) => col.toLowerCase() !== input.rankType.toLowerCase(),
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
                .concat([
                  `${qInternalAlias} AS ${quoteSingleIdentifier(input.rankType)}`,
                ])
                .join(", ")} FROM (${sql})`
            : sql.replace(`as ${qInternalAlias}`, `as ${input.rankType}`);

        const result = await adapter.executeReadQuery(finalSql, queryParams);
        return {
          success: true,
          rankType: input.rankType,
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
