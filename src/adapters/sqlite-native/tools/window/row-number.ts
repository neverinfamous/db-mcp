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
  parseTableReference,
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
  unwrapStatsTupleOrMapParams,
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
        const aliasedParams = resolveAliases(unwrapStatsTupleOrMapParams(params, "windowRowNumber"), {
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
          const splitWithOuterUnwrap = (
            val: string,
          ): { table: string; column: string } | null => {
            const direct =
              splitDottedTableColumn(val) ??
              splitDottedTableColumn(unquoteIdentifier(val));
            if (
              direct !== null &&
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
          if (input.table.includes(".")) {
            let recoveredCheck: { schema?: string; table: string } | undefined;
            const splitTbl =
              splitDottedTableColumn(input.table) ??
              splitDottedTableColumn(unquoteIdentifier(input.table));
            const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
            if (
              splitTbl !== null &&
              input.partitionBy === undefined &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)
            ) {
              const schemaTableCandidate = `${cleanOrderSchema}.${splitTbl.table}`;
              try {
                recoveredCheck = await validateWindowTableExists(
                  adapter,
                  schemaTableCandidate,
                );
                input.table = schemaTableCandidate;
                input.orderBy = splitTbl.column;
              } catch {
                // fall through
              }
            }
            if (recoveredCheck !== undefined) {
              tableCheck = recoveredCheck;
            } else {
              const parsedFailed = parseTableReference(input.table);
              if (
                parsedFailed.schema !== undefined &&
                parsedFailed.schema !== "" &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(parsedFailed.table)
              ) {
                const swappedTablePart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                  parsedFailed.schema,
                )
                  ? parsedFailed.schema
                  : quoteSingleIdentifier(parsedFailed.schema);
                const swappedSchemaTable = `${parsedFailed.table}.${swappedTablePart}`;
                try {
                  tableCheck = await validateWindowTableExists(
                    adapter,
                    swappedSchemaTable,
                  );
                  input.table = swappedSchemaTable;
                } catch {
                  throw err;
                }
              } else {
                throw err;
              }
            }
          } else if (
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
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.orderBy.includes(".")
          ) {
            const splitOrder =
              splitDottedTableColumn(input.orderBy) ??
              splitDottedTableColumn(unquoteIdentifier(input.orderBy));
            if (splitOrder !== null) {
              const candidateFromOrderSplit = `${cleanSchemaCandidate}.${splitOrder.table}`;
              try {
                tableCheck = await validateWindowTableExists(
                  adapter,
                  candidateFromOrderSplit,
                );
                input.table = candidateFromOrderSplit;
                input.orderBy = splitOrder.column;
              } catch {
                const swappedFromOrderSplit = `${unquoteIdentifier(splitOrder.table)}.${input.table.trim()}`;
                try {
                  tableCheck = await validateWindowTableExists(
                    adapter,
                    swappedFromOrderSplit,
                  );
                  input.table = swappedFromOrderSplit;
                  input.orderBy = splitOrder.column;
                } catch {
                  throw err;
                }
              }
            } else {
              throw err;
            }
          } else {
            throw err;
          }
        }
        let orderByExpr: string;
        try {
          orderByExpr = await validateOrderByColumns(
            adapter,
            input.table,
            input.orderBy,
          );
        } catch (orderErr: unknown) {
          if (
            !input.table.includes(".") &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const rawPart = input.partitionBy;
            const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
            const cleanTableSchema = unquoteIdentifier(input.table.trim());
            const swappedFromOrder = `${cleanOrderSchema}.${input.table.trim()}`;
            const candidateFromOrder = `${cleanTableSchema}.${input.orderBy.trim()}`;
            let resolvedCandidate: string | undefined;
            if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)) {
              try {
                tableCheck = await validateWindowTableExists(
                  adapter,
                  swappedFromOrder,
                );
                resolvedCandidate = swappedFromOrder;
              } catch {
                // ignore
              }
            }
            if (
              resolvedCandidate === undefined &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTableSchema)
            ) {
              try {
                tableCheck = await validateWindowTableExists(
                  adapter,
                  candidateFromOrder,
                );
                resolvedCandidate = candidateFromOrder;
              } catch {
                // ignore
              }
            }
            if (resolvedCandidate !== undefined) {
              input.table = resolvedCandidate;
              input.orderBy = rawPart;
              input.partitionBy = undefined;
              orderByExpr = await validateOrderByColumns(
                adapter,
                input.table,
                input.orderBy,
              );
            } else {
              throw orderErr;
            }
          } else {
            throw orderErr;
          }
        }
        let sanitizedPartition = "";
        if (input.partitionBy) {
          try {
            sanitizedPartition = await validatePartitionByColumns(
              adapter,
              input.table,
              input.partitionBy,
            );
          } catch (partErr: unknown) {
            const cleanPartSchema = unquoteIdentifier(input.partitionBy.trim());
            if (
              !input.table.includes(".") &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanPartSchema)
            ) {
              const swappedFromPartition = `${cleanPartSchema}.${input.table.trim()}`;
              try {
                tableCheck = await validateWindowTableExists(
                  adapter,
                  swappedFromPartition,
                );
                input.table = swappedFromPartition;
                input.partitionBy = undefined;
                orderByExpr = await validateOrderByColumns(
                  adapter,
                  input.table,
                  input.orderBy,
                );
                sanitizedPartition = "";
              } catch {
                throw partErr;
              }
            } else {
              throw partErr;
            }
          }
        }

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
