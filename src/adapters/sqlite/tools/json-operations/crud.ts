import { buildWhereClause } from "../../../../utils/where-clause.js";
import {
  JsonSetOutputSchema,
  JsonRemoveOutputSchema,
  ValidateJsonSchema,
  JsonExtractSchema,
  JsonSetSchema,
  JsonRemoveSchema,
} from "../../schemas/json.js";
/**
 * JSON CRUD Tools
 *
 * Basic JSON operations: validate, extract, set, remove, type, array-length.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly, write } from "../../../../utils/annotations.js";
import {
  quoteIdentifier,
  validateJsonPath,
} from "../../../../utils/index.js";
import { validateColumnExists } from "../column-validation.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
} from "../../../../utils/errors/index.js";
import {
  JsonValidOutputSchema,
  JsonExtractOutputSchema,
  JsonTypeOutputSchema,
  JsonArrayLengthOutputSchema,
} from "../../schemas/json.js";
import {
  JsonTypeSchema,
  JsonArrayLengthSchema,
  JsonArrayAppendSchema,
} from "../../schemas/json.js";

import { serializeJson } from "../json-helpers/helpers.js";

import { Buffer } from "node:buffer";

/**
 * Validate JSON string
 */
export function createValidateJsonTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_valid",
    description: "Check if a string is valid JSON.",
    group: "json",
    inputSchema: ValidateJsonSchema,
    outputSchema: JsonValidOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Validate JSON"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;

      try {
        input = ValidateJsonSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const useJsonb = isJsonbSupported();
        const sql = useJsonb
          ? `SELECT json_valid(?) as valid, json_error_position(?) as pos`
          : `SELECT json_valid(?) as valid`;
        const queryParams = useJsonb ? [input.json, input.json] : [input.json];
        const result = await adapter.executeReadQuery(sql, queryParams);
        const isValid = result.rows?.[0]?.["valid"] === 1;
        
        let message = isValid ? "Valid JSON" : "Invalid JSON";
        if (!isValid && useJsonb) {
          const pos = result.rows?.[0]?.["pos"];
          if (typeof pos === "number" && pos > 0) {
            message = `Invalid JSON at character ${pos}`;
          }
        }
        
        return {
          success: true,
          valid: isValid,
          message,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Extract value from JSON
 */
export function createJsonExtractTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_extract",
    description:
      "Extract a value from a JSON column at the specified path using json_extract().",
    group: "json",
    inputSchema: JsonExtractSchema,
    outputSchema: JsonExtractOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Extract"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        input = JsonExtractSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        validateJsonPath(input.path);
        // Validate and quote identifiers
        const table = quoteIdentifier(input.table);
        const column = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);

        const isValidExpr = isJsonbSupported() ? `json_error_position(${column}) = 0` : `json_valid(${column}) = 1`;
        let sql = `SELECT CASE WHEN ${isValidExpr} THEN json_extract(${column}, ?) ELSE NULL END as value, CASE WHEN ${column} IS NULL THEN NULL WHEN ${isValidExpr} THEN json_type(${column}, ?) ELSE 'invalid' END as type FROM ${table}`;
        queryParams.push(input.path, input.path);
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        
        sql += ` LIMIT ?`;
        queryParams.push(input.limit);

        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          values: result.rows?.map((r) => {
            const type = r["type"];
            let val = r["value"];
            
            if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
              val = Buffer.isBuffer(val) ? val.toString('utf8') : Buffer.from(val).toString('utf8');
            }
            
            if (type === null) return null;
            if (type === "null") return null;
            if (type === "true") return true;
            if (type === "false") return false;
            if (type === "text") return val;
            if (type === "object" || type === "array") {
              try {
                return typeof val === "string" ? (JSON.parse(val) as unknown) : val;
              } catch {
                return val;
              }
            }
            return val;
          }),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Set value in JSON
 */
