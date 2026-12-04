import {
  formatCellValue,
  formatStatTable,
  buildStatWhereClause,
} from "./helpers.js";
import { setSafeOwnProp } from "../../../sqlite-helpers.js";
import {
  resolveSampleInputAndTarget,
  resolveSampleProjection,
} from "./sample-helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import type { ErrorResponse } from "../../../../utils/errors/index.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  StatsSampleOutputSchema,
  StatsSampleSchema,
  type StatsSampleInput,
} from "../../schemas/stats.js";
import { rowNumber } from "../../../../utils/row-accessors.js";

/** Hard cap for sample size to prevent excessive memory usage */
const MAX_SAMPLE_SIZE = 50;

function buildSeedCoefficients(seed: number | undefined): {
  seedMult: number;
  seedAdd: number;
} {
  if (seed === undefined) return { seedMult: 1103515245, seedAdd: 12345 };
  const rawSeed = BigInt(Math.trunc(seed));
  const seedNorm = Number(
    ((rawSeed % 2147483647n) + 2147483647n) % 2147483647n,
  );
  return {
    seedMult:
      1103515245 + Number((BigInt(seedNorm) * 654435747n) % 1000000007n),
    seedAdd: Number(
      (BigInt(seedNorm) * 123456789n + 987654321n) % 2147483647n,
    ),
  };
}

async function buildSampleInnerSql(
  adapter: SqliteAdapter,
  input: StatsSampleInput,
  table: string,
  columnList: string,
  whereSqlStr: string,
  countQueryParams: unknown[],
  totalRows: number,
  effectiveSize: number,
  resolvedStrataCol: string | undefined,
  rnAlias: string,
  rnBaseAlias: string,
  strataAlias: string,
): Promise<string> {
  const { seedMult, seedAdd } = buildSeedCoefficients(input.seed);
  if (input.method === "systematic") {
    const k = Math.max(1, Math.floor(totalRows / Math.max(1, effectiveSize)));
    const kBig = BigInt(k);
    const s =
      input.seed !== undefined
        ? Number(((BigInt(Math.trunc(input.seed)) % kBig) + kBig) % kBig)
        : 0;
    return `SELECT * FROM (SELECT ${columnList}, row_number() over () as ${rnAlias} FROM ${table}${whereSqlStr}) WHERE (${rnAlias} - 1 - ${s}) % ${k} = 0 LIMIT ${effectiveSize}`;
  }
  if (input.method === "bernoulli") {
    const p =
      input.fraction ??
      (input.percentage !== undefined
        ? input.percentage / 100
        : effectiveSize / Math.max(1, totalRows));
    const threshold = Math.floor(Math.min(1, Math.max(0, p)) * 1000000);
    return input.seed !== undefined
      ? `SELECT * FROM (SELECT ${columnList}, row_number() over () as ${rnAlias} FROM ${table}${whereSqlStr}) WHERE (((${rnAlias} * ${seedMult} + ${seedAdd}) % 2147483647) % 1000000) < ${threshold} LIMIT ${MAX_SAMPLE_SIZE}`
      : `SELECT * FROM (SELECT ${columnList} FROM ${table}${whereSqlStr}) WHERE (abs(random()) % 1000000) < ${threshold} LIMIT ${MAX_SAMPLE_SIZE}`;
  }
  if (input.method === "stratified") {
    const strataCol = quoteSingleIdentifier(
      resolvedStrataCol ?? input.strataColumn ?? "",
    );
    const distinctResult = await adapter.executeReadQuery(
      `SELECT COUNT(*) as num_strata FROM (SELECT DISTINCT ${strataCol} FROM ${table}${whereSqlStr})`,
      [...countQueryParams],
    );
    const numStrata = Math.max(
      1,
      rowNumber(distinctResult.rows?.[0], "num_strata", 1),
    );
    const perStratum = Math.max(1, Math.ceil(effectiveSize / numStrata));
    if (input.seed !== undefined) {
      const orderExpr = `((${rnBaseAlias} * ${seedMult} + ${seedAdd}) % 2147483647)`;
      return `SELECT * FROM (
              SELECT *, row_number() over (PARTITION BY ${strataAlias} ORDER BY ${orderExpr}) as ${rnAlias}
              FROM (
                SELECT ${columnList}, ${strataCol} as ${strataAlias}, row_number() over () as ${rnBaseAlias}
                FROM ${table}${whereSqlStr}
              )
            ) WHERE ${rnAlias} <= ${perStratum} ORDER BY ${rnAlias}, ${strataAlias} LIMIT ${effectiveSize}`;
    }
    return `SELECT * FROM (
              SELECT ${columnList}, row_number() over (PARTITION BY ${strataCol} ORDER BY RANDOM()) as ${rnAlias}
              FROM ${table}${whereSqlStr}
            ) WHERE ${rnAlias} <= ${perStratum} ORDER BY ${rnAlias} LIMIT ${effectiveSize}`;
  }
  return input.seed !== undefined
    ? `SELECT * FROM (SELECT ${columnList}, row_number() over () as ${rnAlias} FROM ${table}${whereSqlStr}) ORDER BY ((${rnAlias} * ${seedMult} + ${seedAdd}) % 2147483647) LIMIT ${effectiveSize}`
    : `SELECT ${columnList} FROM ${table}${whereSqlStr} ORDER BY RANDOM() LIMIT ${effectiveSize}`;
}

