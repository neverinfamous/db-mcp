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
import { WindowMovingAvgOutputSchema } from "../../../sqlite/schemas/index.js";
import { MovingAverageSchema } from "./schemas.js";
import {
  validateWindowTableExists,
  validateColumnInTable,
  validateOrderByColumns,
  validatePartitionByColumns,
  resolveSelectColumns,
  validateNumericColumn,
  pickSafeWindowAlias,
} from "./helpers.js";
import {
  formatCellValue,
  formatStatTable,
  splitDottedTableColumn,
} from "../../../sqlite/tools/stats/helpers.js";

/**
 * Moving average
 */
export function createMovingAverageTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_window_moving_avg",
    description:
      "Calculate moving (rolling) average. Useful for smoothing time series data.",
    group: "stats",
    inputSchema: MovingAverageSchema,
    outputSchema: WindowMovingAvgOutputSchema,
    annotations: readOnly("Window Moving Average"),
    requiredScopes: ["read"],
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const aliasedParams = resolveAliases(params, {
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
          if (typeof rec["table"] === "string" && rec["column"] === undefined) {
            const split =
              splitDottedTableColumn(rec["table"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["table"]));
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              unsplitMissingField = "column";
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["column"] === "string" &&
            rec["table"] === undefined
          ) {
            const split =
              splitDottedTableColumn(rec["column"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["column"]));
            if (split !== null) {
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["table"] === "string" &&
            typeof rec["column"] === "string" &&
            !hasOrderBy
          ) {
            const split =
              splitDottedTableColumn(rec["table"]) ??
              splitDottedTableColumn(unquoteIdentifier(rec["table"]));
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              unsplitMissingField = "orderBy";
              rec["table"] = split.table;
              rec["orderBy"] = rec["column"];
              rec["column"] = split.column;
            }
          }
        }
        const input = MovingAverageSchema.parse(aliasedParams);

        const applyMovingAvgSchemaShift = async (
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
          if (
            input.partitionBy === undefined &&
            rawSelectColumnsWasSingleString &&
            input.selectColumns !== undefined &&
            input.selectColumns.length >= 1
          ) {
            const candidatePart = input.selectColumns.join(", ");
            try {
              await validatePartitionByColumns(
                adapter,
                input.table,
                candidatePart,
              );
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
                `${unsplitMissingField}: Invalid input: expected string, received undefined`,
                "VALIDATION_ERROR",
              );
            }
          }
          const cleanSchemaCandidate = unquoteIdentifier(input.table.trim());
          if (input.table.includes(".")) {
            const parsedFailed = parseTableReference(input.table);
            let recovered = false;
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
                recovered = true;
              } catch {
                const cleanColSchema = unquoteIdentifier(input.column.trim());
                if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
                  const colSchemaTable = `${cleanColSchema}.${swappedTablePart}`;
                  try {
                    tableCheck = await validateWindowTableExists(
                      adapter,
                      colSchemaTable,
                    );
                    input.table = colSchemaTable;
                    input.column = parsedFailed.table;
                    recovered = true;
                  } catch {
                    // fall through to dotted table.column check
                  }
                }
              }
            }
            if (
              !recovered &&
              (input.partitionBy === undefined ||
                input.selectColumns === undefined)
            ) {
              const splitTblCol =
                splitDottedTableColumn(input.table) ??
                splitDottedTableColumn(unquoteIdentifier(input.table));
              if (splitTblCol !== null) {
                let resolvedSplitTable: string | undefined;
                try {
                  tableCheck = await validateWindowTableExists(
                    adapter,
                    splitTblCol.table,
                  );
                  resolvedSplitTable = splitTblCol.table;
                } catch {
                  if (splitTblCol.table.includes(".")) {
                    const pSub = parseTableReference(splitTblCol.table);
                    if (
                      pSub.schema !== undefined &&
                      pSub.schema !== "" &&
                      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(pSub.table)
                    ) {
                      const swPart = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                        pSub.schema,
                      )
                        ? pSub.schema
                        : quoteSingleIdentifier(pSub.schema);
                      const swappedSub = `${pSub.table}.${swPart}`;
                      try {
                        tableCheck = await validateWindowTableExists(
                          adapter,
                          swappedSub,
                        );
                        resolvedSplitTable = swappedSub;
                      } catch {
                        // ignore
                      }
                    }
                  }
                }
                if (resolvedSplitTable !== undefined && tableCheck !== undefined) {
                  try {
                    await validateColumnInTable(
                      adapter,
                      resolvedSplitTable,
                      splitTblCol.column,
                    );
                    if (
                      input.partitionBy !== undefined &&
                      input.selectColumns === undefined
                    ) {
                      const extraSelect = input.partitionBy
                        .split(",")
                        .map((s) => s.trim())
                        .filter((s) => s.length > 0);
                      if (extraSelect.length > 0) {
                        input.selectColumns = extraSelect;
                      }
                    }
                    const maskedCol = input.column
                      .trim()
                      .replace(
                        /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
                        "col",
                      );
                    const colHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(
                      maskedCol,
                    );
                    const maskedOrd = input.orderBy
                      .trim()
                      .replace(
                        /"(?:""|[^"])*"|'(?:''|[^'])*'|`(?:``|[^`])*`|\[[^\]]*\]/g,
                        "col",
                      );
                    const ordHasModifier = /\S+\s+(?:asc|desc|nulls)\b/i.test(
                      maskedOrd,
                    );
                    input.table = resolvedSplitTable;
                    if (!colHasModifier && ordHasModifier) {
                      input.partitionBy = input.column;
                      input.column = splitTblCol.column;
                    } else {
                      input.partitionBy = input.orderBy;
                      input.orderBy = input.column;
                      input.column = splitTblCol.column;
                    }
                    recovered = true;
                  } catch {
                    // ignore
                  }
                }
              }
            }
            if (!recovered) {
              throw err;
            }
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.column.includes(".")
          ) {
            const splitCol =
              splitDottedTableColumn(input.column) ??
              splitDottedTableColumn(unquoteIdentifier(input.column));
            if (splitCol !== null) {
              const candidateTable = `${cleanSchemaCandidate}.${splitCol.table.trim()}`;
              try {
                tableCheck = await validateWindowTableExists(
                  adapter,
                  candidateTable,
                );
                input.table = candidateTable;
                input.column = splitCol.column;
              } catch {
                throw err;
              }
            } else {
              throw err;
            }
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaCandidate) &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const candidateTable = `${cleanSchemaCandidate}.${input.column.trim()}`;
            try {
              tableCheck = await validateWindowTableExists(
                adapter,
                candidateTable,
              );
              await applyMovingAvgSchemaShift(candidateTable);
            } catch {
              const cleanColSchema = unquoteIdentifier(input.column.trim());
              const swappedCandidate = `${cleanColSchema}.${input.table.trim()}`;
              if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
                try {
                  tableCheck = await validateWindowTableExists(
                    adapter,
                    swappedCandidate,
                  );
                  await applyMovingAvgSchemaShift(swappedCandidate);
                } catch {
                  throw err;
                }
              } else {
                throw err;
              }
            }
          } else {
            throw err;
          }
        }
        tableCheck ??= await validateWindowTableExists(adapter, input.table);
        let resolvedCol: string;
        try {
          resolvedCol = await validateColumnInTable(
            adapter,
            input.table,
            input.column,
          );
        } catch (colErr: unknown) {
          if (
            !input.table.includes(".") &&
            input.partitionBy !== undefined &&
            input.partitionBy.trim() !== ""
          ) {
            const cleanColSchema = unquoteIdentifier(input.column.trim());
            const cleanTableSchema = unquoteIdentifier(input.table.trim());
            const swappedCandidate = `${cleanColSchema}.${input.table.trim()}`;
            const candidateTable = `${cleanTableSchema}.${input.column.trim()}`;
            let resolvedCandidate: string | undefined;
            if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanColSchema)) {
              try {
                tableCheck = await validateWindowTableExists(
                  adapter,
                  swappedCandidate,
                );
                resolvedCandidate = swappedCandidate;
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
                  candidateTable,
                );
                resolvedCandidate = candidateTable;
              } catch {
                // ignore
              }
            }
            if (resolvedCandidate !== undefined) {
              await applyMovingAvgSchemaShift(resolvedCandidate);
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
        await validateNumericColumn(adapter, input.table, resolvedCol);
        const orderByExpr = await validateOrderByColumns(adapter, input.table, input.orderBy);
        const sanitizedPartition = input.partitionBy
          ? await validatePartitionByColumns(adapter, input.table, input.partitionBy)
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
        const preceding = input.preceding ?? input.windowSize - 1;
        const following = input.following ?? 0;
        let frameClause = "";
        if (preceding > 0 && following > 0) {
          frameClause = `ROWS BETWEEN ${preceding} PRECEDING AND ${following} FOLLOWING`;
        } else if (preceding > 0 && following === 0) {
          frameClause = `ROWS BETWEEN ${preceding} PRECEDING AND CURRENT ROW`;
        } else if (preceding === 0 && following > 0) {
          frameClause = `ROWS BETWEEN CURRENT ROW AND ${following} FOLLOWING`;
        } else {
          frameClause = `ROWS BETWEEN CURRENT ROW AND CURRENT ROW`;
        }
        const safeCol = quoteSingleIdentifier(resolvedCol);
        const safeTable = formatStatTable(input.table, {
          schema: tableCheck.schema ?? "",
          table: tableCheck.table,
        });
        const numericExpr = `(CASE WHEN typeof(${safeCol}) IN ('integer', 'real') THEN ${safeCol} WHEN typeof(${safeCol}) = 'text' AND trim(${safeCol}) != '' AND trim(${safeCol}) NOT GLOB '*[^0-9.+-eE]*' AND CAST(${safeCol} AS REAL) != 0.0 THEN CAST(${safeCol} AS REAL) WHEN typeof(${safeCol}) = 'text' AND trim(${safeCol}) IN ('0', '0.0', '-0', '+0', '-0.0', '+0.0') THEN 0.0 ELSE NULL END)`;
        const finiteExpr = `CASE WHEN ${numericExpr} > -9e999 AND ${numericExpr} < 9e999 THEN ${numericExpr} END`;

        let whereFragment = "";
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
            whereFragment = ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        const outerOrderBy = sanitizedPartition
          ? `ORDER BY ${sanitizedPartition}, ${orderByExpr}`
          : `ORDER BY ${orderByExpr}`;

        const uniqueProjectedCols = [
          ...new Set(
            (projectedColumns ?? []).filter(
              (col) => col.toLowerCase() !== "moving_avg",
            ),
          ),
        ];
        const internalAlias = pickSafeWindowAlias(
          "_mcp_moving_avg_",
          projectedColumns,
        );
        const qInternalAlias = quoteSingleIdentifier(internalAlias);

        const buildQuery = (avgExpr: string): string => {
          let innerSql = `
                SELECT ${columns},
                    ${avgExpr} as ${qInternalAlias}
                FROM ${safeTable}${whereFragment} ${outerOrderBy} LIMIT ${input.limit}`;
          if (input.offset !== undefined && input.offset > 0) {
            innerSql += ` OFFSET ${input.offset}`;
          }
          if ((projectedColumns ?? []).length > 0) {
            const outerCols = uniqueProjectedCols
              .map((col) => {
                const qc = quoteSingleIdentifier(col);
                return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
              })
              .concat([`${qInternalAlias} AS "moving_avg"`])
              .join(", ");
            return `SELECT ${outerCols} FROM (${innerSql})`;
          }
          return innerSql.replace(`as ${qInternalAlias}`, "as moving_avg");
        };

        const windowClause = `OVER (${partition} ORDER BY ${orderByExpr} ${frameClause})`;
        let result = await adapter.executeReadQuery(
          buildQuery(`AVG(${finiteExpr}) ${windowClause}`),
          queryParams,
        );

        if (
          result.rows?.some(
            (r) =>
              typeof r["moving_avg"] === "number" &&
              !Number.isFinite(r["moving_avg"]),
          )
        ) {
          const scale = "9.332636185032189e-302"; // 2^-1000 (lossless IEEE-754 mantissa scaling)
          result = await adapter.executeReadQuery(
            buildQuery(
              `(AVG((${finiteExpr}) * ${scale}) ${windowClause} / ${scale})`,
            ),
            queryParams,
          );
        }

        const response: Record<string, unknown> = {
          success: true,
          valueColumn: resolvedCol,
          windowSize: input.windowSize,
          ...(input.preceding !== undefined ? { preceding: input.preceding } : {}),
          ...(input.following !== undefined ? { following: input.following } : {}),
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
