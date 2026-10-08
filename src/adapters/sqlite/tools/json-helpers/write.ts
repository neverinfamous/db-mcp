import { buildWhereClause } from "../../../../utils/where-clause.js";
import {
  JsonInsertOutputSchema,
  JsonUpdateOutputSchema,
  JsonMergeOutputSchema,
  CreateJsonCollectionOutputSchema,
  JsonInsertSchema,
  JsonUpdateSchema,
  JsonMergeSchema,
  CreateJsonCollectionSchema,
  type JsonInsertInput,
  type JsonUpdateInput,
  type JsonMergeInput,
  type CreateJsonCollectionInput,
} from "../../schemas/json.js";
/**
 * JSON Write Tools
 *
 * Mutating JSON operations: insert, update, merge, create collection.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  quoteIdentifier,
  quoteSingleIdentifier,
  validateJsonPath,
  parseTableReference,
} from "../../../../utils/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
  QueryError,
  ConflictError,
} from "../../../../utils/errors/index.js";

import { serializeJson } from "./helpers.js";
import { validateColumnExists } from "../column-validation.js";

/**
 * Insert JSON data as a new row
 */
export function createJsonInsertTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_insert",
    description:
      "Insert a new row with JSON data into a JSON column. Note: This creates a new table row, rather than modifying an existing JSON object.",
    group: "json",
    inputSchema: JsonInsertSchema,
    outputSchema: JsonInsertOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSON Insert"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input: JsonInsertInput;

      try {
        input = JsonInsertSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate table and column names
        const safeTable = quoteIdentifier(input.table);
        const safeColumn = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);

        if (input.data === undefined) {
          throw new ValidationError(
            "Missing required parameter: data",
            "VALIDATION_ERROR",
            {
              suggestion: "Provide JSON data to insert.",
            },
          );
        }

        const valueJson = serializeJson(input.data);
        const useJsonb = isJsonbSupported();
        let sql: string;

        if (input.otherColumns && Object.keys(input.otherColumns).length > 0) {
          const keys = Object.keys(input.otherColumns);
          
          const lowerCol = input.column.toLowerCase();
          const duplicateKey = keys.find(k => k.toLowerCase() === lowerCol);
          if (duplicateKey) {
            throw new ValidationError(
              `otherColumns cannot contain the primary JSON column '${input.column}' (found '${duplicateKey}')`,
              "VALIDATION_ERROR",
              { suggestion: "Remove the primary JSON column from otherColumns." }
            );
          }
          
          const safeKeys = keys.map(quoteIdentifier);
          const placeholders = keys.map(() => '?');
          const allCols = [safeColumn, ...safeKeys].join(", ");
          
          queryParams.push(valueJson); // first parameter is the json string
          for (const key of keys) {
            await validateColumnExists(adapter, input.table, key);
            queryParams.push(input.otherColumns[key]);
          }
          
          sql = useJsonb
            ? `INSERT INTO ${safeTable} (${allCols}) VALUES (jsonb(?), ${placeholders.join(", ")})`
            : `INSERT INTO ${safeTable} (${allCols}) VALUES (json(?), ${placeholders.join(", ")})`;
        } else {
          sql = useJsonb
            ? `INSERT INTO ${safeTable} (${safeColumn}) VALUES (jsonb(?))`
            : `INSERT INTO ${safeTable} (${safeColumn}) VALUES (json(?))`;
          queryParams.push(valueJson);
        }

        const result = await adapter.executeWriteQuery(sql, queryParams);

        const response: Record<string, unknown> = {
          success: true,
          message: `Inserted new row into ${input.table}.${input.column}`,
          rowsAffected: result.rowsAffected,
        };

        if (result.lastInsertId !== undefined) {
          response["lastInsertRowid"] = Number(result.lastInsertId);
        } else if ("lastInsertRowid" in result) {
          const res: Record<string, unknown> = typeof result === "object" && result !== null ? { ...result } : {};
          if (res["lastInsertRowid"] !== undefined) {
            response["lastInsertRowid"] = Number(res["lastInsertRowid"]);
          }
        }

        return response;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Update JSON value at a specific path
 */
