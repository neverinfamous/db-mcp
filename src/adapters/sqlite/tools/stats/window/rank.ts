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
import {
  prepareDirectStatsRankCandidate,
  resolveOrderOnlyWindowClauses,
} from "./resolution.js";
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
  type ErrorResponse,
} from "../../../../../utils/errors/index.js";
import { isRecord } from "../../../../../utils/type-guards.js";
import { INVALID_STATS_INPUT } from "../../../schemas/stats/basic-count-direct-preprocess.js";
import { isUnsetIdent } from "../../../schemas/stats/percentile-corr-coercion.js";
import {
  WindowRankCodeModePostPreprocessSchema,
  WindowRankCodeModeValidationSchema,
  WindowRankSchema,
  preprocessWindowRankInput,
  preprocessWindowRankPreSplit,
  splitRowNumberDottedRef,
  type WindowRankInput,
} from "../../../schemas/stats/advanced.js";
import { WindowRankOutputSchema } from "../../../schemas/native.js";

const ORDER_MODIFIER_RE =
  /\s+((?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST)))\s*$/i;

async function splitRankOrderRefWithDb(
  adapter: SqliteAdapter,
  rawVal: string,
  schemaHint: unknown,
  allowSwapped: boolean,
): Promise<{ table: string; column: string } | null> {
  const trimmed = rawVal.trim();
  const modMatch = ORDER_MODIFIER_RE.exec(trimmed);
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
      column: modSuffix ? `${dbSplit.column} ${modSuffix}` : dbSplit.column,
    };
  }
  return allowSwapped ? splitRowNumberDottedRef(rawVal) : null;
}

async function parseCodeModeRankParams(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  input: WindowRankInput;
  unsplitTableCandidate: string | undefined;
}> {
  const pre = preprocessWindowRankPreSplit(params);
  if (pre === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid windowRank parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  if (!isRecord(pre)) {
    WindowRankCodeModeValidationSchema.parse(params);
    throw new ValidationError(
      "Invalid windowRank parameters",
      "VALIDATION_ERROR",
    );
  }

  const rec: Record<string, unknown> = { ...pre };
  let unsplitTableCandidate: string | undefined;
  if (typeof rec["table"] === "string" && isUnsetIdent(rec["orderBy"])) {
    const split = await splitRankOrderRefWithDb(
      adapter,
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
    !rec["orderBy"].includes(",") &&
    isUnsetIdent(rec["table"])
  ) {
    const split = await splitRankOrderRefWithDb(
      adapter,
      rec["orderBy"],
      rec["schema"],
      true,
    );
    if (split !== null) {
      rec["table"] = split.table;
      rec["orderBy"] = split.column;
    }
  }

  const expanded = preprocessWindowRankInput(rec);
  if (expanded === INVALID_STATS_INPUT) {
    throw new ValidationError(
      "Invalid windowRank parameters: expected plain object with valid values",
      "VALIDATION_ERROR",
    );
  }
  return {
    input: WindowRankCodeModePostPreprocessSchema.parse(expanded),
    unsplitTableCandidate,
  };
}

async function resolveRankExplicitSchema(
  adapter: SqliteAdapter,
  input: WindowRankInput,
  unsplitTableCandidate: string | undefined,
  isCodeMode: boolean,
): Promise<string | undefined> {
  if (input.schema === undefined) return unsplitTableCandidate;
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
    return undefined;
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

function buildRankFinalSql(
  input: WindowRankInput,
  table: string,
  columnList: string,
  overClause: string,
  whereSql: string,
  partitionExpr: string,
  orderByExpr: string,
  projectedColumns: string[] | undefined,
): string {
  const rankFunc = input.rankType.toUpperCase();
  const internalAlias = pickSafeWindowAlias(
    `_mcp_${input.rankType}_`,
    projectedColumns,
  );
  const qInternalAlias = quoteSingleIdentifier(internalAlias);
  let sql = `SELECT ${columnList}, ${rankFunc}() ${overClause} as ${qInternalAlias} FROM ${table}`;
  if (whereSql !== "") sql += ` WHERE ${whereSql}`;
  const outerOrderBy = partitionExpr
    ? `ORDER BY ${partitionExpr}, ${orderByExpr}`
    : `ORDER BY ${orderByExpr}`;
  sql += ` ${outerOrderBy}`;
  if (input.limit) sql += ` LIMIT ${input.limit}`;
  if (input.offset !== undefined && input.offset > 0) {
    sql += ` OFFSET ${input.offset}`;
  }

  if ((projectedColumns ?? []).length === 0) {
    return sql.replace(`as ${qInternalAlias}`, `as ${input.rankType}`);
  }
  const uniqueProjectedCols = [
    ...new Set(
      (projectedColumns ?? []).filter(
        (col) => col.toLowerCase() !== input.rankType.toLowerCase(),
      ),
    ),
  ];
  const outerCols = uniqueProjectedCols
    .map((col) => {
      const qc = quoteSingleIdentifier(col);
      return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
    })
    .concat([`${qInternalAlias} AS ${quoteSingleIdentifier(input.rankType)}`])
    .join(", ");
  return `SELECT ${outerCols} FROM (${sql})`;
}

async function executeWindowRank(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  let input: WindowRankInput;
  let unsplitTableCandidate: string | undefined;
  if (isCodeMode) {
    const parsed = await parseCodeModeRankParams(adapter, params);
    input = parsed.input;
    unsplitTableCandidate = parsed.unsplitTableCandidate;
  } else {
    input = await prepareDirectStatsRankCandidate(adapter, params);
  }
  unsplitTableCandidate = await resolveRankExplicitSchema(
    adapter,
    input,
    unsplitTableCandidate,
    isCodeMode,
  );

  const { tableCheck, orderByExpr, partitionExpr } =
    await resolveOrderOnlyWindowClauses(
      adapter,
      input,
      unsplitTableCandidate,
      isCodeMode,
    );

  const table = formatStatTable(input.table, tableCheck);
  const partitionSql = partitionExpr ? `PARTITION BY ${partitionExpr}` : "";
  const overClause = `OVER (${partitionSql ? partitionSql + " " : ""}ORDER BY ${orderByExpr})`;
  const { columnList, hint, projectedColumns } = await getWindowColumnList(
    adapter,
    input.table,
    input.selectColumns,
    tableCheck.table,
    undefined,
    tableCheck.schema,
    isCodeMode,
  );

  const queryParams: unknown[] = [];
  const { whereSql, whereParams } = await buildStatWhereClause(
    adapter,
    input.table,
    tableCheck.table,
    input,
    isCodeMode,
  );
  if (whereSql !== "") queryParams.push(...whereParams);

  const finalSql = buildRankFinalSql(
    input,
    table,
    columnList,
    overClause,
    whereSql,
    partitionExpr,
    orderByExpr,
    projectedColumns,
  );
  const result = await adapter.executeReadQuery(finalSql, queryParams);
  return {
    success: true,
    rankType: input.rankType,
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
}

async function handleWindowRank(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeWindowRank(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createWindowRankTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_windowRank",
    description:
      "Calculate window ranking functions (rank, dense_rank, percent_rank, cume_dist) over a partition.",
    group: "stats",
    inputSchema: WindowRankSchema,
    outputSchema: WindowRankOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Rank"),
    handler: (params: unknown, context: RequestContext) =>
      handleWindowRank(adapter, params, context),
  };
}
