import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { validateTableExists } from "../column-validation.js";
import { getAttachedDatabaseNames } from "../admin/helpers.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  PerformanceIndexHitRateOutputSchema,
  IndexHitRateSchema,
  IndexHitRateDirectValidationSchema,
  IndexHitRateValidationSchema,
} from "../../schemas/performance.js";
import {
  checkTableExistsInSchema,
  fetchShadowTablesForSchema,
  filterHitRateStatRows,
  resolveValidatedSchemaAndTable,
  validateTableIdentifierSyntax,
} from "./indexes-helpers.js";

export {
  validateTableIdentifierSyntax,
  checkTableExistsInSchema,
  resolveValidatedSchemaAndTable,
};

function pickStrWithAlias(
  isCodeMode: boolean,
  primary: string | undefined,
  ...aliases: (string | undefined)[]
): string | undefined {
  if (isCodeMode) {
    if (primary !== undefined && unquoteIdentifier(primary).trim() !== "") {
      return primary;
    }
    const nonEmptyAlias = aliases.find(
      (a) => a !== undefined && unquoteIdentifier(a).trim() !== "",
    );
    if (nonEmptyAlias !== undefined) return nonEmptyAlias;
    return primary ?? aliases.find((a) => a !== undefined);
  }
  // [INVARIANT] In Direct MCP, preserve explicit blank canonical strings
  // instead of falling back to aliases.
  return primary ?? aliases.find((a) => a !== undefined);
}

async function resolveTableOnlyHitRateScope(
  adapter: SqliteAdapter,
  targetTableInput: string,
  isCodeMode: boolean,
): Promise<{
  statSchema: string;
  statTable: string;
  extraWhere: string;
  queryParams: unknown[];
  targetTable: string | undefined;
}> {
  const targetTable = targetTableInput;
  validateTableIdentifierSyntax(targetTable);
  try {
    const resolved = await validateTableExists(
      adapter,
      targetTable,
      isCodeMode,
    );
    const statSchema = resolved.schema !== "" ? resolved.schema : "main";
    return {
      statSchema,
      statTable: `${quoteSingleIdentifier(statSchema)}.sqlite_stat1`,
      extraWhere: ` WHERE tbl COLLATE NOCASE = ?`,
      queryParams: [resolved.table],
      targetTable,
    };
  } catch (err: unknown) {
    const rawCand = unquoteIdentifier(targetTable.trim()).trim();
    const dbNames = isCodeMode
      ? await getAttachedDatabaseNames(adapter)
      : [];
    const matchedDb = isCodeMode
      ? dbNames.find((name) => name.toLowerCase() === rawCand.toLowerCase())
      : undefined;
    if (
      isCodeMode &&
      matchedDb !== undefined &&
      !targetTable.trim().includes(".")
    ) {
      return {
        statSchema: matchedDb,
        statTable: `${quoteSingleIdentifier(matchedDb)}.sqlite_stat1`,
        extraWhere: "",
        queryParams: [],
        targetTable: undefined,
      };
    }
    if (
      rawCand !== targetTable.trim() &&
      rawCand.includes(".") &&
      !rawCand.startsWith(".")
    ) {
      const resolved = await validateTableExists(adapter, rawCand, isCodeMode);
      const statSchema = resolved.schema !== "" ? resolved.schema : "main";
      return {
        statSchema,
        statTable: `${quoteSingleIdentifier(statSchema)}.sqlite_stat1`,
        extraWhere: ` WHERE tbl COLLATE NOCASE = ?`,
        queryParams: [resolved.table],
        targetTable,
      };
    }
    throw err;
  }
}

async function resolveIndexHitRateScope(
  adapter: SqliteAdapter,
  targetSchema: string | undefined,
  targetTableInput: string | undefined,
  isCodeMode: boolean,
): Promise<{
  statSchema: string;
  statTable: string;
  extraWhere: string;
  queryParams: unknown[];
  targetTable: string | undefined;
}> {
  if (targetSchema !== undefined) {
    const resolved = await resolveValidatedSchemaAndTable(
      adapter,
      targetSchema,
      targetTableInput,
      isCodeMode,
    );
    const statSchema = resolved.validatedSchema;
    const queryParams: unknown[] = [];
    let extraWhere = "";
    if (resolved.matchedTable !== undefined) {
      extraWhere = ` WHERE tbl COLLATE NOCASE = ?`;
      queryParams.push(resolved.matchedTable);
    }
    return {
      statSchema,
      statTable: `${quoteSingleIdentifier(statSchema)}.sqlite_stat1`,
      extraWhere,
      queryParams,
      targetTable: resolved.effectiveTable,
    };
  }
  if (targetTableInput !== undefined) {
    return await resolveTableOnlyHitRateScope(
      adapter,
      targetTableInput,
      isCodeMode,
    );
  }
  return {
    statSchema: "main",
    statTable: `${quoteSingleIdentifier("main")}.sqlite_stat1`,
    extraWhere: "",
    queryParams: [],
    targetTable: undefined,
  };
}

