import {
  GetIndexesSchema,
  CreateIndexSchema,
  DropIndexSchema,
} from "../../schemas/schema.js";
/**
 * Core Index Management Tools
 *
 * Get, create, and drop indexes.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import {
  readOnly,
  idempotent,
  destructive,
} from "../../../../utils/annotations.js";
import { quoteIdentifier, quoteSingleIdentifier, parseTableReference } from "../../../../utils/index.js";
import { validateTableExists } from "../column-validation.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { validateSafeExpression } from "../../../../utils/validate-json-path.js";
import {
  GetIndexesOutputSchema,
  CreateIndexOutputSchema,
  DropIndexOutputSchema,
} from "../../schemas/schema.js";
import { isSpatialiteSystemIndex, isSpatialiteSystemTable } from "./system-filters.js";
import { rowString, rowStringOrNull } from "../../../../utils/row-accessors.js";

/**
 * Get indexes
 */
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
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = GetIndexesSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      let schemaPrefix: string | null = null;
      let actualTableName: string | undefined = input.table;

      if (input.table !== undefined) {
        const parsed = parseTableReference(input.table);
        if (parsed.schema) {
          schemaPrefix = parsed.schema;
        }
        actualTableName = parsed.table;
      }

      let sql: string;
      
      if (schemaPrefix) {
        if (schemaPrefix.toLowerCase() === "temp") {
          sql = `SELECT 'temp' AS schema_name, name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'index'`;
        } else {
          sql = `SELECT '${schemaPrefix}' AS schema_name, name, tbl_name, sql FROM ${quoteIdentifier(schemaPrefix)}.sqlite_master WHERE type = 'index'`;
        }
      } else {
        const dbsResult = await adapter.executeReadQuery("pragma database_list");
        const schemas = (dbsResult.rows ?? []).map((row) => rowString(row, "name"));
        const queries = schemas.map((schema) => {
          if (schema.toLowerCase() === "temp") {
            return `SELECT 'temp' AS schema_name, name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'index'`;
          }
          return `SELECT '${schema}' AS schema_name, name, tbl_name, sql FROM ${quoteIdentifier(schema)}.sqlite_master WHERE type = 'index'`;
        });
        sql = `
          SELECT schema_name, name, tbl_name, sql FROM (
            ${queries.join("\n            UNION ALL\n            ")}
          ) WHERE 1=1
        `;
      }

      let addedSchemaParam = false;
      if (input.table !== undefined) {
        // Validate table name (validate the original input to ensure it's a safe identifier pattern)
        try {
          if (schemaPrefix) quoteIdentifier(schemaPrefix);
          if (actualTableName) quoteIdentifier(actualTableName);
        } catch (err: unknown) {
          const errorMsg = err instanceof Error ? err.message : `Invalid table name '${input.table.length > 50 ? input.table.substring(0, 50) + "..." : input.table}': must be a non-empty string without null bytes`;
          return formatHandlerError(
            new ValidationError(errorMsg)
          );
        }

        // Check table existence when a specific table is requested
        try {
          const resolved = await validateTableExists(adapter, input.table);
          // If no schema was specified, filter by the resolved schema to avoid returning indexes for same-named tables in other schemas
          if (!schemaPrefix) {
            sql += ` AND schema_name = ? COLLATE NOCASE`;
            schemaPrefix = resolved.schema;
            addedSchemaParam = true;
          }
        } catch (error: unknown) {
          return formatHandlerError(error);
        }

        sql += ` AND tbl_name = ? COLLATE NOCASE`;
      }

      let result;
      try {
        const queryParams = [];
        if (input.table !== undefined && actualTableName !== undefined) {
          if (addedSchemaParam && schemaPrefix) queryParams.push(schemaPrefix);
          queryParams.push(actualTableName);
        }
        result = await adapter.executeReadQuery(
          sql,
          queryParams.length > 0 ? queryParams : undefined,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const rows = result.rows ?? [];
      const n = rows.length;
      let indexes: { name: string; table: string; unique: boolean; partial?: boolean; sql: string }[] = [];
      const seen = new Set<string>();
      
      for (let i = 0; i < n; i++) {
        const row = rows[i];
        if (row !== undefined) {
          const schema_name = rowString(row, "schema_name");
          const sql = rowStringOrNull(row, "sql");
          const name = rowString(row, "name");
          const table = rowString(row, "tbl_name");
          
          const key = `${schema_name}|${name}|${table}`;
          if (seen.has(key)) continue;
          seen.add(key);
          
          let partial = false;
          let unique = name.startsWith("sqlite_autoindex_");
          
          if (sql !== null && sql !== "") {
            // Strip string literals and comments to avoid false positives matching ") WHERE " inside strings
            const strippedSql = sql
              .replace(/'(?:[^']|'')*'/g, '')
              .replace(/"(?:[^"]|"")*"/g, '')
              .replace(/\[[^\]]*\]/g, '')
              .replace(/`[^`]*`/g, '')
              .replace(/\/\*[\s\S]*?\*\//g, '')
              .replace(/--[^\n]*$/gm, '');

            unique = unique || /^\s*CREATE\s+UNIQUE\s+INDEX\b/i.test(strippedSql);
            partial = /\)\s*WHERE\b/i.test(strippedSql);
          }

          indexes.push({
            name,
            table,
            unique,
            partial,
            sql: sql ?? "",
          });
        }
      }

      // Filter out SpatiaLite system indexes if requested
      if (input.excludeSystemIndexes) {
        indexes = indexes.filter((idx) => !isSpatialiteSystemIndex(idx.name) && !isSpatialiteSystemTable(idx.table));
      }

      return {
        success: true,
        count: indexes.length,
        indexes,
      };
    },
  };
}

/**
 * Create an index
 */
export function createCreateIndexTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_create_index",
    description:
      "Create an index on one or more columns to improve query performance.",
    group: "schema",
    inputSchema: CreateIndexSchema,
    outputSchema: CreateIndexOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("Create Index"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = CreateIndexSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
      // Validate required: at least 1 column
      // (moved from schema min(1) to handler for structured error response)
      if (input.columns.length === 0) {
        return formatHandlerError(
          new ValidationError(
            "At least one column is required to create an index",
          ),
        );
      }

      // Validate names
      try {
        quoteIdentifier(input.indexName);
        quoteIdentifier(input.table);
        for (const col of input.columns) {
          if (!col || col.trim() === "") {
             throw new Error("Empty column name");
          }
          // Allow expressions or ASC/DESC modifiers by checking for spaces, parentheses, or JSON operators
          if (!col.includes("(") && !col.includes(" ") && !col.includes("->")) {
            quoteIdentifier(col);
          }
        }
      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : "Invalid identifier: index, table, and column names must be non-empty strings without null bytes (expressions and modifiers allowed in columns)";
        return formatHandlerError(
          new ValidationError(errorMsg)
        );
      }

      // Extract schema from table if provided
      const parsedTable = parseTableReference(input.table);
      let schemaPrefix: string | null = null;
      if (parsedTable.schema) {
        schemaPrefix = parsedTable.schema;
      }
      const actualTableName = parsedTable.table;

      // Extract schema from indexName if provided (overrides table schema if both provided)
      const parsedIndex = parseTableReference(input.indexName);
      if (parsedIndex.schema) {
        const indexSchema = parsedIndex.schema;
        if (schemaPrefix !== null && schemaPrefix.toLowerCase() !== indexSchema.toLowerCase()) {
          return formatHandlerError(
            new ValidationError(
              `Schema mismatch: table schema '${schemaPrefix}' does not match index schema '${indexSchema}'`,
            ),
          );
        }
        schemaPrefix = indexSchema;
      }
      const actualIndexName = parsedIndex.table;

      // Validate table existence
      let resolvedSchema: string;
      try {
        const tableToValidate = schemaPrefix !== null ? `${schemaPrefix}.${actualTableName}` : actualTableName;
        const resolved = await validateTableExists(adapter, tableToValidate);
        resolvedSchema = resolved.schema;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }



      // Use the resolved table schema for checking existence, ensuring index is created in the right DB
      const targetSchema = schemaPrefix || resolvedSchema;

      const fullIndexName = schemaPrefix 
        ? `${quoteSingleIdentifier(schemaPrefix)}.${quoteSingleIdentifier(actualIndexName)}`
        : quoteSingleIdentifier(actualIndexName);

      const unique = input.unique ? "UNIQUE " : "";
      const ifNotExists = input.ifNotExists ? "IF NOT EXISTS " : "";
      let columns: string;
      let condition: string;
      try {
        columns = input.columns.map((col) => {
          const upper = col.toUpperCase();
          const hasModifier = upper.includes(" COLLATE ") || upper.endsWith(" ASC") || upper.endsWith(" DESC");
          if (col.includes("(") || col.includes("->") || hasModifier) {
            validateSafeExpression(col, "index column");
            return col;
          }
          return quoteIdentifier(col);
        }).join(", ");

        const trimmedCondition = input.condition !== undefined && input.condition !== null ? input.condition.trim() : "";
        if (trimmedCondition !== "") {
          validateSafeExpression(trimmedCondition, "where condition");
        }
        condition = trimmedCondition !== "" ? ` WHERE ${trimmedCondition}` : "";
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      // Check if index already exists (when using IF NOT EXISTS)
      let indexExisted = false;
      if (input.ifNotExists) {
        try {
          let existsQuery: string;
          if (targetSchema.toLowerCase() === "temp") {
            existsQuery = `SELECT tbl_name FROM sqlite_temp_master WHERE type='index' AND name=? COLLATE NOCASE`;
          } else {
            existsQuery = `SELECT tbl_name FROM ${quoteIdentifier(targetSchema)}.sqlite_master WHERE type='index' AND name=? COLLATE NOCASE`;
          }

          const existsResult = await adapter.executeReadQuery(existsQuery, [actualIndexName]);
          if (existsResult.rows !== undefined && existsResult.rows.length > 0) {
            const firstRow = existsResult.rows[0];
            if (firstRow !== undefined) {
              const existingTable = rowString(firstRow, "tbl_name");
              if (existingTable.toLowerCase() !== actualTableName.toLowerCase()) {
                return formatHandlerError(
                  new ValidationError(
                    `Index '${actualIndexName}' already exists on a different table ('${existingTable}')`,
                    "INDEX_EXISTS_ON_DIFFERENT_TABLE",
                    { suggestion: "Choose a different index name, or drop the existing index first." }
                  )
                );
              }
            }
            indexExisted = true;
          }
        } catch (error: unknown) {
          return formatHandlerError(error);
        }
      }

      const sql = `CREATE ${unique}INDEX ${ifNotExists}${fullIndexName} ON ${quoteSingleIdentifier(actualTableName)} (${columns})${condition}`;

      try {
        await adapter.executeQuery(sql);

        return {
          success: true,
          message: indexExisted
            ? `Index '${input.indexName}' already exists (no changes made)`
            : `Index '${input.indexName}' created on ${input.table}(${input.columns.join(", ")})`,
          sql,
        };
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql };
      }
    },
  };
}

/**
 * Drop an index
 */
export function createDropIndexTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_drop_index",
    description: "Drop (delete) an index from the database.",
    group: "schema",
    inputSchema: DropIndexSchema,
    outputSchema: DropIndexOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Drop Index"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = DropIndexSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      // Validate index name
      if (!input.indexName || typeof input.indexName !== "string") {
        return formatHandlerError(
          new ValidationError(
            `Invalid index name '${input.indexName}': must be a non-empty string`,
          ),
        );
      }

      try {
        quoteIdentifier(input.indexName);
      } catch (err: unknown) {
        if (input.indexName === "") {
          return formatHandlerError(
            new ValidationError(
              `Invalid index name '': must be a non-empty string`,
            ),
          );
        }
        const errorMsg = err instanceof Error ? err.message : `Invalid index name '${input.indexName.length > 50 ? input.indexName.substring(0, 50) + "..." : input.indexName}': must be a valid identifier`;
        return formatHandlerError(
          new ValidationError(errorMsg)
        );
      }

      const parsed = parseTableReference(input.indexName);
      const actualIndexName = parsed.table;
      const schemaPrefix = parsed.schema ?? null;

      if (isSpatialiteSystemIndex(actualIndexName)) {
        return formatHandlerError(
          new ValidationError(
            `Cannot drop system index '${input.indexName}'`,
            "SYSTEM_INDEX_PROTECTED",
          ),
        );
      }

      // Check if index exists before dropping
      let checkQuery: string;
      let queryParams: string[];

      if (schemaPrefix) {
        if (schemaPrefix.toLowerCase() === "temp") {
          checkQuery = `SELECT 'temp' as schema_name FROM sqlite_temp_master WHERE type='index' AND name=? COLLATE NOCASE`;
        } else {
          checkQuery = `SELECT '${schemaPrefix}' as schema_name FROM ${quoteIdentifier(schemaPrefix)}.sqlite_master WHERE type='index' AND name=? COLLATE NOCASE`;
        }
        queryParams = [actualIndexName];
      } else {
        const dbsResult = await adapter.executeReadQuery("pragma database_list");
        const schemas = (dbsResult.rows ?? []).map((row) => rowString(row, "name"));
        const queries = schemas.map((schema) => {
          if (schema.toLowerCase() === "temp") {
            return `SELECT 'temp' as schema_name FROM sqlite_temp_master WHERE type='index' AND name=? COLLATE NOCASE`;
          }
          return `SELECT '${schema}' as schema_name FROM ${quoteIdentifier(schema)}.sqlite_master WHERE type='index' AND name=? COLLATE NOCASE`;
        });
        checkQuery = queries.join(" UNION ALL ");
        queryParams = Array.from({ length: schemas.length }, () => actualIndexName);
      }

      let checkResult;
      try {
        checkResult = await adapter.executeReadQuery(checkQuery, queryParams);
      } catch (error: unknown) {
        if (error instanceof Error && error.message.includes(".sqlite_master' not found")) {
          return formatHandlerError(
            new ResourceNotFoundError(
              `Schema '${schemaPrefix}' does not exist or is not attached`,
              "SCHEMA_NOT_FOUND",
              { resourceType: "schema", resourceName: String(schemaPrefix) }
            )
          );
        }
        return formatHandlerError(error);
      }
      const indexExists = (checkResult.rows !== undefined && checkResult.rows.length > 0);
      let resolvedSchema = schemaPrefix;
      if (indexExists && resolvedSchema === null) {
          const firstRow = checkResult.rows !== undefined ? checkResult.rows[0] : undefined;
          if (firstRow !== undefined) {
             resolvedSchema = rowString(firstRow, "schema_name");
          }
      }

      if (!indexExists) {
        if (input.ifExists) {
          return {
            success: true,
            message: `Index '${input.indexName}' does not exist (no changes made)`,
          };
        }
        return formatHandlerError(
          new ResourceNotFoundError(
            `Index '${input.indexName}' does not exist`,
            "INDEX_NOT_FOUND",
            {
              suggestion: "Index not found. Run sqlite_get_indexes to see available indexes.",
              resourceType: "index",
              resourceName: input.indexName,
            }
          ),
        );
      }

      try {
        const ifExistsClause = input.ifExists ? "IF EXISTS " : "";
        const fullIndexName = resolvedSchema !== null && resolvedSchema !== undefined 
          ? `${quoteIdentifier(resolvedSchema)}.${quoteIdentifier(actualIndexName)}`
          : quoteIdentifier(actualIndexName);
        const sql = `DROP INDEX ${ifExistsClause}${fullIndexName}`;
        await adapter.executeQuery(sql);

        return {
          success: true,
          message: `Index '${input.indexName}' dropped successfully`,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