export function createJsonSetTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_set",
    description:
      "Set a value at a JSON path using json_set(). Creates path if it does not exist.",
    group: "json",
    inputSchema: JsonSetSchema,
    outputSchema: JsonSetOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSON Set"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        input = JsonSetSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate and quote identifiers
        const table = quoteIdentifier(input.table);
        const column = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);
        const sets: { path: string; value: unknown }[] = [];
        if (input.path !== undefined && input.value !== undefined) {
          sets.push({ path: input.path, value: input.value });
        }
        if (input.sets && input.sets.length > 0) {
          sets.push(...input.sets);
        }
        if (sets.length === 0) {
          throw new ValidationError("Must provide path/value or sets array", "VALIDATION_ERROR");
        }
        
        sets.forEach(set => validateJsonPath(set.path));

        const { sql: whereSqlBuilder, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
        let whereSql = whereSqlBuilder;

        if (input.expectedVersion === undefined) {
          try {
            const sqlCheck = `SELECT m.name as tableName FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.name = ? AND lower(p.name) = '_version' LIMIT 1`;
            const versionCheck = await adapter.executeReadQuery(sqlCheck, [input.table]);
            if (versionCheck.rows && versionCheck.rows.length > 0 && versionCheck.rows[0]) {
              const tableName = versionCheck.rows[0]["tableName"] as string;
              return formatHandlerError(
                new ConflictError(
                  `expectedVersion is required when updating versioned table '${tableName}'`,
                  "CONFLICT_ERROR",
                  {
                    conflictType: "missing_expected_version",
                    suggestion: "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                  }
                )
              );
            }
          } catch {
            // ignore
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

        // We only use the first path to decide the default object type if column is null
        const firstPath = sets[0]?.path ?? "$";
        const isArrayPath = firstPath.startsWith('$[');
        const defaultJson = isArrayPath ? '[]' : '{}';

        const versionUpdate = input.expectedVersion !== undefined ? ", _version = _version + 1" : "";
        let sql: string;
        
        const placeholders = sets.map(() => "?, json(?)").join(", ");
        
        if (isJsonbSupported()) {
          sql = `UPDATE ${table} SET ${column} = CASE WHEN typeof(${column}) = 'blob' THEN jsonb_set(ifnull(nullif(nullif(${column}, ''), X''), '${defaultJson}'), ${placeholders}) ELSE json_set(ifnull(nullif(nullif(${column}, ''), X''), '${defaultJson}'), ${placeholders}) END${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`;
          
          sets.forEach(s => queryParams.push(s.path, serializeJson(s.value)));
          sets.forEach(s => queryParams.push(s.path, serializeJson(s.value)));
          queryParams.push(...whereParams);
        } else {
          sql = `UPDATE ${table} SET ${column} = json_set(ifnull(nullif(nullif(${column}, ''), X''), '${defaultJson}'), ${placeholders})${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`;
          sets.forEach(s => queryParams.push(s.path, serializeJson(s.value)));
          queryParams.push(...whereParams);
        }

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

        return {
          success: true,
          message: `Set value(s) at ${sets.map(s => s.path).join(", ")} in ${table}.${column}`,
          rowsAffected: result.rowsAffected,
          ...(result.rowsAffected === 0
            ? {
                warning:
                  "No rows matched the WHERE clause — no changes were made",
              }
            : {}),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Remove value from JSON
 */
export function createJsonRemoveTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_remove",
    description: "Remove a value at a JSON path using json_remove().",
    group: "json",
    inputSchema: JsonRemoveSchema,
    outputSchema: JsonRemoveOutputSchema,
    requiredScopes: ["write"],
    annotations: write("JSON Remove"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        input = JsonRemoveSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate and quote identifiers
        const table = quoteIdentifier(input.table);
        const column = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);
        const paths: string[] = [];
        if (input.path !== undefined) {
          paths.push(input.path);
        }
        if (input.paths && input.paths.length > 0) {
          paths.push(...input.paths);
        }
        if (paths.length === 0) {
          throw new ValidationError("Must provide path or paths array", "VALIDATION_ERROR");
        }
        paths.forEach(p => validateJsonPath(p));

        // validateWhereClause() removed
        const { sql: whereSqlBuilder, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
        let whereSql = whereSqlBuilder;
        
        if (input.expectedVersion === undefined) {
          try {
            const sqlCheck = `SELECT m.name as tableName FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.name = ? AND lower(p.name) = '_version' LIMIT 1`;
            const versionCheck = await adapter.executeReadQuery(sqlCheck, [input.table]);
            if (versionCheck.rows && versionCheck.rows.length > 0 && versionCheck.rows[0]) {
              const tableName = versionCheck.rows[0]["tableName"] as string;
              return formatHandlerError(
                new ConflictError(
                  `expectedVersion is required when updating versioned table '${tableName}'`,
                  "CONFLICT_ERROR",
                  {
                    conflictType: "missing_expected_version",
                    suggestion: "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                  }
                )
              );
            }
          } catch {
            // ignore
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

        const safeCol = `nullif(nullif(${column}, ''), X'')`;
        const versionUpdate = input.expectedVersion !== undefined ? ", _version = _version + 1" : "";
        let sql: string;
        
        const placeholders = paths.map(() => "?").join(", ");
        
        if (isJsonbSupported()) {
          sql = `UPDATE ${table} SET ${column} = CASE WHEN typeof(${column}) = 'blob' THEN jsonb_remove(${safeCol}, ${placeholders}) ELSE json_remove(${safeCol}, ${placeholders}) END${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`;
          queryParams.push(...paths, ...paths, ...whereParams);
        } else {
          sql = `UPDATE ${table} SET ${column} = json_remove(${safeCol}, ${placeholders})${versionUpdate}${whereSql ? " WHERE " + whereSql : ""}`;
          queryParams.push(...paths, ...whereParams);
        }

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

        return {
          success: true,
          message: `Removed value(s) at ${paths.join(", ")} from ${table}.${column}`,
          rowsAffected: result.rowsAffected,
          ...(result.rowsAffected === 0
            ? {
                warning:
                  "No rows matched the WHERE clause — no changes were made",
              }
            : {}),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Get JSON value type
 */
export function createJsonTypeTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_type",
    description:
      "Get the JSON type (null, true, false, integer, real, text, array, object) at a path.",
    group: "json",
    inputSchema: JsonTypeSchema,
    outputSchema: JsonTypeOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Type"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        input = JsonTypeSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate and quote identifiers
        const table = quoteIdentifier(input.table);
        const column = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);

        const path = input.path ?? "$";
        validateJsonPath(path);

        const isValidExpr = isJsonbSupported() ? `json_error_position(${column}) = 0` : `json_valid(${column}) = 1`;
        let sql = `SELECT CASE WHEN ${column} IS NULL THEN NULL WHEN ${isValidExpr} THEN json_type(${column}, ?) ELSE 'invalid' END as type FROM ${table}`;
        queryParams.push(path);
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        
        sql += ` LIMIT ?`;
        queryParams.push(input.limit);

        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          types: result.rows?.map((r) => r["type"]),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Get JSON array length
 */
export function createJsonArrayLengthTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_array_length",
    description: "Get the length of a JSON array at the specified path.",
    group: "json",
    inputSchema: JsonArrayLengthSchema,
    outputSchema: JsonArrayLengthOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Array Length"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        input = JsonArrayLengthSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate and quote identifiers
        const table = quoteIdentifier(input.table);
        const column = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);

        const path = input.path ?? "$";
        validateJsonPath(path);

        const isValidExpr = isJsonbSupported() ? `json_error_position(${column}) = 0` : `json_valid(${column}) = 1`;
        let sql = `SELECT CASE WHEN ${isValidExpr} THEN json_array_length(${column}, ?) ELSE NULL END as length FROM ${table}`;
        queryParams.push(path);
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        
        sql += ` LIMIT ?`;
        queryParams.push(input.limit);

        const result = await adapter.executeReadQuery(sql, queryParams);

        return {
          success: true,
          rowCount: result.rows?.length ?? 0,
          lengths: result.rows?.map((r) => r["length"]),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Append to JSON array
 */
export function createJsonArrayAppendTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_array_append",
    description: "Append a value to a JSON array using json_insert().",
    group: "json",
    inputSchema: JsonArrayAppendSchema,
    outputSchema: JsonSetOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Array Append"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        input = JsonArrayAppendSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate and quote identifiers
        const table = quoteIdentifier(input.table);
        const column = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);
        const path = input.path ?? "$";
        validateJsonPath(path);

        if (input.value === undefined) {
          throw new ValidationError(
            "Missing required parameter: value",
            "VALIDATION_ERROR",
            {
              suggestion: "Provide a value to append.",
            },
          );
        }

        const valueJson = serializeJson(input.value);
        // validateWhereClause() removed
        const { sql: whereSqlBuilder, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
        let whereSql = whereSqlBuilder;

        if (input.expectedVersion === undefined) {
          try {
            const sqlCheck = `SELECT m.name as tableName FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.name = ? AND lower(p.name) = '_version' LIMIT 1`;
            const versionCheck = await adapter.executeReadQuery(sqlCheck, [input.table]);
            if (versionCheck.rows && versionCheck.rows.length > 0 && versionCheck.rows[0]) {
              const tableName = versionCheck.rows[0]["tableName"] as string;
              return formatHandlerError(
                new ConflictError(
                  `expectedVersion is required when updating versioned table '${tableName}'`,
                  "CONFLICT_ERROR",
                  {
                    conflictType: "missing_expected_version",
                    suggestion: "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                  }
                )
              );
            }
          } catch {
            // ignore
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

        let cleanPath = path;
        if (path.endsWith('[#]')) {
          cleanPath = path.slice(0, -3);
          if (cleanPath === '') cleanPath = '$';
        }

        const isArrayPath = cleanPath.startsWith('$[') || cleanPath === '$';
        const defaultObj = isArrayPath ? '[]' : '{}';
        const safeCol = `ifnull(nullif(nullif(${column}, ''), X''), '${defaultObj}')`;
        const isValidExpr = isJsonbSupported() ? `json_error_position(${safeCol}) = 0` : `json_valid(${safeCol}) = 1`;
        const checkSql = `SELECT count(*) as count FROM ${table} WHERE ${isValidExpr} AND json_type(${safeCol}, ?) NOT IN ('array') AND json_type(${safeCol}, ?) IS NOT NULL${whereSql ? " AND (" + whereSql + ")" : ""}`;
        const checkParams = [cleanPath, cleanPath, ...whereParams];
        const checkResult = await adapter.executeReadQuery(checkSql, checkParams);
        const row = checkResult.rows?.[0];
        
        if (row && typeof row === "object" && "count" in row && typeof (row as { count?: unknown }).count === "number" && (row as { count: number }).count > 0) {
          throw new ValidationError(
            `Target path ${cleanPath} is not an array in one or more matching rows`,
            "VALIDATION_ERROR",
            { suggestion: "Ensure the path points to a JSON array or does not exist." }
          );
        }

        const versionUpdate = input.expectedVersion !== undefined ? ", _version = _version + 1" : "";
        const finalWhere = whereSql ? ` WHERE (${whereSql})` : ``;

        
        const arrayPath = cleanPath === '$' ? '$[#]' : `${cleanPath}[#]`;
        
        let sql: string;
        if (isJsonbSupported()) {
          sql = `UPDATE ${table} SET ${column} = CASE WHEN typeof(${column}) = 'blob' THEN jsonb_insert(${safeCol}, ?, json(?)) ELSE json_insert(${safeCol}, ?, json(?)) END${versionUpdate}${finalWhere}`;
          queryParams.push(arrayPath, valueJson, arrayPath, valueJson, ...whereParams);
        } else {
          sql = `UPDATE ${table} SET ${column} = json_insert(${safeCol}, ?, json(?))${versionUpdate}${finalWhere}`;
          queryParams.push(arrayPath, valueJson, ...whereParams);
        }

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

        return {
          success: true,
          message: `Appended to ${path} in ${table}.${column}`,
          rowsAffected: result.rowsAffected,
          ...(result.rowsAffected === 0
            ? {
                warning:
                  "No rows matched the WHERE clause — no changes were made",
              }
            : {}),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Get JSON object keys
 */
