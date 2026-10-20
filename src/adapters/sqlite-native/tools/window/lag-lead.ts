import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  buildWhereClause,
  getWhereClause,
  type WhereCondition,
} from "../../../../utils/where-clause.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { resolveAliases } from "../../../sqlite/types.js";
import { WindowLagLeadOutputSchema } from "../../../sqlite/schemas/index.js";
import { LagLeadSchema } from "./schemas.js";
import {
  validateWindowTableExists,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  resolveSelectColumns,
} from "./helpers.js";
import {
  formatCellValue,
  formatStatTable,
} from "../../../sqlite/tools/stats/helpers.js";

/**
 * LAG/LEAD window functions
 */
export function createLagLeadTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_window_lag_lead",
    description:
      "Access previous (LAG) or next (LEAD) row values. Useful for comparing consecutive rows.",
    group: "stats",
    inputSchema: LagLeadSchema,
    outputSchema: WindowLagLeadOutputSchema,
    annotations: readOnly("Window Lag/Lead"),
    requiredScopes: ["read"],
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = LagLeadSchema.parse(
          resolveAliases(params, {
            valueColumn: "column",
            targetColumn: "column",
            tableName: "table",
            operation: "direction",
          }),
        );
        const queryParams: unknown[] = [];

        // Normalize direction to lowercase (schema describes as LAG/LEAD uppercase)
        const normalizedDirection = input.direction.toLowerCase();

        const tableCheck = await validateWindowTableExists(adapter, input.table);
        const resolvedCol = await validateColumnInTable(
          adapter,
          input.table,
          input.column,
        );
        const orderByExpr = await validateOrderByColumns(
          adapter,
          input.table,
          input.orderBy,
        );
        const sanitizedPartition = input.partitionBy
          ? await validatePartitionByColumns(
              adapter,
              input.table,
              input.partitionBy,
            )
          : "";

        const {
          columnList: columns,
          hint,
          projectedColumns,
        } = await resolveSelectColumns(
          adapter,
          input.table,
          input.selectColumns,
          resolvedCol,
          { includeProjectedColumns: true },
        );
        const partition = sanitizedPartition
          ? `PARTITION BY ${sanitizedPartition}`
          : "";
        const func = normalizedDirection.toUpperCase();
        // Validate defaultValue to prevent SQL injection (CWE-89 remediation)
        let defaultVal = "";
        if (input.defaultValue !== undefined) {
          defaultVal = `, ?`;
          queryParams.push(input.defaultValue);
        }
        const safeCol = quoteSingleIdentifier(resolvedCol);
        const safeTable = formatStatTable(input.table, {
          schema: tableCheck.schema ?? "",
          table: tableCheck.table,
        });
        const outAlias = `${normalizedDirection}_value`;
        const internalAlias = `_mcp_${outAlias}_`;

        let sql = `
                SELECT ${columns},
                    ${func}(${safeCol}, ${input.offset}${defaultVal}) OVER (${partition} ORDER BY ${orderByExpr}) as ${internalAlias}
                FROM ${safeTable}
            `;

        if (input.conditions || ("whereClause" in input && input.whereClause)) {
          let normalizedConditions: WhereCondition[] | undefined;
          if (input.conditions && input.conditions.length > 0) {
            normalizedConditions = [];
            for (const cond of input.conditions) {
              if (cond.isExpression) {
                normalizedConditions.push(cond);
              } else {
                const resolvedCondCol = await validateColumnInTable(
                  adapter,
                  input.table,
                  cond.column,
                );
                if (/^(rowid|_rowid_|oid)$/i.test(resolvedCondCol)) {
                  normalizedConditions.push({
                    ...cond,
                    column: resolvedCondCol.toLowerCase(),
                    isExpression: true,
                  });
                } else {
                  normalizedConditions.push({
                    ...cond,
                    column: quoteSingleIdentifier(resolvedCondCol),
                  });
                }
              }
            }
          }
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        const outerOrderBy = sanitizedPartition
          ? `ORDER BY ${sanitizedPartition}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;
        sql += ` ${outerOrderBy} LIMIT ${input.limit}`;
        if (input.pageOffset !== undefined && input.pageOffset > 0) {
          sql += ` OFFSET ${input.pageOffset}`;
        }

        const uniqueProjectedCols = [
          ...new Set(
            (projectedColumns ?? []).filter(
              (col) => col.toLowerCase() !== outAlias.toLowerCase(),
            ),
          ),
        ];
        const qInternal = quoteSingleIdentifier(internalAlias);
        const qOut = quoteSingleIdentifier(outAlias);
        const finalSql =
          (projectedColumns ?? []).length > 0
            ? `SELECT ${uniqueProjectedCols
                .map((col) => {
                  const qc = quoteSingleIdentifier(col);
                  return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
                })
                .concat([
                  `CASE WHEN typeof(${qInternal}) = 'integer' AND (${qInternal} > 9007199254740991 OR ${qInternal} < -9007199254740991) THEN CAST(${qInternal} AS TEXT) ELSE ${qInternal} END AS ${qOut}`,
                ])
                .join(", ")} FROM (${sql})`
            : sql.replace(`as ${internalAlias}`, `as ${outAlias}`);

        const result = await adapter.executeReadQuery(finalSql, queryParams);

        const response: Record<string, unknown> = {
          success: true,
          direction: normalizedDirection,
          offset: input.offset,
          rowCount: result.rows?.length ?? 0,
          rows:
            result.rows?.map((row) => {
              const formattedRow: Record<string, unknown> = {};
              for (const key in row) {
                formattedRow[key] = formatCellValue(row[key]);
              }
              return formattedRow;
            }) ?? [],
        };
        if (hint) response["hint"] = hint;
        return response;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
