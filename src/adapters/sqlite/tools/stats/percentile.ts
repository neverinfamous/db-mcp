import {
  validateColumnExists,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
} from "./helpers.js";
import {
  assertDynamicNumericColumn,
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "./basic-count-target.js";
import {
  preparePercentileCodeModeCandidate,
  recoverPercentileCodeModeTableTarget,
} from "./percentile-recovery.js";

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
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { rowNumber } from "../../../../utils/row-accessors.js";
import {
  StatsPercentileOutputSchema,
  PercentileSchema,
  PercentileValidationSchema,
  PercentileCodeModeValidationSchema,
  preprocessPercentileDirectBase,
} from "../../schemas/stats.js";

interface ResolvedPercentileTarget {
  effectiveTable: string;
  effectiveColumn: string;
  tableCheck: { schema: string; table: string };
  resolvedCol: string;
  input: ReturnType<typeof PercentileValidationSchema.parse>;
}

async function resolvePercentileSchemaTarget(
  adapter: SqliteAdapter,
  schema: string,
  effectiveTable: string,
  effectiveColumn: string,
  isCodeMode: boolean,
  unsplitTableOrColumnInput: string | undefined,
): Promise<{
  effectiveTable: string;
  effectiveColumn: string;
  tableCheck: { schema: string; table: string };
}> {
  try {
    const explicitTarget = await resolveExplicitStatsSchemaTarget(
      adapter,
      schema,
      effectiveTable,
      effectiveColumn,
      isCodeMode,
    );
    return {
      effectiveTable: explicitTarget.effectiveTable,
      effectiveColumn: explicitTarget.effectiveColumn ?? effectiveColumn,
      tableCheck: explicitTarget.tableCheck,
    };
  } catch (schemaErr: unknown) {
    if (
      isCodeMode &&
      unsplitTableOrColumnInput !== undefined &&
      schemaErr instanceof ResourceNotFoundError &&
      schemaErr.code === "TABLE_NOT_FOUND"
    ) {
      let unsplitExists = false;
      try {
        await resolveExplicitStatsSchemaTarget(
          adapter,
          schema,
          unsplitTableOrColumnInput,
          "*",
          true,
        );
        unsplitExists = true;
      } catch {
        // ignore
      }
      if (unsplitExists) {
        throw new ValidationError(
          "column: Invalid input: expected string, received undefined",
        );
      }
    }
    throw schemaErr;
  }
}

async function preparePercentileCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<{
  input: ReturnType<typeof PercentileValidationSchema.parse>;
  unsplitTableOrColumnInput: string | undefined;
}> {
  let unsplitTableOrColumnInput: string | undefined;
  let candidateParams: unknown = params;

  // [INVARIANT] Gate Code Mode positional, container, snake_case, and
  // table-splitting/argument-swapping heuristics behind context.isCodeMode === true.
  if (isCodeMode) {
    const prepared = await preparePercentileCodeModeCandidate(adapter, params);
    candidateParams = prepared.candidateParams;
    unsplitTableOrColumnInput = prepared.unsplitTableOrColumnInput;
  } else {
    const directPre = preprocessPercentileDirectBase(params);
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
        false,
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
    ? PercentileCodeModeValidationSchema.parse(candidateParams)
    : PercentileValidationSchema.parse(candidateParams);
  return { input, unsplitTableOrColumnInput };
}

async function resolvePercentileTarget(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<ResolvedPercentileTarget> {
  const { input, unsplitTableOrColumnInput } =
    await preparePercentileCandidate(adapter, params, isCodeMode);

  let effectiveTable = input.table;
  let effectiveColumn = input.column;
  let tableCheck: { schema: string; table: string };
  if (input.schema !== undefined) {
    const resolved = await resolvePercentileSchemaTarget(
      adapter,
      input.schema,
      effectiveTable,
      effectiveColumn,
      isCodeMode,
      unsplitTableOrColumnInput,
    );
    effectiveTable = resolved.effectiveTable;
    effectiveColumn = resolved.effectiveColumn;
    tableCheck = resolved.tableCheck;
  } else {
    try {
      tableCheck = await validateTableExists(adapter, effectiveTable, isCodeMode);
    } catch (tableErr: unknown) {
      if (!isCodeMode) throw tableErr;
      const recovered = await recoverPercentileCodeModeTableTarget(
        adapter,
        effectiveTable,
        effectiveColumn,
        unsplitTableOrColumnInput,
        tableErr,
      );
      effectiveTable = recovered.effectiveTable;
      effectiveColumn = recovered.effectiveColumn;
      tableCheck = recovered.tableCheck;
    }
  }

  const resolvedCol = await validateColumnExists(
    adapter,
    effectiveTable,
    effectiveColumn,
    isCodeMode,
  );
  await validateNumericColumn(
    adapter,
    effectiveTable,
    effectiveColumn,
    isCodeMode,
  );

  return {
    effectiveTable,
    effectiveColumn,
    tableCheck,
    resolvedCol,
    input,
  };
}

async function computePercentileValues(
  adapter: SqliteAdapter,
  table: string,
  column: string,
  whereSql: string,
  queryParams: unknown[],
  count: number,
  requestedPercentiles: number[],
): Promise<{ percentile: number; value: number | null }[]> {
  if (requestedPercentiles.length === 0) return [];
  const targetRns: number[] = [];
  const uniqueRnSet = new Set<number>();
  for (const p of requestedPercentiles) {
    const index = Math.ceil((p / 100) * count) - 1;
    const rn = Math.max(0, Math.min(index, count - 1)) + 1;
    targetRns.push(rn);
    uniqueRnSet.add(rn);
  }

  const uniqueRns = Array.from(uniqueRnSet);
  const placeholders = uniqueRns.map(() => "?").join(", ");
  const whereExtra = whereSql !== "" ? ` AND (${whereSql})` : "";
  const cteSql = `WITH _mcp_ranked_pct AS (SELECT ${column} AS val, ROW_NUMBER() OVER (ORDER BY ${column}) AS rn FROM ${table} WHERE ${column} IS NOT NULL AND typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999${whereExtra}) SELECT rn, val FROM _mcp_ranked_pct WHERE rn IN (${placeholders})`;

  const pResult = await adapter.executeReadQuery(cteSql, [
    ...queryParams,
    ...uniqueRns,
  ]);
  const valByRn = new Map<number, unknown>();
  for (const row of pResult.rows ?? []) {
    valByRn.set(Number(row["rn"]), row["val"]);
  }

  const percentiles: { percentile: number; value: number | null }[] = [];
  for (let i = 0; i < requestedPercentiles.length; i++) {
    const p = requestedPercentiles[i];
    const rn = targetRns[i];
    if (p === undefined || rn === undefined) continue;
    const rawVal = valByRn.get(rn);
    let finalVal: number | null = null;
    if (rawVal !== null && rawVal !== undefined) {
      const numVal = Number(rawVal);
      if (Number.isFinite(numVal)) {
        finalVal = numVal === 0 ? 0 : numVal;
      }
    }
    percentiles.push({ percentile: p === 0 ? 0 : p, value: finalVal });
  }
  return percentiles;
}

async function executePercentileQuery(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const {
    effectiveTable,
    effectiveColumn,
    tableCheck,
    resolvedCol,
    input,
  } = await resolvePercentileTarget(adapter, params, isCodeMode);

  const table = formatStatTable(effectiveTable, tableCheck);
  const column = quoteSingleIdentifier(resolvedCol);
  const { whereSql, whereParams: queryParams } = await buildStatWhereClause(
    adapter,
    effectiveTable,
    tableCheck.table,
    input,
    isCodeMode,
  );

  let countSql = `SELECT
          COUNT(CASE WHEN typeof(${column}) IN ('integer', 'real') AND ${column} > -9e999 AND ${column} < 9e999 THEN ${column} END) as count,
          COUNT(CASE WHEN typeof(${column}) IN ('text', 'blob') THEN 1 END) as nonnum_count
        FROM ${table}`;
  if (whereSql !== "") {
    countSql += ` WHERE ${whereSql}`;
  }

  const countResult = await adapter.executeReadQuery(countSql, queryParams);
  const count = rowNumber(countResult.rows?.[0], "count", 0);
  const nonnumCount = rowNumber(countResult.rows?.[0], "nonnum_count", 0);

  if (count === 0) {
    await assertDynamicNumericColumn(
      adapter,
      effectiveTable,
      tableCheck,
      resolvedCol,
      effectiveColumn,
      table,
      column,
      whereSql,
      nonnumCount,
    );
    return {
      success: true,
      column: resolvedCol,
      count: 0,
      percentiles: input.percentiles.map((p) => ({
        percentile: p === 0 ? 0 : p,
        value: null,
      })),
    };
  }

  const percentiles = await computePercentileValues(
    adapter,
    table,
    column,
    whereSql,
    queryParams,
    count,
    input.percentiles,
  );
  return { success: true, column: resolvedCol, count, percentiles };
}

async function handlePercentileTool(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executePercentileQuery(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Percentiles
 */
export function createPercentileTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_percentile",
    description:
      "Calculate percentiles (median, quartiles, etc.) for a column.",
    group: "stats",
    inputSchema: PercentileSchema,
    outputSchema: StatsPercentileOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Percentile"),
    handler: (params: unknown, context: RequestContext) =>
      handlePercentileTool(adapter, params, context),
  };
}
