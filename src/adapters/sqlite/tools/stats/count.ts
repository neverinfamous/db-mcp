import {
  validateColumnExists,
  validateTableExists,
  extractBareColumnName,
  formatStatTable,
  buildStatWhereClause,
} from "./helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import {
  prepareStatsCountCodeModeCandidate,
  recoverStatsCountCodeModeTableTarget,
  recoverStatsCountColumnAsSwappedSchema,
} from "./stats-count-recovery.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  StatsCountOutputSchema,
  StatsCountSchema,
  StatsCountValidationSchema,
  StatsCountCodeModeValidationSchema,
  preprocessStatsCountDirectParams,
} from "../../schemas/stats.js";

/**
 * Count rows
 */
export function createCountTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_count",
    description: "Count rows, optionally distinct values in a column.",
    group: "stats",
    inputSchema: StatsCountSchema,
    outputSchema: StatsCountOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Count Rows"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      try {
        let candidateParams: unknown = params;

        // [INVARIANT] Gate Code Mode positional, container, snake_case, and
        // argument-swapping heuristics behind context.isCodeMode === true.
        if (isCodeMode) {
          candidateParams = await prepareStatsCountCodeModeCandidate(
            adapter,
            params,
          );
        } else {
          const directPre = preprocessStatsCountDirectParams(params);
          if (
            isRecord(directPre) &&
            directPre["table"] === undefined &&
            typeof directPre["column"] === "string" &&
            directPre["column"].includes(".")
          ) {
            const split = await resolveDottedWithOptionalSchema(
              adapter,
              directPre["column"],
              directPre["schema"],
            );
            if (split !== null) {
              candidateParams = {
                ...directPre,
                table: split.table,
                column: split.column,
              };
            }
          }
        }

        const input = isCodeMode
          ? StatsCountCodeModeValidationSchema.parse(candidateParams)
          : StatsCountValidationSchema.parse(candidateParams);

        let effectiveTable = input.table;
        let normalizedInputCol = input.column;
        let tableCheck: { schema: string; table: string };
        if (input.schema !== undefined) {
          const explicitTarget = await resolveExplicitStatsSchemaTarget(
            adapter,
            input.schema,
            effectiveTable,
            normalizedInputCol,
            isCodeMode,
          );
          effectiveTable = explicitTarget.effectiveTable;
          normalizedInputCol = explicitTarget.effectiveColumn;
          tableCheck = explicitTarget.tableCheck;
        } else {
          try {
            tableCheck = await validateTableExists(
              adapter,
              effectiveTable,
              isCodeMode,
            );
          } catch (tableErr: unknown) {
            if (!isCodeMode) {
              throw tableErr;
            }
            const recovered = await recoverStatsCountCodeModeTableTarget(
              adapter,
              params,
              candidateParams,
              effectiveTable,
              normalizedInputCol,
              tableErr,
            );
            effectiveTable = recovered.effectiveTable;
            normalizedInputCol = recovered.normalizedInputCol;
            tableCheck = recovered.tableCheck;
          }
        }
        if (
          normalizedInputCol &&
          normalizedInputCol !== "*" &&
          normalizedInputCol !== "1" &&
          !/["'`\]]\s*$/.test(normalizedInputCol) &&
          extractBareColumnName(
            normalizedInputCol,
            tableCheck.table,
            tableCheck.schema,
          ) === "*"
        ) {
          normalizedInputCol = "*";
        }
        let resolvedCol: string | undefined;
        if (
          normalizedInputCol &&
          normalizedInputCol !== "*" &&
          normalizedInputCol !== "1"
        ) {
          try {
            resolvedCol = await validateColumnExists(
              adapter,
              effectiveTable,
              normalizedInputCol,
            );
          } catch (colErr: unknown) {
            if (!isCodeMode) {
              throw colErr;
            }
            const swapped = await recoverStatsCountColumnAsSwappedSchema(
              adapter,
              effectiveTable,
              normalizedInputCol,
              colErr,
            );
            effectiveTable = swapped.effectiveTable;
            tableCheck = swapped.tableCheck;
            normalizedInputCol = undefined;
          }
        }

        const table = formatStatTable(effectiveTable, tableCheck);

        if (
          input.distinct &&
          (normalizedInputCol === undefined ||
            normalizedInputCol === null ||
            normalizedInputCol === "*" ||
            normalizedInputCol === "1")
        ) {
          throw new ValidationError(
            "Distinct count requires a specific column name to be specified (cannot use *)",
            "VALIDATION_ERROR",
            {
              suggestion:
                "Provide a specific column name when distinct is true",
            },
          );
        }

        let countExpr: string;
        if (resolvedCol !== undefined) {
          const colIdentifier = quoteSingleIdentifier(resolvedCol);
          countExpr = input.distinct
            ? `COUNT(DISTINCT ${colIdentifier})`
            : `COUNT(${colIdentifier})`;
        } else if (normalizedInputCol === "1") {
          countExpr = "COUNT(1)";
        } else {
          countExpr = "COUNT(*)";
        }

        let sql = `SELECT ${countExpr} as count FROM ${table}`;
        const { whereSql: whereClauseSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            effectiveTable,
            tableCheck.table,
            input,
          );
        if (whereClauseSql !== "") {
          sql += ` WHERE ${whereClauseSql}`;
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          count: Number(result.rows?.[0]?.["count"] ?? 0),
          distinct: input.distinct,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
