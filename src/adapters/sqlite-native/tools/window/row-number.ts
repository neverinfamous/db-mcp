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
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { resolveAliases } from "../../../sqlite/types.js";
import { WindowRowNumberOutputSchema } from "../../../sqlite/schemas/index.js";
import { RowNumberSchema } from "./schemas.js";
import {
  validateWindowTableExists,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  resolveSelectColumns,
  pickSafeWindowAlias,
} from "./helpers.js";
import {
  formatCellValue,
  formatStatTable,
  splitDottedTableColumn,
} from "../../../sqlite/tools/stats/helpers.js";

/**
 * ROW_NUMBER window function
 */
export function createRowNumberTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_window_row_number",
    description:
      "Assign sequential row numbers based on ordering. Useful for pagination and ranking.",
    group: "stats",
    inputSchema: RowNumberSchema,
    outputSchema: WindowRowNumberOutputSchema,
    annotations: readOnly("Window Row Number"),
    requiredScopes: ["read"],
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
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
        });
        let unsplitTableCandidate: string | undefined;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (typeof rec["table"] === "string" && rec["orderBy"] === undefined) {
            const split = splitDottedTableColumn(rec["table"]);
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          } else if (
            typeof rec["orderBy"] === "string" &&
            rec["table"] === undefined
          ) {
            const split = splitDottedTableColumn(rec["orderBy"]);
            if (split !== null) {
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          }
        }
        const input = RowNumberSchema.parse(aliasedParams);

        let tableCheck: { schema?: string; table: string };
        try {
          tableCheck = await validateWindowTableExists(adapter, input.table);
        } catch (err: unknown) {
          if (unsplitTableCandidate !== undefined) {
            let unsplitExists = false;
            try {
              await validateWindowTableExists(adapter, unsplitTableCandidate);
              unsplitExists = true;
            } catch {
              // ignore
            }
            if (unsplitExists) {
              throw new ValidationError(
                "orderBy: Invalid input: expected string, received undefined",
                "VALIDATION_ERROR",
              );
            }
          }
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
                const swappedFromPartition = `${unquoteIdentifier(rawPartition.trim())}.${input.table.trim()}`;
                try {
                  tableCheck = await validateWindowTableExists(
                    adapter,
                    swappedFromPartition,
                  );
                  input.table = swappedFromPartition;
                  input.partitionBy = undefined;
                } catch {
                  throw err;
                }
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
          undefined,
          { includeProjectedColumns: true },
        );
        const partition = sanitizedPartition
          ? `PARTITION BY ${sanitizedPartition}`
          : "";
        const safeTable = formatStatTable(input.table, {
          schema: tableCheck.schema ?? "",
          table: tableCheck.table,
        });
        const internalAlias = pickSafeWindowAlias(
          "_mcp_row_number_",
          projectedColumns,
        );
        const qInternalAlias = quoteSingleIdentifier(internalAlias);

        let sql = `
                SELECT ${columns},
                    ROW_NUMBER() OVER (${partition} ORDER BY ${orderByExpr}) as ${qInternalAlias}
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

        const response: Record<string, unknown> = {
          success: true,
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
