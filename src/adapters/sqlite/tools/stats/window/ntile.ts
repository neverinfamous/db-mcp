import {
  formatSafeRowCells,
  formatStatTable,
  buildStatWhereClause,
} from "../helpers.js";
import {
  resolveDottedWithOptionalSchema,
  resolveExplicitStatsSchemaTarget,
} from "../basic-count-target.js";
import { pickSafeWindowAlias, getWindowColumnList } from "./helpers.js";
import {
  prepareDirectStatsNtileCandidate,
  resolveOrderOnlyWindowClauses,
} from "./resolution.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { splitTrailingOrderByModifier } from "../../../../../utils/sql-comments.js";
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
  WindowNtileCodeModePostPreprocessSchema,
  WindowNtileCodeModeValidationSchema,
  WindowNtileSchema,
  preprocessWindowNtileInput,
  preprocessWindowNtilePreSplit,
  splitNtileDottedRef,
  type WindowNtileInput,
} from "../../../schemas/stats/advanced.js";
import { WindowNtileOutputSchema } from "../../../schemas/native.js";

async function splitNtileOrderRefWithDb(
  adapter: SqliteAdapter,
  rawVal: string,
  schemaHint: unknown,
): Promise<{ table: string; column: string } | null> {
  const trimmed = rawVal.trim();
  const modSplit = splitTrailingOrderByModifier(trimmed);
  const modSuffix =
    modSplit.modifier !== "" ? modSplit.modifier.trimStart() : undefined;
  const baseRef = modSuffix !== undefined ? modSplit.base.trim() : trimmed;
  const dbSplit = await resolveDottedWithOptionalSchema(
    adapter,
    baseRef,
    schemaHint,
    true,
  );
  if (dbSplit !== null) {
    return {
      table: dbSplit.table,
      column: modSuffix ? `${dbSplit.column} ${modSuffix}` : dbSplit.column,
    };
  }
  return splitNtileDottedRef(rawVal);
}

async function parseCodeModeNtileParams(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<{
  input: WindowNtileInput;
  unsplitTableCandidate: string | undefined;
}> {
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
  let unsplitTableCandidate: string | undefined;
  if (typeof rec["table"] === "string" && isUnsetIdent(rec["orderBy"])) {
    const split = await splitNtileOrderRefWithDb(
      adapter,
      rec["table"],
      rec["schema"],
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
    const split = await splitNtileOrderRefWithDb(
      adapter,
      rec["orderBy"],
      rec["schema"],
    );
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
  return {
    input: WindowNtileCodeModePostPreprocessSchema.parse(expanded),
    unsplitTableCandidate,
  };
}

async function resolveNtileExplicitSchema(
  adapter: SqliteAdapter,
  input: WindowNtileInput,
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

function buildNtileFinalSql(
  input: WindowNtileInput,
  table: string,
  columnList: string,
  overClause: string,
  whereSql: string,
  partitionExpr: string,
  orderByExpr: string,
  projectedColumns: string[] | undefined,
): string {
  const internalAlias = pickSafeWindowAlias("_mcp_ntile_", projectedColumns);
  const qInternalAlias = quoteSingleIdentifier(internalAlias);
  let sql = `SELECT ${columnList}, NTILE(${input.buckets}) ${overClause} as ${qInternalAlias} FROM ${table}`;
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
    return sql.replace(`as ${qInternalAlias}`, "as ntile");
  }
  const uniqueProjectedCols = [
    ...new Set(
      (projectedColumns ?? []).filter((col) => col.toLowerCase() !== "ntile"),
    ),
  ];
  const outerCols = uniqueProjectedCols
    .map((col) => {
      const qc = quoteSingleIdentifier(col);
      return `CASE WHEN typeof(${qc}) = 'integer' AND (${qc} > 9007199254740991 OR ${qc} < -9007199254740991) THEN CAST(${qc} AS TEXT) ELSE ${qc} END AS ${qc}`;
    })
    .concat([`${qInternalAlias} AS "ntile"`])
    .join(", ");
  return `SELECT ${outerCols} FROM (${sql})`;
}

async function executeWindowNtile(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  let input: WindowNtileInput;
  let unsplitTableCandidate: string | undefined;
  if (isCodeMode) {
    const parsed = await parseCodeModeNtileParams(adapter, params);
    input = parsed.input;
    unsplitTableCandidate = parsed.unsplitTableCandidate;
  } else {
    input = await prepareDirectStatsNtileCandidate(adapter, params);
  }
  unsplitTableCandidate = await resolveNtileExplicitSchema(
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

  const finalSql = buildNtileFinalSql(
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
    buckets: input.buckets,
    rowCount: result.rows?.length ?? 0,
    rows: result.rows?.map((row) => formatSafeRowCells(row)) ?? [],
    ...(hint ? { hint } : {}),
  };
}

async function handleWindowNtile(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeWindowNtile(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createWindowNtileTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_windowNtile",
    description: "Calculate ntile buckets over a partition.",
    group: "stats",
    inputSchema: WindowNtileSchema,
    outputSchema: WindowNtileOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Window Ntile"),
    handler: (params: unknown, context: RequestContext) =>
      handleWindowNtile(adapter, params, context),
  };
}