function buildSampleResponse(
  input: StatsSampleInput,
  outputTableName: string,
  totalRows: number,
  rows: Record<string, unknown>[],
  resolvedStrataCol: string | undefined,
  hint: string | undefined,
): Record<string, unknown> {
  const response: Record<string, unknown> = {
    success: true,
    table: outputTableName,
    method: input.method,
    sampleSize: rows.length,
    totalRows,
    rows,
  };
  if (input.fraction !== undefined) response["fraction"] = input.fraction;
  if (input.percentage !== undefined) response["percentage"] = input.percentage;
  if (input.strataColumn !== undefined) {
    response["strataColumn"] = resolvedStrataCol ?? input.strataColumn;
  }
  if (input.seed !== undefined) response["seed"] = input.seed;
  if (hint !== undefined) response["hint"] = hint;
  return response;
}

function computeRequestedSampleSize(
  input: StatsSampleInput,
  totalRows: number,
  initialHint: string | undefined,
): { effectiveSize: number; hint: string | undefined } {
  let requestedSize: number;
  if (input.fraction !== undefined) {
    requestedSize = Math.max(1, Math.round(totalRows * input.fraction));
  } else if (input.percentage !== undefined) {
    requestedSize = Math.max(
      1,
      Math.round(totalRows * (input.percentage / 100)),
    );
  } else {
    requestedSize = input.sampleSize ?? 20;
  }
  const effectiveSize = Math.min(requestedSize, MAX_SAMPLE_SIZE);
  let hint = initialHint;
  if (requestedSize > MAX_SAMPLE_SIZE) {
    const capHint = `Requested sample size ${requestedSize} was capped at maximum allowed limit of ${MAX_SAMPLE_SIZE}.`;
    hint = hint !== undefined ? `${hint} ${capHint}` : capHint;
  }
  return { effectiveSize, hint };
}

function createSampleAliasPicker(
  projectedCols: string[],
  resolvedStrataCol: string | undefined,
): (base: string) => string {
  const usedColsLower = new Set(
    projectedCols
      .map((c) => c.toLowerCase())
      .concat(
        resolvedStrataCol !== undefined ? [resolvedStrataCol.toLowerCase()] : [],
      ),
  );
  return (base: string): string => {
    let candidate = base;
    let suffix = 2;
    while (usedColsLower.has(candidate.toLowerCase())) {
      candidate = `${base}${suffix++}`;
    }
    usedColsLower.add(candidate.toLowerCase());
    return candidate;
  };
}

async function fetchSampleTotalRows(
  adapter: SqliteAdapter,
  input: StatsSampleInput,
  table: string,
  tableCheckTable: string,
  isCodeMode: boolean,
): Promise<{
  totalRows: number;
  whereSqlStr: string;
  countQueryParams: unknown[];
}> {
  const countQueryParams: unknown[] = [];
  let countSql = `SELECT COUNT(*) as total FROM ${table}`;
  let whereSqlStr = "";
  if (input.conditions || input.whereClause) {
    const { whereSql, whereParams } = await buildStatWhereClause(
      adapter,
      input.table,
      tableCheckTable,
      input,
      isCodeMode,
    );
    if (whereSql !== "") {
      whereSqlStr = ` WHERE ${whereSql}`;
      countSql += whereSqlStr;
      countQueryParams.push(...whereParams);
    }
  }
  const countResult = await adapter.executeReadQuery(countSql, countQueryParams);
  return {
    totalRows: rowNumber(countResult.rows?.[0], "total", 0),
    whereSqlStr,
    countQueryParams,
  };
}

