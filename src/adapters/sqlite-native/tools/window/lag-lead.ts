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
import { WindowLagLeadOutputSchema } from "../../../sqlite/schemas/index.js";
import { LagLeadSchema } from "./schemas.js";
import {
  validateWindowTableExists,
  tryValidateWindowTable,
  preParseLagLeadTargetSplit,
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
        const aliasedParams = resolveAliases(unwrapStatsTupleOrMapParams(params, "windowLagLead"), {
          tableName: "table",
          name: "table",
          tbl: "table",
          valueColumn: "column",
          targetColumn: "column",
          col: "column",
          columnName: "column",
          field: "column",
          order: "orderBy",
          sort: "orderBy",
          sortBy: "orderBy",
          orderColumn: "orderBy",
          sortColumn: "orderBy",
          operation: "direction",
        });
        const {
          unsplitTableCandidate,
          unsplitMissingField,
          rawSelectColumnsWasSingleString,
        } = preParseLagLeadTargetSplit(aliasedParams);
        const input = LagLeadSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        // Normalize direction to lowercase (schema describes as LAG/LEAD uppercase)
        const normalizedDirection = input.direction.toLowerCase();

        const applyLagLeadSchemaShift = async (
          resolvedTableRef: string,
        ): Promise<void> => {
          const maskedOrder = input.orderBy
            .trim()
            .replace(
              /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
              "col",
            );
          const orderHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(
            maskedOrder,
          );
          input.table = resolvedTableRef;
          if (orderHasModifier && input.partitionBy !== undefined) {
            input.column = input.partitionBy;
            input.partitionBy = undefined;
          } else if (input.partitionBy !== undefined) {
            input.column = input.orderBy;
            input.orderBy = input.partitionBy;
            input.partitionBy = undefined;
          }
          if (typeof input.defaultValue === "string") {
            try {
              await validateColumnInTable(
                adapter,
                input.table,
                input.defaultValue,
              );
              input.partitionBy = input.defaultValue;
              input.defaultValue = undefined;
            } catch {
              // defaultValue is a literal string fallback, not a partition column
            }
          }
          if (
            input.partitionBy === undefined &&
            rawSelectColumnsWasSingleString &&
            input.selectColumns?.length === 1 &&
            input.selectColumns[0] !== undefined
          ) {
            const candidatePart = input.selectColumns[0];
            try {
              await validateColumnInTable(adapter, input.table, candidatePart);
              input.partitionBy = candidatePart;
              input.selectColumns = undefined;
            } catch {
              // keep selectColumns as-is
            }
          }
        };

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
              `${unsplitMissingField}: Invalid input: expected string, received undefined`,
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
                input.column,
              );
            if (swappedRes !== undefined) {
              tableCheck = swappedRes.tableCheck;
              input.table = swappedRes.resolvedTable;
              if (swappedRes.swappedCol !== undefined)
                input.column = swappedRes.swappedCol;
              resolvedDotted = true;
            }
            if (!resolvedDotted) {
              const splitTbl =
                splitDottedTableColumn(input.table) ??
                splitDottedTableColumn(unquoteIdentifier(input.table));
              const cleanColSchema = unquoteIdentifier(input.column.trim());
              if (
                splitTbl !== null &&
                input.partitionBy === undefined &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)
              ) {
                const schemaTableCandidate = `${cleanColSchema}.${splitTbl.table}`;
                const candCheck = await tryValidateWindowTable(
                  adapter,
                  schemaTableCandidate,
                );
                if (candCheck) {
                  tableCheck = candCheck;
                  input.table = schemaTableCandidate;
                  input.column = splitTbl.column;
                  resolvedDotted = true;
                }
              }
              if (
                !resolvedDotted &&
                splitTbl !== null &&
                input.partitionBy !== undefined &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                  unquoteIdentifier(splitTbl.table),
                )
              ) {
                const recombinedTable = `${unquoteIdentifier(splitTbl.table)}.${quoteSingleIdentifier(`${unquoteIdentifier(splitTbl.column)}.${unquoteIdentifier(input.column.trim())}`)}`;
                const recombinedCheck = await tryValidateWindowTable(
                  adapter,
                  recombinedTable,
                );
                if (recombinedCheck) {
                  tableCheck = recombinedCheck;
                  await applyLagLeadSchemaShift(recombinedTable);
                  resolvedDotted = true;
                }
              }
              if (!resolvedDotted && splitTbl !== null) {
                const splitRes = await resolveNativeWindowSplitTableOrSwapped(
                  adapter,
                  splitTbl.table,
                );
                if (splitRes !== undefined) {
                  tableCheck = splitRes.tableCheck;
                  const maskedOrder = input.orderBy
                    .trim()
                    .replace(
                      /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
                      "col",
                    );
                  if (/\S+\s+(?:asc|desc|nulls)\b/i.test(maskedOrder)) {
                    input.partitionBy ??= input.column;
                  } else {
                    input.partitionBy ??= input.orderBy;
                    input.orderBy = input.column;
                  }
                  input.column = splitTbl.column;
                  input.table = splitRes.resolvedTable;
                }
              }
            }
          }
          if (
            tableCheck === undefined &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.column.includes(".")
          ) {
            const splitCol =
              splitDottedTableColumn(input.column) ??
              splitDottedTableColumn(unquoteIdentifier(input.column));
            if (splitCol !== null) {
              for (const cand of [
                `${cleanSchemaCandidate}.${splitCol.table.trim()}`,
                `${unquoteIdentifier(splitCol.table)}.${input.table.trim()}`,
              ]) {
                const check = await tryValidateWindowTable(adapter, cand);
                if (check) {
                  tableCheck = check;
                  input.table = cand;
                  input.column = splitCol.column;
                  break;
                }
              }
            }
          }
          if (
            tableCheck === undefined &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const cleanColSchema = unquoteIdentifier(input.column.trim());
            const candidates = [
              ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate)
                ? [`${cleanSchemaCandidate}.${input.column.trim()}`]
                : []),
              ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)
                ? [`${cleanColSchema}.${input.table.trim()}`]
                : []),
            ];
            for (const cand of candidates) {
              const check = await tryValidateWindowTable(adapter, cand);
              if (check) {
                tableCheck = check;
                await applyLagLeadSchemaShift(cand);
                break;
              }
            }
          }
          if (tableCheck === undefined) {
            throw err;
          }
        }
        let resolvedCol: string;
        try {
          resolvedCol = await validateColumnInTable(
            adapter,
            input.table,
            input.column,
          );
        } catch (colErr: unknown) {
          if (
            parseTableReference(input.table).schema === undefined &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const cleanColSchema = unquoteIdentifier(input.column.trim());
            const cleanTableSchema = unquoteIdentifier(input.table.trim());
            const candidates = [
              ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)
                ? [`${cleanColSchema}.${input.table.trim()}`]
                : []),
              ...(/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTableSchema)
                ? [`${cleanTableSchema}.${input.column.trim()}`]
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
              await applyLagLeadSchemaShift(resolvedCandidate);
              resolvedCol = await validateColumnInTable(
                adapter,
                input.table,
                input.column,
              );
            } else {
              throw colErr;
            }
          } else {
            throw colErr;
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
        const internalAlias = pickSafeWindowAlias(
          `_mcp_${outAlias}_`,
          projectedColumns,
        );
        const qInternal = quoteSingleIdentifier(internalAlias);

        let sql = `
                SELECT ${columns},
                    ${func}(${safeCol}, ${input.offset}${defaultVal}) OVER (${partition} ORDER BY ${orderByExpr}) as ${qInternal}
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
            : sql.replace(`as ${qInternal}`, `as ${outAlias}`);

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
