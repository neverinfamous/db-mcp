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
import { quoteIdentifier } from "../../../../utils/index.js";
import { validateTableExists } from "../column-validation.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import { validateSafeExpression } from "../../../../utils/validate-json-path.js";
import {
  GetIndexesOutputSchema,
  CreateIndexOutputSchema,
  DropIndexOutputSchema,
} from "../../schemas/schema.js";
import { isSpatialiteSystemIndex } from "./system-filters.js";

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
        input = GetIndexesSchema.parse(
          resolveAliases(params, { tableName: "table" }),
        );
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          count: 0,
          indexes: [],
        };
      }

      let schemaPrefix: string | null = null;
      let actualTableName: string | undefined = input.table;

      if (input.table !== undefined) {
        const parts = input.table.split(".");
        if (parts.length === 2 && parts[0] && parts[1]) {
          schemaPrefix = parts[0];
          actualTableName = parts[1];
        } else if (parts.length > 2) {
          return {
            ...formatHandlerError(
              new ValidationError(
                `Invalid table name '${input.table}': must use 'table' or 'schema.table' format`,
              ),
            ),
            count: 0,
            indexes: [],
          };
        }
      }

      let sql: string;
      
      if (schemaPrefix) {
        if (schemaPrefix.toLowerCase() === "temp") {
          sql = `SELECT name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'index' AND sql IS NOT NULL`;
        } else {
          sql = `SELECT name, tbl_name, sql FROM ${quoteIdentifier(schemaPrefix)}.sqlite_master WHERE type = 'index' AND sql IS NOT NULL`;
        }
      } else {
        sql = `
          SELECT name, tbl_name, sql FROM (
            SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL
            UNION ALL
            SELECT name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'index' AND sql IS NOT NULL
          ) WHERE 1=1
        `;
      }

      if (input.table !== undefined) {
        // Validate table name (validate the original input to ensure it's a safe identifier pattern)
        try {
          if (schemaPrefix) quoteIdentifier(schemaPrefix);
          if (actualTableName) quoteIdentifier(actualTableName);
        } catch {
          const truncatedTable = input.table.length > 50 ? input.table.substring(0, 50) + "..." : input.table;
          return {
            ...formatHandlerError(
              new ValidationError(
                `Invalid table name '${truncatedTable}': must be a non-empty string without null bytes`,
              ),
            ),
            count: 0,
            indexes: [],
          };
        }

        // Check table existence when a specific table is requested
        try {
          await validateTableExists(adapter, input.table);
        } catch (error: unknown) {
          return {
            ...formatHandlerError(error),
            count: 0,
            indexes: [],
          };
        }

        sql += ` AND tbl_name = ? COLLATE NOCASE`;
      }

      const result = await adapter.executeReadQuery(
        sql,
        input.table !== undefined && actualTableName !== undefined ? [actualTableName] : undefined,
      );

      const rows = result.rows ?? [];
      const n = rows.length;
      let indexes: { name: string; table: string; unique: boolean; partial?: boolean; sql: string }[] = [];
      for (let i = 0; i < n; i++) {
        const row = rows[i];
        if (row) {
          const sql = row["sql"] as string | null | undefined;
          
          let partial = false;
          let unique = false;
          
          if (sql) {
            unique = /^\s*CREATE\s+UNIQUE\s+INDEX\b/i.test(sql);
            
            // Strip string literals and comments to avoid false positives matching ") WHERE " inside strings
            const strippedSql = sql
              .replace(/'(?:[^']|'')*'/g, '')
              .replace(/"(?:[^"]|"")*"/g, '')
              .replace(/\[[^\]]*\]/g, '')
              .replace(/`[^`]*`/g, '')
              .replace(/\/\*[\s\S]*?\*\//g, '')
              .replace(/--[^\n]*$/gm, '');
              
            partial = /\)\s*WHERE\b/i.test(strippedSql);
          }

          indexes.push({
            name: row["name"] as string,
            table: row["tbl_name"] as string,
            unique,
            partial,
            sql: sql ?? "",
          });
        }
      }

      // Filter out SpatiaLite system indexes if requested
      if (input.excludeSystemIndexes) {
        indexes = indexes.filter((idx) => !isSpatialiteSystemIndex(idx.name));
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
        input = CreateIndexSchema.parse(
          resolveAliases(params, { tableName: "table", name: "indexName", where: "condition" }),
        );
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }
      // Validate required: at least 1 column
      // (moved from schema min(1) to handler for structured error response)
      if (input.columns.length === 0) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "At least one column is required to create an index",
            ),
          ),
          sql: "",
        };
      }

      // Validate names
      try {
        quoteIdentifier(input.indexName);
        quoteIdentifier(input.table);
        for (const col of input.columns) {
          // Allow expressions or ASC/DESC modifiers by checking for spaces, parentheses, or JSON operators
          if (!col.includes("(") && !col.includes(" ") && !col.includes("->")) {
            quoteIdentifier(col);
          }
        }
      } catch {
        return {
          ...formatHandlerError(
            new ValidationError(
              `Invalid identifier: index, table, and column names must be non-empty strings without null bytes (expressions and modifiers allowed in columns)`,
            ),
          ),
          sql: "",
        };
      }

      // Validate table existence
      try {
        await validateTableExists(adapter, input.table);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), sql: "" };
      }

      // Handle schema prefix correctly for CREATE INDEX
      // SQLite syntax: CREATE INDEX schema.idx_name ON table_name
      // NOT: CREATE INDEX idx_name ON schema.table_name
      let schemaPrefix: string | null = null;
      let actualTableName = input.table;
      let actualIndexName = input.indexName;

      // Extract schema from table if provided
      const tableParts = input.table.split(".");
      if (tableParts.length === 2 && tableParts[0] && tableParts[1]) {
        schemaPrefix = tableParts[0];
        actualTableName = tableParts[1];
      } else if (tableParts.length > 2) {
        return {
          ...formatHandlerError(
            new ValidationError(
              `Invalid table name '${input.table}': must use 'table' or 'schema.table' format`,
            ),
          ),
          sql: "",
        };
      }

      // Extract schema from indexName if provided (overrides table schema if both provided)
      const indexParts = input.indexName.split(".");
      if (indexParts.length === 2 && indexParts[0] && indexParts[1]) {
        const indexSchema = indexParts[0];
        if (schemaPrefix && schemaPrefix.toLowerCase() !== indexSchema.toLowerCase()) {
          return {
            ...formatHandlerError(
              new ValidationError(
                `Schema mismatch: table schema '${schemaPrefix}' does not match index schema '${indexSchema}'`,
              ),
            ),
            sql: "",
          };
        }
        schemaPrefix = indexSchema;
        actualIndexName = indexParts[1];
      } else if (indexParts.length > 2) {
        return {
          ...formatHandlerError(
            new ValidationError(
              `Invalid index name '${input.indexName}': must use 'index' or 'schema.index' format`,
            ),
          ),
          sql: "",
        };
      }

      const fullIndexName = schemaPrefix 
        ? `${quoteIdentifier(schemaPrefix)}.${quoteIdentifier(actualIndexName)}`
        : quoteIdentifier(actualIndexName);

      const unique = input.unique ? "UNIQUE " : "";
      const ifNotExists = input.ifNotExists ? "IF NOT EXISTS " : "";
      const columns = input.columns.map(col => {
        if (col.includes("(") || col.includes(" ") || col.includes("->")) {
          validateSafeExpression(col, "index column");
          return col;
        }
        return quoteIdentifier(col);
      }).join(", ");
      
      if (input.condition) {
        validateSafeExpression(input.condition, "where condition");
      }
      const condition = input.condition ? ` WHERE ${input.condition}` : "";

      // Check if index already exists (when using IF NOT EXISTS)
      let indexExisted = false;
      if (input.ifNotExists) {
        let existsQuery = `SELECT 1 FROM sqlite_master WHERE type='index' AND name=? COLLATE NOCASE UNION ALL SELECT 1 FROM sqlite_temp_master WHERE type='index' AND name=? COLLATE NOCASE`;
        let existsParams = [actualIndexName, actualIndexName];
        if (schemaPrefix) {
          existsQuery = `SELECT 1 FROM ${quoteIdentifier(schemaPrefix)}.sqlite_master WHERE type='index' AND name=? COLLATE NOCASE`;
          existsParams = [actualIndexName];
        }

        const existsResult = await adapter.executeReadQuery(existsQuery, existsParams);
        indexExisted = (existsResult.rows?.length ?? 0) > 0;
      }

      const sql = `CREATE ${unique}INDEX ${ifNotExists}${fullIndexName} ON ${quoteIdentifier(actualTableName)} (${columns})${condition}`;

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
        input = DropIndexSchema.parse(
          resolveAliases(params, { name: "indexName" }),
        );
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
      } catch {
        if (input.indexName === "") {
          return formatHandlerError(
            new ValidationError(
              `Invalid index name '': must be a non-empty string`,
            ),
          );
        }
        const truncatedName = input.indexName.length > 50 ? input.indexName.substring(0, 50) + "..." : input.indexName;
        return formatHandlerError(
          new ValidationError(
            `Invalid index name '${truncatedName}': must be a valid identifier`,
          ),
        );
      }

      const parts = input.indexName.split(".");
      if (parts.length > 2) {
        return formatHandlerError(
          new ValidationError(
            `Invalid index name '${input.indexName}': must use 'index' or 'schema.index' format`,
          ),
        );
      }
      const actualIndexName = parts.length === 2 && parts[0] && parts[1] ? parts[1] : input.indexName;
      const schemaPrefix = parts.length === 2 && parts[0] ? parts[0] : null;

      if (isSpatialiteSystemIndex(actualIndexName)) {
        return formatHandlerError(
          new ValidationError(
            `Cannot drop system index '${input.indexName}'`,
            "SYSTEM_INDEX_PROTECTED",
          ),
        );
      }

      // Check if index exists before dropping
      let checkQuery = `SELECT 1 FROM sqlite_master WHERE type='index' AND name=? COLLATE NOCASE UNION ALL SELECT 1 FROM sqlite_temp_master WHERE type='index' AND name=? COLLATE NOCASE`;
      let queryParams = [actualIndexName, actualIndexName];

      if (schemaPrefix) {
        checkQuery = `SELECT 1 FROM ${quoteIdentifier(schemaPrefix)}.sqlite_master WHERE type='index' AND name=? COLLATE NOCASE`;
        queryParams = [actualIndexName];
      }

      const checkResult = await adapter.executeReadQuery(checkQuery, queryParams);
      const indexExists = (checkResult.rows?.length ?? 0) > 0;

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
        const sql = `DROP INDEX ${quoteIdentifier(input.indexName)}`;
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