async function runSampleSqlAndFormat(
  adapter: SqliteAdapter,
  innerSql: string,
  projectedCols: string[],
  hasWildcard: boolean,
  countQueryParams: unknown[],
  rnAlias: string,
  rnBaseAlias: string,
  strataAlias: string,
): Promise<Record<string, unknown>[]> {
  const uniqueProjectedCols = [...new Set(projectedCols)];
  const sql =
    !hasWildcard && uniqueProjectedCols.length > 0
      ? `SELECT ${uniqueProjectedCols
          .map((col) => {
            const qc = quoteSingleIdentifier(col);
            return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
          })
          .join(", ")} FROM (${innerSql})`
      : innerSql;

  const result = await adapter.executeReadQuery(sql, [...countQueryParams]);
  return (
    result.rows?.map((row) => {
      const formattedRow: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(row)) {
        if (key === rnAlias || key === rnBaseAlias || key === strataAlias) {
          continue;
        }
        setSafeOwnProp(formattedRow, key, formatCellValue(val));
      }
      return formattedRow;
    }) ?? []
  );
}

async function executeNonEmptySampleQuery(
  adapter: SqliteAdapter,
  input: StatsSampleInput,
  table: string,
  columnList: string,
  projectedCols: string[],
  hasWildcard: boolean,
  outputTableName: string,
  resolvedStrataCol: string | undefined,
  whereSqlStr: string,
  countQueryParams: unknown[],
  totalRows: number,
  effectiveSize: number,
  hint: string | undefined,
): Promise<Record<string, unknown>> {
  const pickSafeAlias = createSampleAliasPicker(
    projectedCols,
    resolvedStrataCol,
  );
  const rnAlias = pickSafeAlias("_mcp_rn_");
  const rnBaseAlias = pickSafeAlias("_mcp_rn_base_");
  const strataAlias = pickSafeAlias("_mcp_strata_");

  const innerSql = await buildSampleInnerSql(
    adapter,
    input,
    table,
    columnList,
    whereSqlStr,
    countQueryParams,
    totalRows,
    effectiveSize,
    resolvedStrataCol,
    rnAlias,
    rnBaseAlias,
    strataAlias,
  );

  const rows = await runSampleSqlAndFormat(
    adapter,
    innerSql,
    projectedCols,
    hasWildcard,
    countQueryParams,
    rnAlias,
    rnBaseAlias,
    strataAlias,
  );

  return buildSampleResponse(
    input,
    outputTableName,
    totalRows,
    rows,
    resolvedStrataCol,
    hint,
  );
}

async function executeSampleToolQuery(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const resolvedSample = await resolveSampleInputAndTarget(
    adapter,
    params,
    isCodeMode,
  );
  const { input, tableCheck, resolvedStrataCol } = resolvedSample;
  const table = formatStatTable(input.table, tableCheck);
  const projection = await resolveSampleProjection(
    adapter,
    input,
    tableCheck,
    resolvedSample.outputTableName,
    resolvedStrataCol,
    isCodeMode,
  );
  const { columnList, projectedCols, hasWildcard, outputTableName } = projection;

  const { totalRows, whereSqlStr, countQueryParams } =
    await fetchSampleTotalRows(
      adapter,
      input,
      table,
      tableCheck.table,
      isCodeMode,
    );

  const { effectiveSize, hint } = computeRequestedSampleSize(
    input,
    totalRows,
    projection.hint,
  );
  if (totalRows === 0) {
    return buildSampleResponse(
      input,
      outputTableName,
      0,
      [],
      resolvedStrataCol,
      hint,
    );
  }

  return executeNonEmptySampleQuery(
    adapter,
    input,
    table,
    columnList,
    projectedCols,
    hasWildcard,
    outputTableName,
    resolvedStrataCol,
    whereSqlStr,
    countQueryParams,
    totalRows,
    effectiveSize,
    hint,
  );
}

async function handleSampleTool(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeSampleToolQuery(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Random sample
 */
export function createSampleTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_sample",
    description:
      "Get a random sample of rows for exploratory analysis. Uses ORDER BY RANDOM() which is O(N) — may be slow on very large tables (>1M rows).",
    group: "stats",
    inputSchema: StatsSampleSchema,
    outputSchema: StatsSampleOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Random Sample"),
    handler: (params: unknown, context: RequestContext) =>
      handleSampleTool(adapter, params, context),
  };
}
