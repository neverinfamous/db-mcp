import {
  validateColumnExists,
  validateTableExists,
  extractBareColumnName,
  formatStatTable,
  buildStatWhereClause,
} from "./helpers.js";
import {
  resolveDirectStatsCandidate,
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
import type { ErrorResponse } from "../../../../utils/errors/index.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  StatsCountOutputSchema,
  StatsCountSchema,
  StatsCountValidationSchema,
  StatsCountCodeModeValidationSchema,
} from "../../schemas/stats.js";

interface ResolvedCountTarget {
  effectiveTable: string;
  normalizedInputCol: string | undefined;
  tableCheck: { schema: string; table: string };
  resolvedCol: string | undefined;
  input: ReturnType<typeof StatsCountValidationSchema.parse>;
}

async function resolveCountColumnTarget(
  adapter: SqliteAdapter,
  initialTable: string,
  initialTableCheck: { schema: string; table: string },
  initialCol: string | undefined,
  isCodeMode: boolean,
): Promise<{
  effectiveTable: string;
  tableCheck: { schema: string; table: string };
  normalizedInputCol: string | undefined;
  resolvedCol: string | undefined;
}> {
  let effectiveTable = initialTable;
  let tableCheck = initialTableCheck;
  let normalizedInputCol = initialCol;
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
        isCodeMode,
      );
    } catch (colErr: unknown) {
      if (!isCodeMode) throw colErr;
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
  return { effectiveTable, tableCheck, normalizedInputCol, resolvedCol };
}

async function resolveCountTableAndColumn(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<ResolvedCountTarget> {
  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // argument-swapping heuristics behind context.isCodeMode === true.
  const candidateParams = isCodeMode
    ? await prepareStatsCountCodeModeCandidate(adapter, params)
    : await resolveDirectStatsCandidate(adapter, params, true);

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
      tableCheck = await validateTableExists(adapter, effectiveTable, isCodeMode);
    } catch (tableErr: unknown) {
      if (!isCodeMode) throw tableErr;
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

  const resolved = await resolveCountColumnTarget(
    adapter,
    effectiveTable,
    tableCheck,
    normalizedInputCol,
    isCodeMode,
  );
  return { ...resolved, input };
}

async function handleCountTool(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  try {
    const {
      effectiveTable,
      normalizedInputCol,
      tableCheck,
      resolvedCol,
      input,
    } = await resolveCountTableAndColumn(adapter, params, isCodeMode);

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
        { suggestion: "Provide a specific column name when distinct is true" },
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

    const table = formatStatTable(effectiveTable, tableCheck);
    let sql = `SELECT ${countExpr} as count FROM ${table}`;
    const { whereSql: whereClauseSql, whereParams: queryParams } =
      await buildStatWhereClause(
        adapter,
        effectiveTable,
        tableCheck.table,
        input,
        isCodeMode,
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
}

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
    handler: (params: unknown, context: RequestContext) =>
      handleCountTool(adapter, params, context),
  };
}
