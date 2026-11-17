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
    handler: async (params: unknown, context: RequestContext) => {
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

      let schemaPrefix: string | null = null;
      let actualTableName: string | undefined = undefined;

      if (input.schema !== undefined) {
        if (isCodeMode && input.table !== undefined) {
          try {
            const swapped = await resolveSwappedSchemaAndTable(
              adapter,
              input.schema,
              input.table,
            );
            schemaPrefix = swapped.resolvedInputSchema;
            input = {
              ...input,
              table: swapped.tableInput,
              schema: swapped.schemaInput,
            };
          } catch (error: unknown) {
            return formatHandlerError(error);
          }
        } else {
          try {
            schemaPrefix = await resolveExplicitSchema(adapter, input.schema);
          } catch (error: unknown) {
            return formatHandlerError(error);
          }
        }
      }

      if (input.table !== undefined) {
        try {
          validateTargetIdentifier(input.table, "Table");
        } catch (err: unknown) {
          const errorMsg =
            err instanceof Error
              ? err.message
              : `Invalid table name '${input.table.length > 50 ? input.table.substring(0, 50) + "..." : input.table}': must be a non-empty string without null bytes`;
          return formatHandlerError(new ValidationError(errorMsg));
        }

        try {
          const resolved = await resolveScopedTableRef(
            adapter,
            input.table,
            schemaPrefix,
            isCodeMode,
          );
          schemaPrefix = resolved.schema;
          actualTableName = resolved.table;
        } catch (error: unknown) {
          if (
            isCodeMode &&
            error instanceof ResourceNotFoundError &&
            schemaPrefix === null
          ) {
            const parsedTbl = parseTableReference(input.table);
            if (parsedTbl.schema === undefined) {
              const cleanTarget = unquoteIdentifier(input.table.trim()).trim();
              const schemas = await getDatabaseSchemas(adapter);
              const matchedDb = schemas.find(
                (s) => s.toLowerCase() === cleanTarget.toLowerCase(),
              );
              if (matchedDb !== undefined) {
                schemaPrefix = matchedDb;
                actualTableName = undefined;
              } else {
                return formatHandlerError(error);
              }
            } else {
              return formatHandlerError(error);
            }
          } else {
            return formatHandlerError(error);
          }
        }
      }

      let sql: string;
      const queryParams: unknown[] = [];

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

      let result;
      try {
        result = await adapter.executeReadQuery(
          sql,
          queryParams.length > 0 ? queryParams : undefined,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const rows = result.rows ?? [];
      const rawEntries: {
        schemaName: string;
        entry: {
          name: string;
          table: string;
          unique: boolean;
          partial?: boolean;
          sql: string;
        };
      }[] = [];
      const seen = new Set<string>();

      for (const row of rows) {
        const schema_name = rowString(row, "schema_name");
        const idxSql = rowStringOrNull(row, "sql");
        const name = rowString(row, "name");
        const table = rowString(row, "tbl_name");

        const key = `${schema_name}|${name}|${table}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const unique =
          name.startsWith("sqlite_autoindex_") ||
          (idxSql !== null && idxSql !== "" && isUniqueIndexSql(idxSql));
        const partial =
          idxSql !== null && idxSql !== "" ? isPartialIndexSql(idxSql) : false;

        rawEntries.push({
          schemaName: schema_name,
          entry: { name, table, unique, partial, sql: idxSql ?? "" },
        });
      }

      let filteredEntries = rawEntries;
      if (input.excludeSystemIndexes && rawEntries.length > 0) {
        const shadowBySchema = new Map<string, Set<string>>();
        for (const item of rawEntries) {
          const schemaKey = item.schemaName.toLowerCase();
          if (!shadowBySchema.has(schemaKey)) {
            shadowBySchema.set(
              schemaKey,
              await collectShadowTablesInSchema(adapter, item.schemaName),
            );
          }
        }
        filteredEntries = rawEntries.filter(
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

      const indexes = filteredEntries.map((item) => item.entry);
      return { success: true, count: indexes.length, indexes };
    },
  };
}