export function createJsonUpdateTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_update",
    description:
      "Update a value at a specific JSON path using json_replace(). Only updates if the key already exists.",
    group: "json",
    inputSchema: JsonUpdateSchema,
    outputSchema: JsonUpdateOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSON Update"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input: JsonUpdateInput;
      try {
        input = JsonUpdateSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate table and column names
        const safeTable = quoteIdentifier(input.table);
        const safeColumn = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);

        // Validate JSON path format
        validateJsonPath(input.path);

        if (input.value === undefined) {
          throw new ValidationError(
            "Missing required parameter: value",
            "VALIDATION_ERROR",
            {
              suggestion: "Provide a value to update.",
            },
          );
        }

        const valueJson = serializeJson(input.value);
        // validateWhereClause() removed
        const { sql: whereSqlBuilder, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
        let whereSql = whereSqlBuilder;

        if (input.expectedVersion === undefined) {
          try {
            await validateColumnExists(adapter, input.table, "_version");
            return formatHandlerError(
              new ConflictError(
                `expectedVersion is required when updating versioned table '${input.table}'`,
                "CONFLICT_ERROR",
                {
                  conflictType: "missing_expected_version",
                  suggestion: "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                }
              )
            );
          } catch {
            // ignore if _version does not exist
          }
        } else {
          try {
            await validateColumnExists(adapter, input.table, "_version");
          } catch {
            throw new ValidationError(
              `expectedVersion was provided, but table '${input.table}' is not versioned (missing _version column)`,
              "VALIDATION_ERROR",
              { suggestion: "Remove expectedVersion from your request, or add a _version column to the table." }
            );
          }
          whereSql = whereSql ? `(${whereSql}) AND _version = ?` : `_version = ?`;
          whereParams.push(input.expectedVersion);
        }

        const isValidExpr = isJsonbSupported() ? `json_error_position(${safeColumn}) = 0` : `json_valid(${safeColumn}) = 1`;
        const pathExistsExpr = `json_type(${safeColumn}, ?) IS NOT NULL`;
        const baseCondition = `(${isValidExpr} AND ${pathExistsExpr})`;
        let sql: string;
        const versionUpdate = input.expectedVersion !== undefined ? ", _version = _version + 1" : "";
        
        if (isJsonbSupported()) {
          sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN typeof(${safeColumn}) = 'blob' THEN jsonb_replace(${safeColumn}, ?, json(?)) ELSE json_replace(${safeColumn}, ?, json(?)) END${versionUpdate}`;
          sql += ` WHERE ${baseCondition}${whereSql ? " AND (" + whereSql + ")" : ""}`;
          queryParams.push(input.path, valueJson, input.path, valueJson, input.path, ...whereParams);
        } else {
          sql = `UPDATE ${safeTable} SET ${safeColumn} = json_replace(${safeColumn}, ?, json(?))${versionUpdate}`;
          sql += ` WHERE ${baseCondition}${whereSql ? " AND (" + whereSql + ")" : ""}`;
          queryParams.push(input.path, valueJson, input.path, ...whereParams);
        }

        const result = await adapter.executeWriteQuery(sql, queryParams);

        if (result.rowsAffected === 0 && input.expectedVersion !== undefined) {
          return formatHandlerError(
            new ConflictError(
              `Version conflict, row not found, or JSON path '${input.path}' does not exist. expectedVersion ${input.expectedVersion} was provided but 0 rows were affected.`,
              "CONFLICT_ERROR",
              {
                conflictType: "version_mismatch_or_not_found_or_path_missing",
                suggestion: "Verify the row exists, the version matches, and the JSON path exists.",
              }
            )
          );
        }

        const response: Record<string, unknown> = {
          success: true,
          message: `Updated ${input.path} in ${input.table}.${input.column}`,
          rowsAffected: result.rowsAffected,
        };

        if (result.rowsAffected === 0) {
          response["warning"] =
            "No rows matched the WHERE clause — nothing was updated";
        }

        return response;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Merge JSON objects
 */
export function createJsonMergeTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_merge",
    description:
      "Merge JSON object into existing JSON column using json_patch().",
    group: "json",
    inputSchema: JsonMergeSchema,
    outputSchema: JsonMergeOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSON Merge"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input: JsonMergeInput;
      try {
        input = JsonMergeSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate names
        const safeTable = quoteIdentifier(input.table);
        const safeColumn = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);

        if (input.mergeData === undefined) {
          throw new ValidationError(
            "Missing required parameter: mergeData",
            "VALIDATION_ERROR",
            {
              suggestion: "Provide JSON data to merge.",
            },
          );
        }

        const mergeJson = serializeJson(input.mergeData);

        // Use json_patch for deep merge (RFC 7396) or json_set for shallow merge
        const { sql: whereSqlBuilder, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
        let whereSql = whereSqlBuilder;

        if (input.expectedVersion === undefined) {
          try {
            await validateColumnExists(adapter, input.table, "_version");
            return formatHandlerError(
              new ConflictError(
                `expectedVersion is required when updating versioned table '${input.table}'`,
                "CONFLICT_ERROR",
                {
                  conflictType: "missing_expected_version",
                  suggestion: "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                }
              )
            );
          } catch {
            // ignore if _version does not exist
          }
        } else {
          try {
            await validateColumnExists(adapter, input.table, "_version");
          } catch {
            throw new ValidationError(
              `expectedVersion was provided, but table '${input.table}' is not versioned (missing _version column)`,
              "VALIDATION_ERROR",
              { suggestion: "Remove expectedVersion from your request, or add a _version column to the table." }
            );
          }
          whereSql = whereSql ? `(${whereSql}) AND _version = ?` : `_version = ?`;
          whereParams.push(input.expectedVersion);
        }
        
        const isValidExpr = isJsonbSupported() ? `json_error_position(${safeColumn}) = 0` : `json_valid(${safeColumn}) = 1`;
        const baseCondition = `(${isValidExpr} OR ${safeColumn} IS NULL)`;
        let sql: string;
        const versionUpdate = input.expectedVersion !== undefined ? ", _version = _version + 1" : "";
        
        // Deep merge -> use json_patch
        if (input.deep) {
          if (isJsonbSupported()) {
            sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN typeof(${safeColumn}) = 'blob' THEN jsonb_patch(COALESCE(${safeColumn}, jsonb('{}')), json(?)) ELSE json_patch(COALESCE(${safeColumn}, '{}'), json(?)) END${versionUpdate}`;
            queryParams.push(mergeJson, mergeJson);
          } else {
            sql = `UPDATE ${safeTable} SET ${safeColumn} = json_patch(COALESCE(${safeColumn}, '{}'), json(?))${versionUpdate}`;
            queryParams.push(mergeJson);
          }
        } else {
          // Shallow merge -> use json_set on top-level keys
          const keys = Object.keys(input.mergeData);
          if (keys.length === 0 && input.expectedVersion === undefined) {
            return {
              success: true,
              message: `No keys to merge into ${input.table}.${input.column}`,
              rowsAffected: 0,
            };
          }
          
          if (keys.length > 100) {
            throw new ValidationError(
              `Too many keys for shallow merge (${keys.length}). Maximum allowed is 100.`,
              "VALIDATION_ERROR",
              { suggestion: "Use deep: true to merge larger objects, or update in smaller batches." }
            );
          }
          
          const isJsonb = isJsonbSupported();
          
          // Chunk json_set calls to avoid SQLite 127 argument limit
          let setExpr = `CASE WHEN json_type(${safeColumn}) = 'object' THEN ${safeColumn} ELSE '{}' END`;
          let setExprBlob = `CASE WHEN json_type(${safeColumn}) = 'object' THEN ${safeColumn} ELSE jsonb('{}') END`;
          const chunkParams: unknown[] = [];
          for (let i = 0; i < keys.length; i += 60) {
            const chunk = keys.slice(i, i + 60);
            setExpr = `json_set(${setExpr}`;
            if (isJsonb) setExprBlob = `jsonb_set(${setExprBlob}`;
            
            for (const key of chunk) {
              const val = input.mergeData[key];
              const valJson = serializeJson(val);
              const safeKey = key.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
              setExpr += `, ?, json(?)`;
              if (isJsonb) setExprBlob += `, ?, json(?)`;
              chunkParams.push(`$."${safeKey}"`);
              chunkParams.push(valJson);
            }
            setExpr += `)`;
            if (isJsonb) setExprBlob += `)`;
          }
          
          if (isJsonb) {
             sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN typeof(${safeColumn}) = 'blob' THEN ${setExprBlob} ELSE ${setExpr} END${versionUpdate}`;
             queryParams.push(...chunkParams, ...chunkParams);
          } else {
             sql = `UPDATE ${safeTable} SET ${safeColumn} = ${setExpr}${versionUpdate}`;
             queryParams.push(...chunkParams);
          }
        }
        
        sql += ` WHERE ${baseCondition}${whereSql ? " AND (" + whereSql + ")" : ""}`;
        queryParams.push(...whereParams);

        const result = await adapter.executeWriteQuery(sql, queryParams);

        if (result.rowsAffected === 0 && input.expectedVersion !== undefined) {
          return formatHandlerError(
            new ConflictError(
              `Version conflict or row not found. expectedVersion ${input.expectedVersion} was provided but 0 rows were affected.`,
              "CONFLICT_ERROR",
              {
                conflictType: "version_mismatch_or_not_found",
                suggestion: "Verify the row exists and the version matches.",
              }
            )
          );
        }

        const response: Record<string, unknown> = {
          success: true,
          message: `Merged JSON into ${input.table}.${input.column}`,
          rowsAffected: result.rowsAffected,
        };

        if (result.rowsAffected === 0) {
          response["warning"] =
            "No rows matched the WHERE clause — nothing was merged";
        }

        return response;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Create a JSON document collection table
 */
export function createJsonCollectionTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_create_json_collection",
    description:
      "Create an optimized JSON document collection table with ID, data column, optional timestamps, and JSON path indexes.",
    group: "json",
    inputSchema: CreateJsonCollectionSchema,
    outputSchema: CreateJsonCollectionOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Create JSON Collection"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input: CreateJsonCollectionInput;
      try {
        input = CreateJsonCollectionSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate table name
        const safeTableName = quoteIdentifier(input.tableName);

        const idCol = input.idColumn ?? "id";
        const dataCol = input.dataColumn ?? "data";
        const sqls: string[] = [];

        // Check if table already exists using PRAGMA table_info which respects schema prefixes
        const parsed = parseTableReference(input.tableName);
        const checkSql = parsed.schema 
          ? `PRAGMA "${parsed.schema.replace(/"/g, '""')}".table_info("${parsed.table.replace(/"/g, '""')}")`
          : `PRAGMA table_info("${parsed.table.replace(/"/g, '""')}")`;
        const checkResult = await adapter.executeReadQuery(checkSql, []);
        const tableExists = checkResult.rows && checkResult.rows.length > 0;
        
        if (tableExists) {
          throw new QueryError(
            `Table '${input.tableName}' already exists`,
            "TABLE_EXISTS",
            {
              suggestion:
                "Use a different table name or drop the existing table first.",
              details: { resourceType: "table", resourceName: input.tableName },
            },
          );
        }

        // Validate all index paths upfront before creating anything
        if (input.indexes) {
          const seenPaths = new Set<string>();
          for (const idx of input.indexes) {
            validateJsonPath(idx.path);
            if (seenPaths.has(idx.path)) {
              throw new ValidationError(
                `Duplicate index path provided: '${idx.path}'`,
                "VALIDATION_ERROR",
                { suggestion: "Remove duplicate index paths from your request." }
              );
            }
            seenPaths.add(idx.path);
          }
        }

        // Build CREATE TABLE
        const columns = [
          `${quoteSingleIdentifier(idCol)} TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16))))`,
          // Use json_type() IS NOT NULL instead of json_valid() to support both text JSON and JSONB
          // ANY affinity prevents SQLite from casting jsonb (BLOB) back to text JSON
          `${quoteSingleIdentifier(dataCol)} ANY NOT NULL CHECK(json_type(${quoteSingleIdentifier(dataCol)}) IS NOT NULL)`,
        ];

        if (input.timestamps) {
          columns.push(`created_at TEXT DEFAULT (datetime('now'))`);
          columns.push(`updated_at TEXT DEFAULT (datetime('now'))`);
        }

        const createSql = `CREATE TABLE IF NOT EXISTS ${safeTableName} (\n  ${columns.join(",\n  ")}\n)`;
        sqls.push(createSql);

        // Pre-compute index statements to validate names
        let indexCount = 0;
        if (input.indexes) {
          const seenIndexes = new Set<string>();
          for (const idx of input.indexes) {
            let indexName =
              idx.name ??
              `idx_${input.tableName}_${idx.path.replace(/[^a-zA-Z0-9_]/g, "_")}`;
              
            if (seenIndexes.has(indexName)) {
              if (idx.name) {
                throw new QueryError(
                  `Duplicate explicit index name provided: '${idx.name}'`,
                  "INDEX_CREATION_FAILED",
                  { suggestion: "Ensure all explicit index names are unique." }
                );
              } else {
                let counter = 1;
                const baseName = indexName;
                while (seenIndexes.has(indexName)) {
                  indexName = `${baseName}_${counter}`;
                  counter++;
                }
              }
            }
            seenIndexes.add(indexName);
            
            const safeIndexName = quoteSingleIdentifier(indexName);
            const safePath = idx.path.replace(/'/g, "''");
            const safeSchema = parsed.schema ? `"${parsed.schema.replace(/"/g, '""')}".` : "";
            const safeTableUnqualified = `"${parsed.table.replace(/"/g, '""')}"`;
            const indexSql = `CREATE INDEX ${safeSchema}${safeIndexName} ON ${safeTableUnqualified}(json_extract(${quoteSingleIdentifier(dataCol)}, '${safePath}'))`;
            sqls.push(indexSql);
            indexCount++;
          }
        }

        // Execute all statements transactionally
        const script = `BEGIN;\n${sqls.join(";\n")};\nCOMMIT;`;
        try {
          await adapter.executeScript(script);
        } catch (err) {
          try {
            await adapter.executeScript("ROLLBACK");
          } catch {
            // Ignore rollback errors
          }
          throw new QueryError(
            `Failed to create collection: ${(err as Error).message}`,
            "COLLECTION_CREATION_FAILED",
            {
              suggestion: "Check your JSON paths and index names.",
              details: { error: (err as Error).message }
            }
          );
        }

        return {
          success: true,
          message: `Created collection '${input.tableName}'${indexCount > 0 ? ` with ${indexCount} index(es)` : ""}`,
          sql: sqls,
          indexCount,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
