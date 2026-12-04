/**
 * Get Indexes Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  GetIndexesSchema,
  GetIndexesValidationSchema,
  GetIndexesCodeModeValidationSchema,
  GetIndexesOutputSchema,
} from "../../schemas/schema.js";
import {
  isSpatialiteSystemIndex,
  isSpatialiteSystemTable,
  collectShadowTablesInSchema,
  validateTargetIdentifier,
  getDatabaseSchemas,
  resolveExplicitSchema,
  resolveScopedTableRef,
} from "./system-filters.js";
import {
  isUniqueIndexSql,
  isPartialIndexSql,
} from "../introspection/diagnostics/helpers.js";
import { rowString, rowStringOrNull } from "../../../../utils/row-accessors.js";
import { resolveSwappedSchemaAndTable } from "./constraints-helpers.js";

interface RawIndexItem {
  schemaName: string;
  entry: {
    name: string;
    table: string;
    unique: boolean;
    partial?: boolean;
    sql: string;
  };
}

async function resolveGetIndexesScope(
  adapter: SqliteAdapter,
  schemaInput: string | undefined,
  tableInput: string | undefined,
  isCodeMode: boolean,
): Promise<{ schemaPrefix: string | null; actualTableName: string | undefined }> {
  let schemaPrefix: string | null = null;
  let actualTableName: string | undefined = undefined;

  if (schemaInput !== undefined) {
    if (isCodeMode && tableInput !== undefined) {
      const swapped = await resolveSwappedSchemaAndTable(
        adapter,
        schemaInput,
        tableInput,
      );
      schemaPrefix = swapped.resolvedInputSchema;
      tableInput = swapped.tableInput;
    } else {
      schemaPrefix = await resolveExplicitSchema(adapter, schemaInput);
    }
  }

  if (tableInput !== undefined) {
    try {
      validateTargetIdentifier(tableInput, "Table");
    } catch (err: unknown) {
      const errorMsg =
        err instanceof Error
          ? err.message
          : `Invalid table name '${tableInput.length > 50 ? tableInput.substring(0, 50) + "..." : tableInput}': must be a non-empty string without null bytes`;
      throw new ValidationError(errorMsg);
    }

    try {
      const resolved = await resolveScopedTableRef(
        adapter,
        tableInput,
        schemaPrefix,
        isCodeMode,
      );
      schemaPrefix = resolved.schema;
      actualTableName = resolved.table;
    } catch (error: unknown) {
      if (
        !isCodeMode ||
        !(error instanceof ResourceNotFoundError) ||
        schemaPrefix !== null ||
        parseTableReference(tableInput).schema !== undefined
      ) {
        throw error;
      }
      const cleanTarget = unquoteIdentifier(tableInput.trim()).trim();
      const schemas = await getDatabaseSchemas(adapter);
      const matchedDb = schemas.find(
        (s) => s.toLowerCase() === cleanTarget.toLowerCase(),
      );
      if (matchedDb === undefined) throw error;
      schemaPrefix = matchedDb;
      actualTableName = undefined;
    }
  }

  return { schemaPrefix, actualTableName };
}

function parseRawIndexEntries(rows: Record<string, unknown>[]): RawIndexItem[] {
  const rawEntries: RawIndexItem[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const schemaName = rowString(row, "schema_name");
    const idxSql = rowStringOrNull(row, "sql");
    const name = rowString(row, "name");
    const table = rowString(row, "tbl_name");

    const key = `${schemaName}|${name}|${table}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const unique =
      name.startsWith("sqlite_autoindex_") ||
      (idxSql !== null && idxSql !== "" && isUniqueIndexSql(idxSql));
    const partial =
      idxSql !== null && idxSql !== "" ? isPartialIndexSql(idxSql) : false;

    rawEntries.push({
      schemaName,
      entry: { name, table, unique, partial, sql: idxSql ?? "" },
    });
  }
  return rawEntries;
}

async function excludeSystemIndexEntries(
  adapter: SqliteAdapter,
  rawEntries: RawIndexItem[],
  actualTableName: string | undefined,
): Promise<RawIndexItem[]> {
  if (rawEntries.length === 0) return rawEntries;
  const uniqueSchemas = [...new Set(rawEntries.map((item) => item.schemaName))];
  const shadowPairs = await Promise.all(
    uniqueSchemas.map(async (schemaName) => [
      schemaName.toLowerCase(),
      await collectShadowTablesInSchema(adapter, schemaName),
    ] as const),
  );
  const shadowBySchema = new Map<string, Set<string>>(shadowPairs);

  return rawEntries.filter(
    (item) =>
      !isSpatialiteSystemIndex(item.entry.name) &&
      !isSpatialiteSystemTable(item.entry.table) &&
      !(
        shadowBySchema
          .get(item.schemaName.toLowerCase())
          ?.has(item.entry.table.toLowerCase()) ?? false
      ) &&
      (actualTableName !== undefined ||
        !item.entry.table.toLowerCase().startsWith("_mcp_")),
  );
}

async function handleGetIndexes(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input;
  try {
    // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    input = isCodeMode
      ? GetIndexesCodeModeValidationSchema.parse(params)
      : GetIndexesValidationSchema.parse(params);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  let schemaPrefix: string | null;
  let actualTableName: string | undefined;
  try {
    ({ schemaPrefix, actualTableName } = await resolveGetIndexesScope(
      adapter,
      input.schema,
      input.table,
      isCodeMode,
    ));
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  let sql: string;
  const queryParams: unknown[] = [];
  let result;
  let filteredEntries: ReturnType<typeof parseRawIndexEntries>;
  try {
    if (schemaPrefix !== null) {
      sql =
        schemaPrefix.toLowerCase() === "temp"
          ? `SELECT 'temp' AS schema_name, name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'index'`
          : `SELECT '${schemaPrefix.replace(/'/g, "''")}' AS schema_name, name, tbl_name, sql FROM ${quoteSingleIdentifier(schemaPrefix)}.sqlite_master WHERE type = 'index'`;
      if (actualTableName !== undefined) {
        sql += ` AND tbl_name = ? COLLATE NOCASE`;
        queryParams.push(actualTableName);
      }
    } else {
      const schemas = await getDatabaseSchemas(adapter);
      const queries = schemas.map((schema) =>
        schema.toLowerCase() === "temp"
          ? `SELECT 'temp' AS schema_name, name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'index'`
          : `SELECT '${schema.replace(/'/g, "''")}' AS schema_name, name, tbl_name, sql FROM ${quoteSingleIdentifier(schema)}.sqlite_master WHERE type = 'index'`,
      );
      sql = `SELECT schema_name, name, tbl_name, sql FROM (${queries.join(" UNION ALL ")}) WHERE 1=1`;
    }

    result = await adapter.executeReadQuery(
      sql,
      queryParams.length > 0 ? queryParams : undefined,
    );

    const rawEntries = parseRawIndexEntries(result.rows ?? []);
    filteredEntries = input.excludeSystemIndexes
      ? await excludeSystemIndexEntries(adapter, rawEntries, actualTableName)
      : rawEntries;
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  const indexes = filteredEntries.map((item) => item.entry);
  return { success: true, count: indexes.length, indexes };
}

export function createGetIndexesTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_get_indexes",
    description:
      "List all indexes in the database, optionally filtered by table.",
    group: "schema",
    inputSchema: GetIndexesSchema,
    outputSchema: GetIndexesOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Get Indexes"),
    handler: (params: unknown, context: RequestContext) =>
      handleGetIndexes(adapter, params, context),
  };
}
