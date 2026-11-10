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
import { WindowNtileOutputSchema } from "../../../sqlite/schemas/index.js";
import { NtileSchema } from "./schemas.js";
import {
  validateWindowTableExists,
  tryValidateWindowTable,
  splitWindowTargetWithOuterUnwrap,
  resolveNativeWindowSplitTableOrSwapped,
  tryResolveNativeWindowDottedSwappedOrSchemaCol,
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
        const aliasedParams = resolveAliases(unwrapStatsTupleOrMapParams(params, "windowNtile"), {
          tableName: "table", name: "table", tbl: "table",
          numBuckets: "buckets", tiles: "buckets", bucketCount: "buckets",
          ntiles: "buckets", quantiles: "buckets", groups: "buckets",
          order: "orderBy", sort: "orderBy", sortBy: "orderBy",
          orderColumn: "orderBy", sortColumn: "orderBy", column: "orderBy",
          col: "orderBy", columnName: "orderBy", field: "orderBy",
          valueColumn: "orderBy", targetColumn: "orderBy",
        });
        let unsplitTableCandidate: string | undefined;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (typeof rec["table"] === "string" && rec["orderBy"] === undefined) {
            const split = splitWindowTargetWithOuterUnwrap(rec["table"]);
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
            const split = splitWindowTargetWithOuterUnwrap(rec["orderBy"]);
            if (split !== null) {
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          }
        }
        const input = NtileSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        let tableCheck: { schema?: string; table: string } | undefined;
        try {
          tableCheck = await validateWindowTableExists(adapter, input.table);
        } catch (err: unknown) {
          if (
            unsplitTableCandidate !== undefined &&
            (await tryValidateWindowTable(adapter, unsplitTableCandidate)) !==
              undefined
          ) {
            throw new ValidationError(
              "orderBy: Invalid input: expected string, received undefined",
              "VALIDATION_ERROR",
            );
          }
          const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
          if (input.table.includes(".")) {
            let resolvedDotted = false;
            const swappedRes =
              await tryResolveNativeWindowDottedSwappedOrSchemaCol(
                adapter,
                input.table,
                input.orderBy,
              );
            if (swappedRes) {
              tableCheck = swappedRes.tableCheck;
              input.table = swappedRes.resolvedTable;
              if (swappedRes.swappedCol !== undefined)
                input.orderBy = swappedRes.swappedCol;
              resolvedDotted = true;
            }
            if (!resolvedDotted) {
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
                const candCheck = await tryValidateWindowTable(
                  adapter,
                  schemaTableCandidate,
                );
                if (candCheck) {
                  tableCheck = candCheck;
                  input.table = schemaTableCandidate;
                  input.orderBy = splitTbl.column;
                  resolvedDotted = true;
                }
              }
              if (
                !resolvedDotted &&
                splitTbl !== null &&
                input.partitionBy !== undefined &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(unquoteIdentifier(splitTbl.table))
              ) {
                for (const cand of [
                  {
                    table: `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.orderBy.trim())}`)}`,
                    orderBy: input.partitionBy,
                  },
                  {
                    table: `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.partitionBy.trim())}`)}`,
                    orderBy: input.orderBy,
                  },
                ]) {
                  const check = await tryValidateWindowTable(adapter, cand.table);
                  if (check) {
                    tableCheck = check;
                    input.table = cand.table;
                    input.orderBy = cand.orderBy;
                    input.partitionBy = undefined;
                    resolvedDotted = true;
                    break;
                  }
                }
              }
              if (
                !resolvedDotted &&
                input.partitionBy === undefined &&
                splitTbl !== null &&
                !/^(?:main|temp)$/i.test(unquoteIdentifier(splitTbl.table))
              ) {
                const tblFromCol = await tryValidateWindowTable(adapter, splitTbl.column);
                if (tblFromCol) {
                  try {
                    await validatePartitionByColumns(adapter, splitTbl.column, splitTbl.table);
                    tableCheck = tblFromCol;
                    input.partitionBy = splitTbl.table;
                    input.table = splitTbl.column;
                    resolvedDotted = true;
                  } catch { /* ignore */ }
                }
              }
              if (!resolvedDotted && splitTbl !== null) {
                const splitRes = await resolveNativeWindowSplitTableOrSwapped(adapter, splitTbl.table);
                if (splitRes !== undefined) {
                  tableCheck = splitRes.tableCheck;
                  try {
                    await validateOrderByColumns(adapter, splitRes.resolvedTable, splitTbl.column);
                    input.partitionBy ??= input.orderBy;
                    input.orderBy = splitTbl.column;
                  } catch {
                    const combinedDottedOrder = `${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.orderBy.trim())}`;
                    try {
                      await validateOrderByColumns(adapter, splitRes.resolvedTable, combinedDottedOrder);
                      input.orderBy = combinedDottedOrder;
                    } catch {
                      input.partitionBy ??= input.orderBy;
                      input.orderBy = splitTbl.column;
                    }
                  }
                  input.table = splitRes.resolvedTable;
                }
              }
            }
          }
          if (tableCheck === undefined && input.partitionBy !== undefined && input.partitionBy.trim() !== "") {
            const rawPartition = input.partitionBy;
            const cleanPartSchema = unquoteIdentifier(rawPartition.trim());
            const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
            const candidates: { table: string; orderBy?: string }[] = [
              ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate)
                ? [
                    { table: `${cleanSchemaCandidate}.${rawPartition.trim()}` },
                    { table: `${cleanSchemaCandidate}.${input.orderBy.trim()}`, orderBy: rawPartition },
                  ]
                : []),
              ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanPartSchema) ? [{ table: `${cleanPartSchema}.${input.table.trim()}` }] : []),
              ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)
                ? [{ table: `${cleanOrderSchema}.${input.table.trim()}`, orderBy: rawPartition }]
                : []),
            ];
            for (const cand of candidates) {
              const check = await tryValidateWindowTable(adapter, cand.table);
              if (check) {
                tableCheck = check;
                input.table = cand.table;
                if (cand.orderBy !== undefined) input.orderBy = cand.orderBy;
                input.partitionBy = undefined;
                break;
              }
            }
          }
          if (
            tableCheck === undefined &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.orderBy.includes(".")
          ) {
            const splitOrder =
              splitDottedTableColumn(input.orderBy) ??
              splitDottedTableColumn(unquoteIdentifier(input.orderBy));
            if (splitOrder !== null) {
              for (const cand of [
                `${cleanSchemaCandidate}.${splitOrder.table}`,
                `${unquoteIdentifier(splitOrder.table)}.${input.table.trim()}`,
              ]) {
                const check = await tryValidateWindowTable(adapter, cand);
                if (check) {
                  tableCheck = check;
                  input.table = cand;
                  input.orderBy = splitOrder.column;
                  break;
                }
              }
            }
          }
          if (tableCheck === undefined) {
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
            parseTableReference(input.table).schema === undefined &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const rawPart = input.partitionBy;
            const cleanOrderSchema = unquoteIdentifier(input.orderBy.trim());
            const cleanTableSchema = unquoteIdentifier(input.table.trim());
            const candidates = [
              ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanOrderSchema)
                ? [`${cleanOrderSchema}.${input.table.trim()}`]
                : []),
              ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTableSchema)
                ? [`${cleanTableSchema}.${input.orderBy.trim()}`]
                : []),
            ];
            let resolvedCandidate: string | undefined;
            for (const cand of candidates) {
              const check = await tryValidateWindowTable(adapter, cand);
              if (check) {
                tableCheck = check;
                resolvedCandidate = cand;
                break;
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
              parseTableReference(input.table).schema === undefined &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanPartSchema)
            ) {
              const swappedFromPartition = `${cleanPartSchema}.${input.table.trim()}`;
              const check = await tryValidateWindowTable(
                adapter,
                swappedFromPartition,
              );
              if (!check) throw partErr;
              tableCheck = check;
              input.table = swappedFromPartition;
              input.partitionBy = undefined;
              orderByExpr = await validateOrderByColumns(
                adapter,
                input.table,
                input.orderBy,
              );
              sanitizedPartition = "";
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
        const internalAlias = pickSafeWindowAlias(
          "_mcp_ntile_",
          projectedColumns,
        );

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
