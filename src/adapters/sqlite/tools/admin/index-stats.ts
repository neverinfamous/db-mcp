/**
 * Index Statistics Tool
 *
 * Detailed statistics and column metadata for SQLite database indexes.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import {
  isSpatialiteSystemIndex,
  isSpatialiteSystemTable,
} from "../core/index.js";
import {
  IndexStatsCodeModeValidationSchema,
  IndexStatsOutputSchema,
  IndexStatsSchema,
  IndexStatsValidationSchema,
} from "../../schemas/admin.js";
import { resolveIndexStatsTarget } from "./index-stats-target.js";
import {
  appendAutoIndexes,
  collectIndexColumnsMap,
  collectIndexMetadataMap,
  toIndexKey,
} from "./index-stats-helpers.js";

async function fetchBaseIndexRows(
  adapter: SqliteAdapter,
  schemas: string[],
  tableNameStr: string | undefined,
): Promise<Record<string, unknown>[]> {
  const queryParams: unknown[] = [];
  let sql: string;
  if (tableNameStr !== undefined) {
    const sch = schemas[0] ?? "";
    const master =
      sch.toLowerCase() === "temp" ? "sqlite_temp_master" : "sqlite_master";
    sql = `SELECT '${sch.replace(/'/g, "''")}' as schema, name, tbl_name as "table", sql FROM ${quoteSingleIdentifier(sch)}.${master} WHERE type = 'index' AND "tbl_name" = ? COLLATE NOCASE ORDER BY tbl_name, name`;
    queryParams.push(tableNameStr);
  } else {
    const queries = schemas.map((sch) => {
      const master =
        sch.toLowerCase() === "temp" ? "sqlite_temp_master" : "sqlite_master";
      return `SELECT '${sch.replace(/'/g, "''")}' as schema, name, tbl_name as "table", sql FROM ${quoteSingleIdentifier(sch)}.${master} WHERE type = 'index'`;
    });
    sql = `SELECT schema, name, "table", sql FROM (${queries.join(" UNION ALL ")}) ORDER BY "table", name`;
  }
  const result = await adapter.executeQuery(sql, queryParams);
  return [...(result.rows ?? [])];
}

async function handleIndexStats(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  try {
    // [INVARIANT] Gate Code Mode container/swapping/snake_case/coercion heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    const input = isCodeMode
      ? IndexStatsCodeModeValidationSchema.parse(params)
      : IndexStatsValidationSchema.parse(params);
    const targetTable =
      input.table ?? input.tableName ?? input.tbl ?? input.target ?? input.name;
    const targetSchema =
      input.schema ?? input.database ?? input.db ?? input.alias;

    const { schemas, tableNameStr } = await resolveIndexStatsTarget(
      adapter,
      targetTable,
      targetSchema,
      isCodeMode,
    );

    const rawIndexes = await fetchBaseIndexRows(adapter, schemas, tableNameStr);
    if (!input.excludeSystemIndexes) {
      await appendAutoIndexes(adapter, schemas, tableNameStr, rawIndexes);
    }

    // Filter out system indexes first to avoid unnecessary queries
    const validIndexes = rawIndexes.filter((row) => {
      const indexName = rowString(row, "name");
      const rowTable = rowString(row, "table");
      return !(
        input.excludeSystemIndexes &&
        (isSpatialiteSystemIndex(indexName) ||
          isSpatialiteSystemTable(rowTable) ||
          indexName.toLowerCase().startsWith("sqlite_autoindex_") ||
          (tableNameStr === undefined &&
            rowTable.toLowerCase().startsWith("_mcp_")))
      );
    });

    const columnsByIndex = await collectIndexColumnsMap(adapter, validIndexes);
    const indexMetadata = await collectIndexMetadataMap(adapter, validIndexes);

    const indexes = validIndexes.map((row) => {
      const indexName = rowString(row, "name");
      const tableName = rowString(row, "table");
      const schemaName = rowString(row, "schema");
      const key = toIndexKey(schemaName, indexName);
      const meta = indexMetadata.get(key) ?? {
        unique: false,
        partial: false,
      };
      return {
        schema: schemaName,
        name: indexName,
        table: tableName,
        unique: meta.unique,
        partial: meta.partial,
        columns: (columnsByIndex.get(key) ?? []).sort(
          (a, b) => a.seqno - b.seqno,
        ),
      };
    });

    return { success: true, indexes };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Get index statistics
 */
export function createIndexStatsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_index_stats",
    description: "Get detailed statistics for database indexes.",
    group: "admin",
    inputSchema: IndexStatsSchema,
    outputSchema: IndexStatsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Index Statistics"),
    handler: (params: unknown, context: RequestContext): Promise<unknown> =>
      handleIndexStats(adapter, params, context),
  };
}
