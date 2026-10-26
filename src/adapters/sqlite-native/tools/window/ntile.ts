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
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { resolveAliases } from "../../../sqlite/types.js";
import { WindowNtileOutputSchema } from "../../../sqlite/schemas/index.js";
import { NtileSchema } from "./schemas.js";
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
 * NTILE (divide into buckets/quantiles)
 */
export function createNtileTool(adapter: NativeSqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_window_ntile",
    description:
      "Divide rows into N buckets. E.g., 4 buckets = quartiles, 10 = deciles, 100 = percentiles.",
    group: "stats",
    inputSchema: NtileSchema,
    outputSchema: WindowNtileOutputSchema,
    annotations: readOnly("Window Ntile"),
    requiredScopes: ["read"],
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = NtileSchema.parse(
          resolveAliases(params, {
            tableName: "table",
            numBuckets: "buckets",
            tiles: "buckets",
          }),
        );
        const queryParams: unknown[] = [];

        let tableCheck: { schema?: string; table: string };
        try {
          tableCheck = await validateWindowTableExists(adapter, input.table);
        } catch (err: unknown) {
          const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
          if (
            !input.table.includes(".") &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const rawPartition = input.partitionBy;
            const candidateFromPartition = `${cleanSchemaCandidate}.${rawPartition.trim()}`;
            try {
              tableCheck = await validateWindowTableExists(
                adapter,
                candidateFromPartition,
              );
              input.table = candidateFromPartition;
              input.partitionBy = undefined;
            } catch {
              const candidateFromOrder = `${cleanSchemaCandidate}.${input.orderBy.trim()}`;
              try {
                tableCheck = await validateWindowTableExists(
                  adapter,
                  candidateFromOrder,
                );
                input.table = candidateFromOrder;
                input.orderBy = rawPartition;
                input.partitionBy = undefined;
              } catch {
                throw err;
              }
            }
          } else {
            throw err;
          }
        }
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
          "ntile",
          { includeProjectedColumns: true },
        );
        const partition = sanitizedPartition
          ? `PARTITION BY ${sanitizedPartition}`
          : "";
        const safeTable = formatStatTable(input.table, {
          schema: tableCheck.schema ?? "",
          table: tableCheck.table,
        });
        const projectedLower = new Set(
          (projectedColumns ?? []).map((col) => col.toLowerCase()),
        );
        let internalAlias = "_mcp_ntile_";
        let aliasSuffix = 2;
        while (projectedLower.has(internalAlias.toLowerCase())) {
          internalAlias = `_mcp_ntile_${String(aliasSuffix)}`;
          aliasSuffix++;
        }

        let sql = `
                SELECT ${columns},
                    NTILE(${input.buckets}) OVER (${partition} ORDER BY ${orderByExpr}) as ${quoteSingleIdentifier(internalAlias)}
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
        if (input.offset !== undefined && input.offset > 0) {
          sql += ` OFFSET ${input.offset}`;
        }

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
                .concat([`${quoteSingleIdentifier(internalAlias)} AS "ntile"`])
                .join(", ")} FROM (${sql})`
            : sql.replace(
                `as ${quoteSingleIdentifier(internalAlias)}`,
                'as "ntile"',
              );

        const result = await adapter.executeReadQuery(finalSql, queryParams);

        const response: Record<string, unknown> = {
          success: true,
          buckets: input.buckets,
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
