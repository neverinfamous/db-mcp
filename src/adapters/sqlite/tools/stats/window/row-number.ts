import {
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
  resolveDottedTableAndColumn,
  validateTableExists,
} from "../helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../basic-count-target.js";
import { pickSafeWindowAlias, getWindowColumnList } from "./helpers.js";
import { resolveOrderOnlyWindowClauses } from "./resolution.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  RequestContext,
  ToolDefinition,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../schemas/stats/basic-count-direct-preprocess.js";
import {
  extractDirectRowNumberDottedContext,
  preprocessWindowRowNumberDirectParams,
} from "../../../schemas/stats/window-row-number-direct-preprocess.js";
import {
  WindowRowNumberCodeModePostPreprocessSchema,
  WindowRowNumberCodeModeValidationSchema,
  WindowRowNumberSchema,
  WindowRowNumberValidationSchema,
  preprocessWindowRowNumberInput,
  preprocessWindowRowNumberPreSplit,
  splitRowNumberDottedRef,
  type WindowRowNumberInput,
} from "../../../schemas/stats/advanced.js";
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
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const isCodeMode = context.isCodeMode === true;
        let input: WindowRowNumberInput;
        let unsplitTableCandidate: string | undefined;

        const splitOrderRefWithDb = async (
          rawVal: string,
          schemaHint: unknown,
          allowSwapped: boolean,
        ): Promise<{ table: string; column: string } | null> => {
          const trimmed = rawVal.trim();
          const modMatch =
            /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i.exec(
              trimmed,
            );
          const modSuffix = modMatch?.[1];
          const baseRef = modMatch
            ? trimmed.slice(0, modMatch.index).trim()
            : trimmed;
          const dbSplit = await resolveDottedWithOptionalSchema(
            adapter,
            baseRef,
            schemaHint,
            allowSwapped,
          );
          if (dbSplit !== null) {
            return {
              table: dbSplit.table,
              column: modSuffix
                ? `${dbSplit.column} ${modSuffix}`
                : dbSplit.column,
            };
          }
          return allowSwapped ? splitRowNumberDottedRef(rawVal) : null;
        };

        // [INVARIANT] Gate Code Mode positional, container, snake_case, and
        // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
        if (isCodeMode) {
          const pre = preprocessWindowRowNumberPreSplit(params);
          if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
            WindowRowNumberCodeModeValidationSchema.parse(params);
            throw new ValidationError(
              "Invalid windowRowNumber parameters",
              "VALIDATION_ERROR",
            );
          }

          const rec: Record<string, unknown> = { ...pre };
          const isOrderUnset =
            rec["orderBy"] === undefined ||
            rec["orderBy"] === null ||
            (typeof rec["orderBy"] === "string" &&
              rec["orderBy"].trim() === "");

          if (typeof rec["table"] === "string" && isOrderUnset) {
            const split = await splitOrderRefWithDb(
              rec["table"],
              rec["schema"],
              true,
            );
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          } else if (
            typeof rec["orderBy"] === "string" &&
            (rec["table"] === undefined ||
              rec["table"] === null ||
              (typeof rec["table"] === "string" && rec["table"].trim() === ""))
          ) {
            const split = await splitOrderRefWithDb(
              rec["orderBy"],
              rec["schema"],
              true,
            );
            if (split !== null) {
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          }

          const expanded = preprocessWindowRowNumberInput(rec);
          input = WindowRowNumberCodeModePostPreprocessSchema.parse(expanded);
        } else {
          let candidateParams: unknown = params;
          const { hasTable, schemaHint, dottedOrderBy } =
            extractDirectRowNumberDottedContext(params);

          if (
            !hasTable &&
            dottedOrderBy !== undefined &&
            !dottedOrderBy.includes(",")
          ) {
            const directPre = preprocessWindowRowNumberDirectParams(params);
            if (isRecord(directPre)) {
              const directOrderStr =
                typeof directPre["orderBy"] === "string"
                  ? directPre["orderBy"].trim()
                  : "";
              const directModMatch =
                /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i.exec(
                  directOrderStr,
                );
              const hasExplicitMod =
                /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i.test(
                  dottedOrderBy.trim(),
                );
              const split = await splitOrderRefWithDb(
                dottedOrderBy,
                schemaHint,
                false,
              );
              if (split !== null) {
                candidateParams = {
                  ...directPre,
                  table: split.table,
                  orderBy:
                    !hasExplicitMod && directModMatch?.[1] !== undefined
                      ? `${split.column} ${directModMatch[1]}`
                      : split.column,
                };
              }
            }
          }
          input = WindowRowNumberValidationSchema.parse(candidateParams);
        }

        if (input.schema !== undefined) {
          try {
            const explicitTarget = await resolveExplicitStatsSchemaTarget(
              adapter,
              input.schema,
              input.table,
              input.orderBy,
              isCodeMode,
            );
            input.table = explicitTarget.effectiveTable;
            if (explicitTarget.effectiveColumn !== undefined) {
              input.orderBy = explicitTarget.effectiveColumn;
            }
            unsplitTableCandidate = undefined;
          } catch (schemaErr: unknown) {
            if (
              isCodeMode &&
              unsplitTableCandidate !== undefined &&
              schemaErr instanceof ResourceNotFoundError &&
              schemaErr.code === "TABLE_NOT_FOUND"
            ) {
              let unsplitExists = false;
              try {
                await resolveExplicitStatsSchemaTarget(
                  adapter,
                  input.schema,
                  unsplitTableCandidate,
                  "*",
                );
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
            throw schemaErr;
          }
        } else if (isCodeMode && input.table.includes(".")) {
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
            isCodeMode,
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
