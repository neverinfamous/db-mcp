import { CreateTableOutputSchema } from "../../schemas/schema.js";
/**
 * Vector Storage Tool Implementations
 *
 * Create, store, batch store, and delete vectors.
 */

import { parseVector , getJsonArrayValidCondition } from "./helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";

function getUnqualifiedTableName(tableName: string): string {
  const { table } = parseTableReference(tableName);
  return table;
}

import {
  write,
  idempotent,
  destructive,
} from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, validateColumnType, parseTableReference, quoteIdentifier, sanitizeIdentifier } from "../../../../utils/index.js";
import { rowString, rowStringOrNull } from "../../../../utils/row-accessors.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  VectorStoreOutputSchema,
  VectorBatchStoreOutputSchema,
  VectorDeleteOutputSchema,
} from "../../schemas/vector.js";
import {
  VectorStoreSchema,
  VectorCreateTableSchema,
  VectorBatchStoreSchema,
  VectorDeleteSchema,
} from "../../schemas/vector.js";

/**
 * Create a table for vector storage
 */
export function createVectorCreateTableTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_vector_create_table",
    description:
      "Create a table optimized for vector storage with JSON vector column.",
    group: "vector",
    inputSchema: VectorCreateTableSchema,
    outputSchema: CreateTableOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("Create Vector Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorCreateTableSchema.parse(params);

        if (input.dimensions < 1) {
          throw new ValidationError("Dimensions must be at least 1");
        }

        // Validate and sanitize table name (explicitly rejects injection payloads)
        const tableName = sanitizeIdentifier(input.tableName);

        // Check if table already exists
        const unqualifiedName = getUnqualifiedTableName(input.tableName);
        const tableCheck = await adapter.executeReadQuery(
          `SELECT type, name FROM sqlite_master WHERE name COLLATE NOCASE = ? UNION ALL SELECT type, name FROM sqlite_temp_master WHERE name COLLATE NOCASE = ?`,
          [unqualifiedName, unqualifiedName]
        );
        const tableExists = tableCheck.rows && tableCheck.rows.length > 0;

        const { expectedDims, hasDimsColumn } = await validateDimensions(adapter, input.tableName, tableName);
        
        if (tableExists) {
          const objType = rowString(tableCheck.rows?.[0], 'type');
          if (objType !== "table") {
            throw new ValidationError(
              `Cannot create vector table '${input.tableName}' because an object of type '${objType}' already exists with that name`
            );
          }
          if (expectedDims !== undefined && expectedDims !== input.dimensions) {
            throw new ValidationError(
              `Vector table '${input.tableName}' already exists with ${expectedDims} dimensions (requested ${input.dimensions})`
            );
          } else if (expectedDims === undefined) {
            const parsedRef = parseTableReference(input.tableName);
            const pragmaQuery = parsedRef.schema ? `PRAGMA ${quoteIdentifier(parsedRef.schema)}.table_info(${quoteIdentifier(parsedRef.table)})` : `PRAGMA table_info(${quoteIdentifier(parsedRef.table)})`;
            const pragma = await adapter.executeReadQuery(pragmaQuery);
            const cols = Array.isArray(pragma.rows) ? pragma.rows.map(r => typeof r['name'] === 'string' ? r['name'].toLowerCase() : '') : [];
            if (!cols.includes('id') || !cols.includes('vector')) {
              throw new ValidationError(
                `Table '${input.tableName}' already exists but is not a valid vector table (missing 'id' or 'vector' columns)`
              );
            }
            if (!hasDimsColumn) {
              throw new ValidationError(
                `Table '${input.tableName}' already exists but is missing the 'dimensions' column. Cannot ensure requested dimensions.`
              );
            }
          }
        }

        const columns = [
          `id ${input.idType} PRIMARY KEY`,
          "vector TEXT NOT NULL", // JSON array
          `dimensions INTEGER DEFAULT ${input.dimensions}`,
        ];

        if (input.additionalColumns.length > 0) {
          const reservedNames = ["id", "vector", "dimensions"];
          for (const col of input.additionalColumns) {
            if (reservedNames.includes(col.name.toLowerCase())) {
              throw new ValidationError(
                `Column name '${col.name}' is reserved in vector tables`
              );
            }
            const colName = quoteSingleIdentifier(col.name);
            let safeType = "";
            try {
              safeType = validateColumnType(col.type);
              const upperType = safeType.toUpperCase();
              const strictTypes = ["INT", "INTEGER", "REAL", "TEXT", "BLOB", "ANY"];
              if (!strictTypes.includes(upperType)) {
                safeType = "ANY";
              }
            } catch (error: unknown) {
              throw new ValidationError(
                `Invalid type '${col.type}' for column '${col.name}': ${error instanceof Error ? error.message : String(error)}`,
              );
            }
            columns.push(`${colName} ${safeType}`);
          }
        }

        const sql = `CREATE TABLE IF NOT EXISTS ${tableName} (${columns.join(", ")}) STRICT`;

        await adapter.executeQuery(sql);

        return {
          success: true,
          message: `Vector table '${input.tableName}' created with ${input.dimensions} dimensions`,
          sql,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Validate vector dimensions against table schema.
 * Returns expected dimensions and whether the table has a dimensions column.
 */
export async function validateDimensions(
  adapter: SqliteAdapter,
  tableName: string,
  quotedTable: string,
  vectorColumn?: string,
): Promise<{ expectedDims?: number; hasDimsColumn: boolean; inferred: boolean; uniform?: boolean }> {
  let expectedDims: number | undefined;
  let hasDimsColumn = false;
  let inferred = false;

  const { schema, table } = parseTableReference(tableName);
  const schemaPrefix = schema ? `${quoteSingleIdentifier(schema)}.` : "";

  // Safely check for dimensions column using PRAGMA
  const pragmaResult = await adapter.executeReadQuery(
    `PRAGMA ${schemaPrefix}table_info(${quoteSingleIdentifier(table)})`
  );
  
  if (pragmaResult.rows) {
    const dimsCol = pragmaResult.rows.find((r: Record<string, unknown>) => typeof r['name'] === 'string' && r['name'].toLowerCase() === 'dimensions');
    if (dimsCol) {
      hasDimsColumn = true;
      if (dimsCol['dflt_value'] !== undefined && dimsCol['dflt_value'] !== null) {
        // dflt_value might be a string like "'3'" or "3"
        const dfltValueStr = typeof dimsCol['dflt_value'] === 'string' ? dimsCol['dflt_value'] : typeof dimsCol['dflt_value'] === 'number' ? dimsCol['dflt_value'].toString() : '';
        const defaultMatch = /^\s*'?(\d+)'?\s*$/.exec(dfltValueStr);
        if (defaultMatch?.[1]) {
          expectedDims = parseInt(defaultMatch[1], 10);
        }
      }
    }
  }

  // Try DDL-based check first (works even on empty tables)
  let ddlSql: string | undefined;
  if (schema && schema.toLowerCase() !== 'main' && schema.toLowerCase() !== 'temp') {
    const ddlResult = await adapter.executeReadQuery(
      `SELECT sql FROM ${quoteSingleIdentifier(schema)}.sqlite_master WHERE type='table' AND name COLLATE NOCASE = ?`,
      [table],
    );
    ddlSql = rowStringOrNull(ddlResult.rows?.[0], "sql") ?? undefined;
  } else {
    const ddlResult = await adapter.executeReadQuery(
      `SELECT sql FROM sqlite_master WHERE type='table' AND name COLLATE NOCASE = ? UNION ALL SELECT sql FROM sqlite_temp_master WHERE type='table' AND name COLLATE NOCASE = ?`,
      [table, table],
    );
    ddlSql = rowStringOrNull(ddlResult.rows?.[0], "sql") ?? undefined;
  }

  if (ddlSql) {
    if (expectedDims === undefined && vectorColumn) {
      const escapedCol = vectorColumn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const typeMatch = new RegExp(`(?:"|'|\\[|\`)?${escapedCol}(?:"|'|\\]|\`)?\\s+(?:FLOAT32|FLOAT|NUMERIC|VECTOR)\\s*\\(\\s*(\\d+)\\s*\\)`, 'i').exec(ddlSql);
      if (typeMatch?.[1]) {
        expectedDims = parseInt(typeMatch[1], 10);
      }
    }
  }

  // Fallback: check existing row data (only if column exists)
  if (expectedDims === undefined && hasDimsColumn) {
    try {
      const dimCheck = await adapter.executeReadQuery(
        `SELECT dimensions FROM ${quotedTable} WHERE dimensions IS NOT NULL LIMIT 1`,
      );
      const rowDimsVal = dimCheck.rows?.[0]?.["dimensions"];
      if (rowDimsVal !== undefined && rowDimsVal !== null) {
        const parsedDim = Number(rowDimsVal);
        if (Number.isFinite(parsedDim) && parsedDim > 0) {
          expectedDims = Math.floor(parsedDim);
        }
      }
    } catch {
      hasDimsColumn = false;
    }
  }

  // Fallback: infer from existing vector data in the vector column
  if (expectedDims === undefined && vectorColumn) {
    const quotedVecCol = quoteSingleIdentifier(vectorColumn);
    const vecCheck = await adapter.executeReadQuery(
      `SELECT CASE WHEN ${getJsonArrayValidCondition(quotedVecCol)} THEN json(${quotedVecCol}) ELSE ${quotedVecCol} END as _vec FROM ${quotedTable} WHERE ${quotedVecCol} IS NOT NULL LIMIT 50`,
    );
    if (vecCheck.rows && vecCheck.rows.length > 0) {
      let inferredDim: number | undefined;
      let uniform = true;
      for (const row of vecCheck.rows) {
        const rawVec = row["_vec"];
        if (rawVec !== undefined && rawVec !== null) {
          try {
            const parsed = parseVector(rawVec);
            if (parsed.length > 0) {
              if (inferredDim === undefined) {
                inferredDim = parsed.length;
              } else if (inferredDim !== parsed.length) {
                uniform = false;
                break;
              }
            }
          } catch {
            // Not valid format — skip inference, try next row
          }
        }
      }
      if (uniform && inferredDim !== undefined) {
        expectedDims = inferredDim;
        inferred = true;
      }
      return {
        ...(expectedDims !== undefined ? { expectedDims } : {}),
        hasDimsColumn,
        inferred,
        uniform
      };
    }
  }

  return {
    ...(expectedDims !== undefined ? { expectedDims } : {}),
    hasDimsColumn,
    inferred
  };
}

/**
 * Store a vector
 */
export function createVectorStoreTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_store",
    description: "Store or update a vector in the database.",
    group: "vector",
    inputSchema: VectorStoreSchema,
    outputSchema: VectorStoreOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Store Vector"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorStoreSchema.parse(params);

        if (input.vector.length === 0) {
          throw new ValidationError(
            "vector is required and must be a non-empty array of numbers",
          );
        }

        // Validate and quote identifiers
        const table = quoteIdentifier(input.table);
        const idColumn = quoteSingleIdentifier(input.idColumn);
        const vectorColumn = quoteSingleIdentifier(input.vectorColumn);

        // Validate dimensions against table schema
        let hasDimsColumn = false;
        let expectedDims: number | undefined;
        try {
          const dims = await validateDimensions(
            adapter,
            input.table,
            table,
            input.vectorColumn,
          );
          hasDimsColumn = dims.hasDimsColumn;
          expectedDims = dims.expectedDims;
        } catch {
          // Table lacks dimensions column — skip validation
        }

        if (
          expectedDims !== undefined &&
          input.vector.length !== expectedDims
        ) {
          throw new ValidationError(
            `Dimension mismatch: vector has ${input.vector.length} dimensions but table expects ${expectedDims}`,
            "DIMENSION_MISMATCH"
          );
        }

        const vectorJson = JSON.stringify(input.vector);

        let metadataCols = "";
        let metadataVals = "";
        let metadataUpdates = "";
        const metadataParams: unknown[] = [];
        
        if (input.metadata && Object.keys(input.metadata).length > 0) {
          const keys = Object.keys(input.metadata);
          
          const coreCols = new Set(["id", "vector", "dimensions", input.idColumn.toLowerCase(), input.vectorColumn.toLowerCase()]);
          for (const key of keys) {
            if (coreCols.has(key.toLowerCase())) {
              throw new ValidationError(`Metadata key '${key}' conflicts with core column`, "INVALID_METADATA");
            }
          }

          metadataCols = ", " + keys.map(k => quoteSingleIdentifier(k)).join(", ");
          metadataVals = ", " + keys.map(() => "?").join(", ");
          metadataUpdates = ", " + keys.map(k => `${quoteSingleIdentifier(k)} = excluded.${quoteSingleIdentifier(k)}`).join(", ");
          for (const key of keys) {
            let val = input.metadata[key];
            if (val instanceof Date) {
              if (isNaN(val.getTime())) {
                throw new ValidationError(`Invalid date value for metadata key '${key}'`, "VALIDATION_ERROR");
              }
              val = val.toISOString();
            } else if (typeof val === "object" && val !== null) {
              val = JSON.stringify(val);
            }
            metadataParams.push(val);
          }
        }

        // Use UPSERT to atomically insert or update, preserving other columns and avoiding race conditions
        const sql = hasDimsColumn
          ? `INSERT INTO ${table} (${idColumn}, ${vectorColumn}, dimensions${metadataCols}) VALUES (?, ?, ?${metadataVals}) ON CONFLICT(${idColumn}) DO UPDATE SET ${vectorColumn} = excluded.${vectorColumn}, dimensions = excluded.dimensions${metadataUpdates}`
          : `INSERT INTO ${table} (${idColumn}, ${vectorColumn}${metadataCols}) VALUES (?, ?${metadataVals}) ON CONFLICT(${idColumn}) DO UPDATE SET ${vectorColumn} = excluded.${vectorColumn}${metadataUpdates}`;
          
        const sqlParams = hasDimsColumn
          ? [input.id, vectorJson, input.vector.length, ...metadataParams]
          : [input.id, vectorJson, ...metadataParams];

        await adapter.executeWriteQuery(sql, sqlParams);

        return {
          success: true,
          id: input.id,
          dimensions: input.vector.length,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Batch store vectors
 */
export function createVectorBatchStoreTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_vector_batch_store",
    description: "Store multiple vectors in a batch operation.",
    group: "vector",
    inputSchema: VectorBatchStoreSchema,
    outputSchema: VectorBatchStoreOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Batch Store Vectors"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorBatchStoreSchema.parse(params);

        // Validate table exists before early-returning for empty items
        const table = quoteIdentifier(input.table);
        if (input.items.length === 0) {
          const checkSql = `SELECT 1 FROM ${table} LIMIT 0`;
          try {
            await adapter.executeReadQuery(checkSql, []);
          } catch {
             throw new ResourceNotFoundError(
              `Table '${input.table}' does not exist`,
              "TABLE_NOT_FOUND",
              { resourceType: "table", resourceName: input.table }
            );
          }
          return {
            success: true,
            stored: 0,
            message: "No items provided",
          };
        }

        const idColumn = quoteSingleIdentifier(input.idColumn);
        const vectorColumn = quoteSingleIdentifier(input.vectorColumn);

        // Validate dimensions against table schema
        let hasDimsColumn = false;
        let expectedDims: number | undefined;
        try {
          const dims = await validateDimensions(
            adapter,
            input.table,
            table,
            input.vectorColumn,
          );
          hasDimsColumn = dims.hasDimsColumn;
          expectedDims = dims.expectedDims;
        } catch {
          // Table lacks dimensions column — skip validation
        }

        if (input.items.length > 0 && expectedDims === undefined) {
          const firstItem = input.items[0];
          if (firstItem) {
            expectedDims = firstItem.vector.length;
          }
        }

        if (expectedDims !== undefined) {
          for (let i = 0; i < input.items.length; i++) {
            const item = input.items[i];
            if (item && item.vector.length !== expectedDims) {
              throw new ValidationError(
                `Dimension mismatch at item[${i}]: vector has ${item.vector.length} dimensions but table expects ${expectedDims}`,
                "DIMENSION_MISMATCH"
              );
            }
          }
        }

        let stored = 0;

        const coreCols = new Set(["id", "vector", "dimensions", input.idColumn.toLowerCase(), input.vectorColumn.toLowerCase()]);

        // Group items by their exact metadata keys to perform exact updates
        const groups = new Map<string, typeof input.items>();
        for (const item of input.items) {
          if (item.metadata) {
            for (const key of Object.keys(item.metadata)) {
              if (coreCols.has(key.toLowerCase())) {
                throw new ValidationError(`Metadata key '${key}' conflicts with core column`, "INVALID_METADATA");
              }
              const val = item.metadata[key];
              if (val instanceof Date) {
                if (isNaN(val.getTime())) {
                  throw new ValidationError(`Invalid date value for metadata key '${key}'`, "VALIDATION_ERROR");
                }
              }
            }
          }
          const keys = item.metadata ? Object.keys(item.metadata).sort() : [];
          const groupKey = JSON.stringify(keys);
          if (!groups.has(groupKey)) {
            groups.set(groupKey, []);
          }
          const groupItems = groups.get(groupKey);
          if (groupItems) {
            groupItems.push(item);
          }
        }
        
        const isTxnSupported = adapter.getCapabilities().transactions;
        let inTxn = false;
        if (isTxnSupported) {
          try {
            await adapter.executeWriteQuery("BEGIN IMMEDIATE;");
            inTxn = true;
          } catch {
            // Already in a transaction, or BEGIN not supported
          }
        }
        
        try {
          for (const [groupKey, items] of groups.entries()) {
            const rawKeys: unknown = JSON.parse(groupKey);
            const metadataKeysArr = Array.isArray(rawKeys) ? rawKeys.filter((k): k is string => typeof k === "string") : [];
            for (const key of metadataKeysArr) {
              if (coreCols.has(key.toLowerCase())) {
                throw new ValidationError(`Metadata key '${key}' conflicts with core column`, "INVALID_METADATA");
              }
            }
            
            let metadataCols = "";
            let metadataUpdates = "";
            
            const escapePath = (k: string): string => JSON.stringify(k).replace(/'/g, "''");
            
            if (metadataKeysArr.length > 0) {
              metadataCols = ", " + metadataKeysArr.map(k => quoteSingleIdentifier(k)).join(", ");
              metadataUpdates = ", " + metadataKeysArr.map(k => `${quoteSingleIdentifier(k)} = excluded.${quoteSingleIdentifier(k)}`).join(", ");
            }

            // Use json_each to execute the batch in a single atomic statement per group
            let selectCols = `json_extract(value, '$.id'), json_extract(value, '$.vector')`;
            if (hasDimsColumn) {
               selectCols += `, json_array_length(json_extract(value, '$.vector'))`;
            }
            
            for (const key of metadataKeysArr) {
               selectCols += `, json_extract(value, '$.metadata.${escapePath(key)}')`;
            }
            
            const sql = hasDimsColumn
              ? `INSERT INTO ${table} (${idColumn}, ${vectorColumn}, dimensions${metadataCols}) SELECT ${selectCols} FROM json_each(?) WHERE true ON CONFLICT(${idColumn}) DO UPDATE SET ${vectorColumn} = excluded.${vectorColumn}, dimensions = excluded.dimensions${metadataUpdates}`
              : `INSERT INTO ${table} (${idColumn}, ${vectorColumn}${metadataCols}) SELECT ${selectCols} FROM json_each(?) WHERE true ON CONFLICT(${idColumn}) DO UPDATE SET ${vectorColumn} = excluded.${vectorColumn}${metadataUpdates}`;
              
            await adapter.executeWriteQuery(sql, [JSON.stringify(items)]);
            stored += items.length;
          }

          if (inTxn) {
            await adapter.executeWriteQuery("COMMIT;");
          }
        } catch (error: unknown) {
          if (inTxn) {
            try {
              await adapter.executeWriteQuery("ROLLBACK;");
            } catch {
              // Ignore rollback errors
            }
          }
          throw error;
        }

        return {
          success: true,
          stored,
          dimensions: input.items[0]?.vector.length,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Delete vectors by ID
 */
export function createVectorDeleteTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_delete",
    description: "Delete vectors by their IDs.",
    group: "vector",
    inputSchema: VectorDeleteSchema,
    outputSchema: VectorDeleteOutputSchema,
    requiredScopes: ["write"],
    annotations: destructive("Delete Vectors"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorDeleteSchema.parse(params);

        if (input.ids.length === 0) {
          const table = quoteIdentifier(input.table);
          const idCol = quoteSingleIdentifier(input.idColumn);
          const checkSql = `SELECT ${idCol} FROM ${table} LIMIT 0`;
          await adapter.executeReadQuery(checkSql, []);
          return {
            success: true,
            deleted: 0,
          };
        }

        // Validate and quote identifiers
        const table = quoteIdentifier(input.table);
        const idColumn = quoteSingleIdentifier(input.idColumn);

        // Parameterized to prevent SQL injection, using json_each to bypass variables limit
        const sql = `DELETE FROM ${table} WHERE ${idColumn} IN (SELECT value FROM json_each(?))`;
        const result = await adapter.executeWriteQuery(sql, [JSON.stringify(input.ids)]);

        return {
          success: true,
          deleted: result.rowsAffected,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
