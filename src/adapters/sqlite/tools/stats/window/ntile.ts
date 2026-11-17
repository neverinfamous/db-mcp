import {
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
} from "../helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../basic-count-target.js";
import { pickSafeWindowAlias, getWindowColumnList } from "./helpers.js";
import { resolveOrderOnlyWindowClauses } from "./resolution.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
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
import { isUnsetIdent } from "../../../schemas/stats/percentile-corr-coercion.js";
import {
  WindowNtileCodeModePostPreprocessSchema,
  WindowNtileCodeModeValidationSchema,
  WindowNtileSchema,
  WindowNtileValidationSchema,
  extractDirectNtileDottedContext,
  preprocessWindowNtileDirectParams,
  preprocessWindowNtileInput,
  preprocessWindowNtilePreSplit,
  splitNtileDottedRef,
  type WindowNtileInput,
} from "../../../schemas/stats/advanced.js";
import { WindowNtileOutputSchema } from "../../../schemas/native.js";

const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;

export function createWindowNtileTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_windowNtile",
    description: "Calculate ntile buckets over a partition.",
    group: "stats",
    inputSchema: WindowNtileSchema,
    outputSchema: WindowNtileOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Ntile"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const isCodeMode = context.isCodeMode === true;
        let input: WindowNtileInput;
        let unsplitTableCandidate: string | undefined;

        if (isCodeMode) {
          const pre = preprocessWindowNtilePreSplit(params);
          if (pre === INVALID_STATS_INPUT) {
            throw new ValidationError(
              "Invalid windowNtile parameters: expected plain object with valid values",
              "VALIDATION_ERROR",
            );
          }
          if (!isRecord(pre)) {
            WindowNtileCodeModeValidationSchema.parse(params);
            throw new ValidationError(
              "Invalid windowNtile parameters",
              "VALIDATION_ERROR",
            );
          }

          const rec: Record<string, unknown> = { ...pre };

          const splitOrderRefWithDb = async (
            rawVal: string,
          ): Promise<{ table: string; column: string } | null> => {
            const trimmed = rawVal.trim();
            const modMatch = ORDER_MODIFIER_RE.exec(trimmed);
            const modSuffix = modMatch?.[1];
            const baseRef = modMatch
              ? trimmed.slice(0, modMatch.index).trim()
              : trimmed;
            const dbSplit = await resolveDottedWithOptionalSchema(
              adapter,
              baseRef,
              rec["schema"],
              true,
            );
            if (dbSplit !== null) {
              return {
                table: dbSplit.table,
                column: modSuffix
                  ? `${dbSplit.column} ${modSuffix}`
                  : dbSplit.column,
              };
            }
            return splitNtileDottedRef(rawVal);
          };

          if (
            typeof rec["table"] === "string" &&
            isUnsetIdent(rec["orderBy"])
          ) {
            const split = await splitOrderRefWithDb(rec["table"]);
            if (split !== null) {
              unsplitTableCandidate = rec["table"];
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          } else if (
            typeof rec["orderBy"] === "string" &&
            !rec["orderBy"].includes(",") &&
            isUnsetIdent(rec["table"])
          ) {
            const split = await splitOrderRefWithDb(rec["orderBy"]);
            if (split !== null) {
              rec["table"] = split.table;
              rec["orderBy"] = split.column;
            }
          }

          const expanded = preprocessWindowNtileInput(rec);
          if (expanded === INVALID_STATS_INPUT) {
            throw new ValidationError(
              "Invalid windowNtile parameters: expected plain object with valid values",
              "VALIDATION_ERROR",
            );
          }
          input = WindowNtileCodeModePostPreprocessSchema.parse(expanded);
        } else {
          const directPre = preprocessWindowNtileDirectParams(params);
          if (directPre === INVALID_STATS_INPUT) {
            throw new ValidationError(
              "Invalid windowNtile parameters: expected plain object with valid values",
              "VALIDATION_ERROR",
            );
          }
          let candidateParams: unknown = directPre;
          const { hasTable, schemaHint, dottedOrderBy } =
            extractDirectNtileDottedContext(params);

          if (
            !hasTable &&
            isRecord(directPre) &&
            dottedOrderBy !== undefined &&
            !dottedOrderBy.includes(",")
          ) {
            const trimmed = dottedOrderBy.trim();
            const modMatch = ORDER_MODIFIER_RE.exec(trimmed);
            const directOrderStr =
              typeof directPre["orderBy"] === "string"
                ? directPre["orderBy"].trim()
                : "";
            const directModSuffix = ORDER_MODIFIER_RE.exec(directOrderStr)?.[1];
            const modSuffix = modMatch?.[1] ?? directModSuffix;
            const baseRef = modMatch
              ? trimmed.slice(0, modMatch.index).trim()
              : trimmed;
            const split = await resolveDottedWithOptionalSchema(
              adapter,
              baseRef,
              schemaHint,
              false,
            );
            if (split !== null) {
              candidateParams = {
                ...directPre,
                table: split.table,
                orderBy: modSuffix
                  ? `${split.column} ${modSuffix}`
                  : split.column,
              };
            }
          }

          input = WindowNtileValidationSchema.parse(candidateParams);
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
                  true,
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
          "_mcp_ntile_",
          projectedColumns,
        );
        const qInternalAlias = quoteSingleIdentifier(internalAlias);
        let sql = `SELECT ${columnList}, NTILE(${input.buckets}) ${overClause} as ${qInternalAlias} FROM ${table}`;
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
                .concat([`${qInternalAlias} AS "ntile"`])
                .join(", ")} FROM (${sql})`
            : sql.replace(`as ${qInternalAlias}`, "as ntile");

        const result = await adapter.executeReadQuery(finalSql, queryParams);
        return {
          success: true,
          buckets: input.buckets,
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