async function querySqliteStat1HitRates(
  adapter: SqliteAdapter,
  statSchema: string,
  statTable: string,
  extraWhere: string,
  queryParams: unknown[],
  excludeSystem: boolean,
  targetTable: string | undefined,
): Promise<{ hitRates: Record<string, unknown>[]; message: string }> {
  try {
    const result = await adapter.executeReadQuery(
      `SELECT tbl as table_name, idx as index_name, stat FROM ${statTable}${extraWhere}`,
      queryParams,
    );
    const rawRows = result.rows ?? [];
    // [INVARIANT] FTS5 and R-Tree WITHOUT ROWID backing tables appear in sqlite_stat1
    // with idx = tbl rather than sqlite_autoindex_*; exclude pragma_table_list type='shadow'.
    const shadowTables =
      excludeSystem && rawRows.length > 0
        ? await fetchShadowTablesForSchema(adapter, statSchema)
        : new Set<string>();
    const filteredRows = filterHitRateStatRows(
      rawRows,
      excludeSystem,
      shadowTables,
      targetTable,
    );
    if (filteredRows.length > 0) {
      return {
        hitRates: filteredRows.map((r: Record<string, unknown>) => ({
          table: r["table_name"],
          index: r["index_name"],
          stat: r["stat"],
        })),
        message: "Index statistics retrieved from sqlite_stat1.",
      };
    }
    return {
      hitRates: [],
      message:
        targetTable !== undefined
          ? `No statistics found for table '${targetTable}'. Try running ANALYZE.`
          : "No data in sqlite_stat1. Try running ANALYZE.",
    };
  } catch (err: unknown) {
    const errMsg = (
      err instanceof Error ? err.message : String(err)
    ).toLowerCase();
    if (
      !errMsg.includes("no such table") &&
      !errMsg.includes("not found") &&
      !errMsg.includes("does not exist")
    ) {
      throw err;
    }
    return {
      hitRates: [],
      message: "sqlite_stat1 table not found. Analytics not available.",
    };
  }
}

async function handleIndexHitRate(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? IndexHitRateValidationSchema.parse(params)
      : IndexHitRateDirectValidationSchema.parse(params);

    const rawTargetTable = pickStrWithAlias(
      isCodeMode,
      input.table,
      input.tableName,
      input.tbl,
      input.name,
    );
    const targetSchema = pickStrWithAlias(
      isCodeMode,
      input.schema,
      input.database,
      input.db,
      input.alias,
    );
    const rawIncludeSys = input.includeSystemIndexes ?? input.includeSystem;
    const excludeSystem =
      input.excludeSystemIndexes ??
      input.excludeSystem ??
      (rawIncludeSys !== undefined ? !rawIncludeSys : false);

    const { statSchema, statTable, extraWhere, queryParams, targetTable } =
      await resolveIndexHitRateScope(
        adapter,
        targetSchema,
        rawTargetTable,
        isCodeMode,
      );
    const { hitRates, message } = await querySqliteStat1HitRates(
      adapter,
      statSchema,
      statTable,
      extraWhere,
      queryParams,
      excludeSystem,
      targetTable,
    );
    return { success: true, hitRates, message };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createIndexHitRateTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_index_hit_rate",
    description:
      "Retrieves index usage statistics (hit rates). Note: Requires SQLITE_ENABLE_STMT_SCANSTATUS or sqlite_stat1 table. If unsupported, returns a message.",
    group: "performance",
    inputSchema: IndexHitRateSchema,
    outputSchema: PerformanceIndexHitRateOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Index Hit Rate"),
    handler: (params: unknown, context: RequestContext) =>
      handleIndexHitRate(adapter, params, context),
  };
}
