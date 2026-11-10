import {
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
  splitDottedTableColumn,
  resolveDottedTableAndColumn,
  unwrapStatsTupleOrMapParams,
  validateTableExists,
} from "../helpers.js";
import { pickSafeWindowAlias, getWindowColumnList } from "./helpers.js";
import { resolveOrderOnlyWindowClauses } from "./resolution.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { resolveAliasesMoved } from "../../../types.js";
import type { ToolDefinition } from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import { WindowRowNumberSchema } from "../../../schemas/stats/advanced.js";
import { WindowRowNumberOutputSchema } from "../../../schemas/native.js";

export function createWindowRowNumberTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_stats_windowRowNumber",
    description: "Calculate row number over a partition.",
    group: "stats",
    inputSchema: WindowRowNumberSchema,
    outputSchema: WindowRowNumberOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Row Number"),
    handler: async (params: unknown) => {
      try {
        const rawParams = unwrapStatsTupleOrMapParams(
          params,
          "windowRowNumber",
        );
        const aliasedParams = resolveAliasesMoved(rawParams, {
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
        });
        let unsplitTableCandidate: string | undefined;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (typeof rec["table"] === "string" && rec["orderBy"] === undefined) {
            const resolved =
              (await resolveDottedTableAndColumn(adapter, rec["table"])) ??
              splitDottedTableColumn(rec["table"]);
            if (resolved !== null) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = resolved.table;
              rec["orderBy"] = resolved.column;
            }
          } else if (
            typeof rec["orderBy"] === "string" &&
            rec["table"] === undefined
          ) {
            const rawOrder = rec["orderBy"].trim();
            const modMatch =
              /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i.exec(
                rawOrder,
              );
            const modSuffix = modMatch?.[1];
            const baseOrder = modMatch
              ? rawOrder.slice(0, modMatch.index).trim()
              : rawOrder;
            const resolved = await resolveDottedTableAndColumn(
              adapter,
              baseOrder,
            );
            if (resolved !== null) {
              rec["table"] = resolved.table;
              rec["orderBy"] = modSuffix
                ? `${resolved.column} ${modSuffix}`
                : resolved.column;
            } else {
              const split = splitDottedTableColumn(rec["orderBy"]);
              if (split !== null) {
                rec["table"] = split.table;
                rec["orderBy"] = split.column;
              }
            }
          }
        }
        const input = WindowRowNumberSchema.parse(aliasedParams);
        if (input.table.includes(".")) {
          const exists = await validateTableExists(adapter, input.table).then(
            () => true,
            () => false,
          );
          if (!exists) {
            const rawOrder = input.orderBy.trim();
            const modMatch =
              /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i.exec(
                rawOrder,
              );
            const modSuffix = modMatch?.[1];
            const baseOrder = modMatch
              ? rawOrder.slice(0, modMatch.index).trim()
              : rawOrder;
            const recomb = await resolveDottedTableAndColumn(
              adapter,
              `${input.table}.${baseOrder}`,
            );
            if (recomb !== null) {
              input.table = recomb.table;
              input.orderBy = modSuffix
                ? `${recomb.column} ${modSuffix}`
                : recomb.column;
            }
          }
        }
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
          "_mcp_row_number_",
          projectedColumns,
        );
        const qInternalAlias = quoteSingleIdentifier(internalAlias);
        let sql = `SELECT ${columnList}, ROW_NUMBER() ${overClause} as ${qInternalAlias} FROM ${table}`;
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
              (col) => col.toLowerCase() !== "row_number",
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
                .concat([`${qInternalAlias} AS "row_number"`])
                .join(", ")} FROM (${sql})`
            : sql.replace(`as ${qInternalAlias}`, "as row_number");

        const result = await adapter.executeReadQuery(finalSql, queryParams);
        return {
          success: true,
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
