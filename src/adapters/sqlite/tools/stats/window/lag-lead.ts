import {
  validateTableExists,
  validateColumnExists,
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
  splitDottedTableColumn,
} from "../helpers.js";
import {
  pickSafeWindowAlias,
  sanitizePartitionBy,
  sanitizeOrderByExpr,
  getWindowColumnList,
} from "./helpers.js";
import {
  hasOrderModifier,
  resolveSplitTableOrSwapped,
  tryResolveDottedSwappedOrSchemaCol,
} from "./resolution.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { resolveAliases } from "../../../types.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import { WindowLagLeadSchema } from "../../../schemas/stats/advanced.js";
import { WindowLagLeadOutputSchema } from "../../../schemas/native.js";

const IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

async function tryValidateTable(
  adapter: SqliteAdapter,
  candidate: string,
): Promise<{ schema: string; table: string } | undefined> {
  try {
    return await validateTableExists(adapter, candidate);
  } catch {
    return undefined;
  }
}

export function createWindowLagLeadTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_stats_windowLagLead",
    description: "Calculate LAG or LEAD window functions over a partition.",
    group: "stats",
    inputSchema: WindowLagLeadSchema,
    outputSchema: WindowLagLeadOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Lag/Lead"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const aliasedParams = resolveAliases(params, {
          tableName: "table",
          name: "table",
          tbl: "table",
          targetColumn: "column",
          valueColumn: "column",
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
        let unsplitTableCandidate: string | undefined;
        let unsplitMissingField: "column" | "orderBy" = "column";
        let rawSelectColumnsWasSingleString = false;
        if (
          typeof aliasedParams === "object" &&
          aliasedParams !== null &&
          !Array.isArray(aliasedParams)
        ) {
          const rec = aliasedParams as Record<string, unknown>;
          if (
            typeof rec["selectColumns"] === "string" &&
            !rec["selectColumns"].includes(",") &&
            !rec["selectColumns"].trim().startsWith("[")
          ) {
            rawSelectColumnsWasSingleString = true;
          }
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
          const buildUnsplitCand = (tbl: string): string => {
            const rawSchema =
              rec["schema"] ?? rec["database"] ?? rec["db"] ?? rec["alias"];
            return typeof rawSchema === "string" && rawSchema.trim() !== ""
              ? `${unquoteIdentifier(rawSchema.trim())}.${quoteSingleIdentifier(unquoteIdentifier(tbl))}`
              : tbl;
          };
          const hasOrderBy =
            rec["orderBy"] !== undefined ||
            rec["order"] !== undefined ||
            rec["sort"] !== undefined ||
            rec["sortBy"] !== undefined ||
            rec["orderColumn"] !== undefined ||
            rec["sortColumn"] !== undefined;
          if (typeof rec["table"] === "string" && rec["column"] === undefined) {
            const split = splitWithOuterUnwrap(rec["table"]);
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
            const split = splitWithOuterUnwrap(rec["column"]);
            if (split !== null) {
              rec["table"] = split.table;
              rec["column"] = split.column;
            }
          } else if (
            typeof rec["table"] === "string" &&
            typeof rec["column"] === "string" &&
            !hasOrderBy
          ) {
            const split = splitWithOuterUnwrap(rec["table"]);
            if (split !== null) {
              unsplitTableCandidate = buildUnsplitCand(rec["table"]);
              unsplitMissingField = "orderBy";
              rec["table"] = split.table;
              rec["orderBy"] = rec["column"];
              rec["column"] = split.column;
            }
          }
        }
        const input = WindowLagLeadSchema.parse(aliasedParams);
        const queryParams: unknown[] = [];

        const applyLagLeadSchemaShift = async (
          resolvedTableRef: string,
        ): Promise<void> => {
          const orderHasModifier = hasOrderModifier(input.orderBy);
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
              await validateColumnExists(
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
              await validateColumnExists(adapter, input.table, candidatePart);
              input.partitionBy = candidatePart;
              input.selectColumns = undefined;
            } catch {
              // keep selectColumns as-is
            }
          }
        };

        let tableCheck: { schema: string; table: string } | undefined;
        try {
          tableCheck = await validateTableExists(adapter, input.table);
        } catch (err: unknown) {
          if (
            unsplitTableCandidate !== undefined &&
            (await tryValidateTable(adapter, unsplitTableCandidate)) !==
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
            const swappedRes = await tryResolveDottedSwappedOrSchemaCol(
              adapter,
              input.table,
              input.column,
            );
            if (swappedRes) {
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
                IDENT_RE.test(cleanColSchema)
              ) {
                const schemaTableCandidate = `${cleanColSchema}.${splitTbl.table}`;
                const candCheck = await tryValidateTable(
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
              if (!resolvedDotted && splitTbl !== null) {
                const splitRes = await resolveSplitTableOrSwapped(
                  adapter,
                  splitTbl.table,
                );
                if (splitRes !== undefined) {
                  tableCheck = splitRes.tableCheck;
                  if (hasOrderModifier(input.orderBy)) {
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
            IDENT_RE.test(cleanSchemaCandidate) &&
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
                const check = await tryValidateTable(adapter, cand);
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
              ...(IDENT_RE.test(cleanSchemaCandidate)
                ? [`${cleanSchemaCandidate}.${input.column.trim()}`]
                : []),
              ...(IDENT_RE.test(cleanColSchema)
                ? [`${cleanColSchema}.${input.table.trim()}`]
                : []),
            ];
            for (const cand of candidates) {
              const check = await tryValidateTable(adapter, cand);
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
          resolvedCol = await validateColumnExists(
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
              ...(IDENT_RE.test(cleanColSchema)
                ? [`${cleanColSchema}.${input.table.trim()}`]
                : []),
              ...(IDENT_RE.test(cleanTableSchema)
                ? [`${cleanTableSchema}.${input.column.trim()}`]
                : []),
            ];
            let resolvedCandidate: string | undefined;
            for (const cand of candidates) {
              const check = await tryValidateTable(adapter, cand);
              if (check) {
                tableCheck = check;
                resolvedCandidate = cand;
                break;
              }
            }
            if (resolvedCandidate === undefined) throw colErr;
            await applyLagLeadSchemaShift(resolvedCandidate);
            resolvedCol = await validateColumnExists(
              adapter,
              input.table,
              input.column,
            );
          } else {
            throw colErr;
          }
        }

        const table = formatStatTable(input.table, tableCheck);
        const func = input.direction.toUpperCase();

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
        const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${orderByExpr})`;

        const { columnList, hint, projectedColumns } =
          await getWindowColumnList(
            adapter,
            input.table,
            input.selectColumns,
            tableCheck.table,
            resolvedCol,
            tableCheck.schema,
          );

        const col = quoteSingleIdentifier(resolvedCol);
        let funcCall = `${func}(${col}, ${input.offset})`;
        if (input.defaultValue !== undefined) {
          funcCall = `${func}(${col}, ${input.offset}, ?)`;
          queryParams.push(input.defaultValue);
        }

        const outAlias = `${input.direction}_value`;
        const internalAlias = pickSafeWindowAlias(
          `_mcp_${outAlias}_`,
          projectedColumns,
        );
        const qInternal = quoteSingleIdentifier(internalAlias);
        let sql = `SELECT ${columnList}, ${funcCall} ${overClause} as ${qInternal} FROM ${table}`;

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
        if (input.pageOffset !== undefined && input.pageOffset > 0) {
          sql += ` OFFSET ${input.pageOffset}`;
        }

        const uniqueProjectedCols = [
          ...new Set(
            (projectedColumns ?? []).filter(
              (c) => c.toLowerCase() !== outAlias.toLowerCase(),
            ),
          ),
        ];
        const qOut = quoteSingleIdentifier(outAlias);
        const finalSql =
          (projectedColumns ?? []).length > 0
            ? `SELECT ${uniqueProjectedCols
                .map((c) => {
                  const qc = quoteSingleIdentifier(c);
                  return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
                })
                .concat([
                  `CASE WHEN typeof(${qInternal}) = 'integer' AND (${qInternal} > 9007199254740991 OR ${qInternal} < -9007199254740991) THEN CAST(${qInternal} AS TEXT) ELSE ${qInternal} END AS ${qOut}`,
                ])
                .join(", ")} FROM (${sql})`
            : sql.replace(`as ${qInternal}`, `as ${outAlias}`);

        const result = await adapter.executeReadQuery(finalSql, queryParams);
        return {
          success: true,
          direction: input.direction,
          offset: input.offset,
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
