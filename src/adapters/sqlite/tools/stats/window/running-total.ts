import {
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
  unwrapStatsTupleOrMapParams,
} from "../helpers.js";
import {
  ROWID_ALIASES,
  pickSafeWindowAlias,
  sanitizePartitionBy,
  sanitizeOrderByExpr,
  getWindowColumnList,
} from "./helpers.js";
import { resolveValueColumnWindowTarget } from "./resolution.js";
import { splitWindowTargetWithOuterUnwrap } from "../../../../sqlite-native/tools/window/helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { resolveAliases } from "../../../types.js";
import type { ToolDefinition } from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import { WindowRunningTotalSchema } from "../../../schemas/stats/advanced.js";
import { WindowRunningTotalOutputSchema } from "../../../schemas/native.js";

export function createWindowRunningTotalTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_stats_windowRunningTotal",
    description: "Calculate running total over a partition.",
    group: "stats",
    inputSchema: WindowRunningTotalSchema,
    outputSchema: WindowRunningTotalOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Running Total"),
    handler: async (params: unknown) => {
      try {
        const unwrapped = unwrapStatsTupleOrMapParams(
          params,
          "windowRunningTotal",
        );
        const aliasedParams = resolveAliases(unwrapped, {
          tableName: "table",
          name: "table",
          tbl: "table",
          valueColumn: "column",
          targetColumn: "column",
          col: "column",
          columnName: "column",
          field: "column",
          sumColumn: "column",
          totalColumn: "column",
          avgColumn: "column",
          averageColumn: "column",
          order: "orderBy",
          sort: "orderBy",
          sortBy: "orderBy",
          orderColumn: "orderBy",
          sortColumn: "orderBy",
        });
        let unsplitTableCandidate: string | undefined;
        let unsplitMissingField: "column" | "orderBy" = "column";
        let rawSelectColumnsWasSingleString = false;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          rawSelectColumnsWasSingleString =
            typeof rec["selectColumns"] === "string" ||
            typeof rec["columns"] === "string" ||
            typeof rec["select"] === "string" ||
            typeof rec["returnColumns"] === "string" ||
            typeof rec["cols"] === "string" ||
            typeof rec["fields"] === "string" ||
            typeof rec["columnNames"] === "string" ||
            typeof rec["selectColumn"] === "string";
          const hasOrderBy =
            rec["orderBy"] !== undefined ||
            rec["order"] !== undefined ||
            rec["sort"] !== undefined ||
            rec["sortBy"] !== undefined ||
            rec["orderColumn"] !== undefined ||
            rec["sortColumn"] !== undefined;
          const buildUnsplitCand = (tbl: string): string => {
            const rawSchema =
              rec["schema"] ?? rec["database"] ?? rec["db"] ?? rec["alias"];
            return typeof rawSchema === "string" && rawSchema.trim() !== ""
              ? `${unquoteIdentifier(rawSchema.trim())}.${quoteSingleIdentifier(unquoteIdentifier(tbl))}`
              : tbl;
          };
          if (typeof rec["table"] === "string" && rec["column"] === undefined) {
            const split = splitWindowTargetWithOuterUnwrap(rec["table"]);
            if (split !== null) {
              unsplitTableCandidate = buildUnsplitCand(rec["table"]);
              unsplitMissingField = "column";
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["column"] === "string" &&
            rec["table"] === undefined
          ) {
            const split = splitWindowTargetWithOuterUnwrap(rec["column"]);
            if (split !== null) {
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["table"] === "string" &&
            typeof rec["column"] === "string" &&
            !hasOrderBy
          ) {
            const split = splitWindowTargetWithOuterUnwrap(rec["table"]);
            if (split !== null) {
              unsplitTableCandidate = buildUnsplitCand(rec["table"]);
              unsplitMissingField = "orderBy";
              rec["table"] = split.table;
              rec["orderBy"] = rec["column"];
              rec["column"] = split.column;
            }
          }
        }
        const input = WindowRunningTotalSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        const { tableCheck, resolvedCol } =
          await resolveValueColumnWindowTarget(
            adapter,
            input,
            unsplitTableCandidate,
            unsplitMissingField,
            rawSelectColumnsWasSingleString,
          );

        const table = formatStatTable(input.table, tableCheck);
        const col = ROWID_ALIASES.has(resolvedCol.toLowerCase())
          ? resolvedCol.toLowerCase()
          : quoteSingleIdentifier(resolvedCol);
        const partitionExpr = input.partitionBy
          ? await sanitizePartitionBy(
              input.partitionBy,
              tableCheck.table,
              adapter,
              input.table,
            )
          : "";
        const partitionSql = partitionExpr
          ? `PARTITION BY ${partitionExpr}`
          : "";
        const orderByExpr = await sanitizeOrderByExpr(
          input.orderBy,
          tableCheck.table,
          adapter,
          input.table,
        );
        const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${orderByExpr} ROWS UNBOUNDED PRECEDING)`;

        const { columnList, hint, projectedColumns } =
          await getWindowColumnList(
            adapter,
            input.table,
            input.selectColumns,
            tableCheck.table,
            resolvedCol,
            tableCheck.schema,
          );

        const numericExpr = `(CASE WHEN typeof(${col}) IN ('integer', 'real') THEN ${col} WHEN typeof(${col}) = 'text' AND trim(${col}) != '' AND trim(${col}) NOT GLOB '*[^0-9.+-eE]*' AND CAST(${col} AS REAL) != 0.0 THEN CAST(${col} AS REAL) WHEN typeof(${col}) = 'text' AND trim(${col}) IN ('0', '0.0', '-0', '+0', '-0.0', '+0.0') THEN 0.0 ELSE NULL END)`;
        const finiteExpr = `(CASE WHEN ${numericExpr} > -9e999 AND ${numericExpr} < 9e999 THEN ${numericExpr} ELSE NULL END)`;
        const scale = "9.332636185032189e-302";
        const scaledRunningSum = `(SUM(${finiteExpr} * ${scale}) ${overClause} / ${scale})`;
        const runningTotalExpr = `CASE WHEN ABS(SUM(${finiteExpr}) ${overClause}) > 9e999 AND ABS(${scaledRunningSum}) <= 9e999 THEN ${scaledRunningSum} ELSE SUM(${finiteExpr}) ${overClause} END`;

        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          input.table,
          tableCheck.table,
          input,
        );
        if (whereSql !== "") {
          queryParams.push(...whereParams);
        }

        const outerOrderBy = partitionExpr
          ? `ORDER BY ${partitionExpr}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;
        const uniqueProjectedCols = [
          ...new Set(
            (projectedColumns ?? []).filter(
              (c) => c.toLowerCase() !== "running_total",
            ),
          ),
        ];
        const internalAlias = pickSafeWindowAlias(
          "_mcp_running_total_",
          projectedColumns,
        );
        const qInternalAlias = quoteSingleIdentifier(internalAlias);

        const buildSql = (sumExpr: string): string => {
          let q = `SELECT ${columnList}, ${sumExpr} as ${qInternalAlias} FROM ${table}`;
          if (whereSql !== "") q += ` WHERE ${whereSql}`;
          q += ` ${outerOrderBy}`;
          if (input.limit) q += ` LIMIT ${input.limit}`;
          if (input.offset !== undefined && input.offset > 0)
            q += ` OFFSET ${input.offset}`;
          if ((projectedColumns ?? []).length > 0) {
            const outerCols = uniqueProjectedCols
              .map((c) => {
                const qc = quoteSingleIdentifier(c);
                return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
              })
              .concat([
                `CASE WHEN typeof(${qInternalAlias}) = 'integer' AND (${qInternalAlias} > 9007199254740991 OR ${qInternalAlias} < -9007199254740991) THEN CAST(${qInternalAlias} AS TEXT) ELSE ${qInternalAlias} END AS "running_total"`,
              ])
              .join(", ");
            return `SELECT ${outerCols} FROM (${q})`;
          }
          return q.replace(`as ${qInternalAlias}`, "as running_total");
        };

        let result: { rows?: Record<string, unknown>[] };
        try {
          result = await adapter.executeReadQuery(
            buildSql(runningTotalExpr),
            queryParams,
          );
        } catch (queryErr: unknown) {
          const msg =
            queryErr instanceof Error ? queryErr.message : String(queryErr);
          if (/integer overflow/i.test(msg)) {
            const realCastExpr = `CAST(${finiteExpr} AS REAL)`;
            const fallbackExpr = `CASE WHEN ABS(SUM(${realCastExpr}) ${overClause}) > 9e999 AND ABS(${scaledRunningSum}) <= 9e999 THEN ${scaledRunningSum} ELSE SUM(${realCastExpr}) ${overClause} END`;
            result = await adapter.executeReadQuery(
              buildSql(fallbackExpr),
              queryParams,
            );
          } else {
            throw queryErr;
          }
        }
        return {
          success: true,
          valueColumn: resolvedCol,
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
