import { buildWhereClause } from "../../../../utils/where-clause.js";
import { getUniqueColumnNames, serializeJson } from "./helpers.js";
import { parseJsonValue, isJsonbSupported } from "../../json-utils.js";
import {
  JsonSelectOutputSchema,
  JsonSelectSchema,
  JsonQuerySchema,
  JsonValidatePathSchema,
  AnalyzeJsonSchemaSchema,
} from "../../schemas/json.js";
/**
 * JSON Read Tools
 *
 * Read-only JSON operations: select, query, validate path, analyze schema.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteIdentifier,
  validateJsonPath,
} from "../../../../utils/index.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { validateColumnExists } from "../column-validation.js";
import {
  JsonQueryOutputSchema,
  JsonValidatePathOutputSchema,
  AnalyzeJsonSchemaOutputSchema,
} from "../../schemas/json.js";

import { Buffer } from "node:buffer";

/**
 * Select and extract JSON data
 */
export function createJsonSelectTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_select",
    description: "Select rows and optionally extract specific JSON paths.",
    group: "json",
    inputSchema: JsonSelectSchema,
    outputSchema: JsonSelectOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Select"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;

      try {
        input = JsonSelectSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate names
        const safeTable = quoteIdentifier(input.table);
        const safeColumn = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);

        const isValidExpr = isJsonbSupported() ? `json_error_position(${safeColumn}) = 0` : `json_valid(${safeColumn}) = 1`;

        let selectClause: string;
        let typeAliases: string[] = [];
        if (input.paths && input.paths.length > 0) {
          // Extract specific paths with meaningful column names
          const columnNames = getUniqueColumnNames(input.paths);
          typeAliases = input.paths.map((_, i) => {
            let alias = `__type_${i}`;
            while (columnNames.includes(alias)) {
              alias += "_t";
            }
            return alias;
          });
          const extracts = input.paths.map((path, i) => {
            validateJsonPath(path);
            queryParams.push(path, path, path, path);
            return `CASE WHEN ${isValidExpr} THEN (CASE WHEN typeof(json_extract(${safeColumn}, ?)) = 'blob' THEN json(json_extract(${safeColumn}, ?)) ELSE json_extract(${safeColumn}, ?) END) ELSE NULL END as "${columnNames[i]}", CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) ELSE NULL END as "${typeAliases[i]}"`;
          });
          selectClause = extracts.join(", ");
        } else {
          // Wrap with json() to ensure JSONB binary data is returned as readable text
          // This handles both text JSON (no-op) and JSONB (converts to text)
          // Protected against malformed JSON which would cause json() to throw
          selectClause = `CASE WHEN ${isValidExpr} THEN json(${safeColumn}) ELSE ${safeColumn} END as ${safeColumn}`;
        }

        let sql = `SELECT ${selectClause} FROM ${safeTable}`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        sql += ` LIMIT ${input.limit ?? 100} OFFSET ${input.offset ?? 0}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const parsedRows =
          result.rows?.map((row) => {
            const parsedRow: Record<string, unknown> = {};
            if (input.paths && input.paths.length > 0) {
              const columnNames = getUniqueColumnNames(input.paths);
              for (let i = 0; i < columnNames.length; i++) {
                const colName = columnNames[i];
                const typeAlias = typeAliases[i];
                if (!colName || !typeAlias) continue;
                const typeVal = row[typeAlias];
                let val: unknown = row[colName];
                
                if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
                  val = Buffer.isBuffer(val) ? val.toString('utf8') : Buffer.from(val).toString('utf8');
                }
                
                if (typeVal === 'true') {
                  val = true;
                } else if (typeVal === 'false') {
                  val = false;
                } else if (typeVal !== 'text') {
                  val = parseJsonValue(val);
                }
                parsedRow[colName] = val;
              }
            } else {
              for (const key in row) {
                if (Object.prototype.hasOwnProperty.call(row, key)) {
                  parsedRow[key] = parseJsonValue(row[key]);
                }
              }
            }
            return parsedRow;
          }) ?? [];

        return {
          success: true,
          rowCount: parsedRows.length,
          rows: parsedRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Query JSON with path-based filtering
 */
export function createJsonQueryTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_json_query",
    description: "Query JSON data with path-based filters and projections.",
    group: "json",
    inputSchema: JsonQuerySchema,
    outputSchema: JsonQueryOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("JSON Query"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        input = JsonQuerySchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate names
        const safeTable = quoteIdentifier(input.table);
        const safeColumn = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);

        
        const isValidExpr = isJsonbSupported() ? `json_error_position(${safeColumn}) = 0` : `json_valid(${safeColumn}) = 1`;
        
        // Build select clause with meaningful column names
        let selectClause: string;
        let typeAliases: string[] = [];
        if (input.selectPaths && input.selectPaths.length > 0) {
          const columnNames = getUniqueColumnNames(input.selectPaths);
          typeAliases = input.selectPaths.map((_, i) => {
            let alias = `__type_${i}`;
            while (columnNames.includes(alias)) {
              alias += "_t";
            }
            return alias;
          });
          const extracts = input.selectPaths.map((path, i) => {
            validateJsonPath(path);
            queryParams.push(path, path, path, path);
            return `CASE WHEN ${isValidExpr} THEN (CASE WHEN typeof(json_extract(${safeColumn}, ?)) = 'blob' THEN json(json_extract(${safeColumn}, ?)) ELSE json_extract(${safeColumn}, ?) END) ELSE NULL END as "${columnNames[i]}", CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) ELSE NULL END as "${typeAliases[i]}"`;
          });
          selectClause = extracts.join(", ");
        } else {
          // Wrap with json() to ensure JSONB binary data is returned as text
          selectClause = `CASE WHEN ${isValidExpr} THEN json(${safeColumn}) ELSE ${safeColumn} END as ${safeColumn}`;
        }

        // Build where clause from filters
        const conditions: string[] = [];
        if (
          input.filterPaths !== undefined &&
          input.filterPaths !== null &&
          typeof input.filterPaths === "object" &&
          !Array.isArray(input.filterPaths)
        ) {
          const filterEntries = Object.entries(input.filterPaths ?? {});
          if (filterEntries.length > 50) {
             throw new ValidationError("filterPaths cannot have more than 50 keys to prevent exceeding database variable limits.", "VALIDATION_ERROR");
          }
          for (const [path, value] of filterEntries) {
            if (value === undefined) continue;
            validateJsonPath(path);
            if (value === null) {
              conditions.push(`CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = 'null' ELSE 0 END`);
              queryParams.push(path);
            } else if (value instanceof Date) {
              if (isNaN(value.getTime())) {
                throw new ValidationError("Invalid Date object in filterPaths", "VALIDATION_ERROR", {
                  suggestion: "Ensure all Date objects are valid."
                });
              }
              conditions.push(`CASE WHEN ${isValidExpr} THEN json_extract(${safeColumn}, ?) = ? ELSE 0 END`);
              queryParams.push(path, value.toISOString());
            } else if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
              const bufferVal = Buffer.isBuffer(value) ? value : Buffer.from(value);
              try {
                // Try to parse it as JSON first, in case it's a buffer containing JSON
                const jsonStr = bufferVal.toString('utf8');
                const parsed = JSON.parse(jsonStr) as unknown; // Validate it's proper JSON
                if (parsed === null) {
                  conditions.push(`CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = 'null' ELSE 0 END`);
                  queryParams.push(path);
                } else if (typeof parsed === "string") {
                  conditions.push(`CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = 'text' AND json_extract(${safeColumn}, ?) = ? ELSE 0 END`);
                  queryParams.push(path, path, parsed);
                } else if (typeof parsed === "boolean") {
                  conditions.push(`CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = ? ELSE 0 END`);
                  queryParams.push(path, parsed ? "true" : "false");
                } else if (typeof parsed === "number") {
                  conditions.push(`CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) IN ('integer', 'real') AND json_extract(${safeColumn}, ?) = ? ELSE 0 END`);
                  queryParams.push(path, path, parsed);
                } else {
                  conditions.push(`CASE WHEN ${isValidExpr} THEN (CASE WHEN json_type(${safeColumn}, ?) IN ('object', 'array') THEN json(json_extract(${safeColumn}, ?)) ELSE NULL END) = json(?) ELSE 0 END`);
                  queryParams.push(path, path, jsonStr);
                }
              } catch {
                // If it's malformed or not JSON, treat it as a string
                conditions.push(`CASE WHEN ${isValidExpr} THEN json_extract(${safeColumn}, ?) = ? ELSE 0 END`);
                queryParams.push(path, bufferVal.toString('utf8'));
              }
            } else if (typeof value === "string") {
              conditions.push(`CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = 'text' AND json_extract(${safeColumn}, ?) = ? ELSE 0 END`);
              queryParams.push(path, path, value);
            } else if (typeof value === "boolean") {
              conditions.push(`CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) = ? ELSE 0 END`);
              queryParams.push(path, value ? "true" : "false");
            } else if (typeof value === "number") {
              conditions.push(`CASE WHEN ${isValidExpr} THEN json_type(${safeColumn}, ?) IN ('integer', 'real') AND json_extract(${safeColumn}, ?) = ? ELSE 0 END`);
              queryParams.push(path, path, value);
            } else {
              const jsonStr = serializeJson(value);
              conditions.push(`CASE WHEN ${isValidExpr} THEN (CASE WHEN json_type(${safeColumn}, ?) IN ('object', 'array') THEN json(json_extract(${safeColumn}, ?)) ELSE NULL END) = json(?) ELSE 0 END`);
              queryParams.push(path, path, jsonStr);
            }
          }
        }

        let sql = `SELECT ${selectClause} FROM ${safeTable}`;
        
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            conditions.push(whereSql);
            queryParams.push(...whereParams);
          }
        }

        if (conditions.length > 0) {
          sql += ` WHERE (${conditions.join(") AND (")})`;
        }
        sql += ` LIMIT ${input.limit ?? 100} OFFSET ${input.offset ?? 0}`;

        const result = await adapter.executeReadQuery(sql, queryParams);

        const parsedRows =
          result.rows?.map((row) => {
            const parsedRow: Record<string, unknown> = {};
            if (input.selectPaths && input.selectPaths.length > 0) {
              const columnNames = getUniqueColumnNames(input.selectPaths);
              for (let i = 0; i < columnNames.length; i++) {
                const colName = columnNames[i];
                const typeAlias = typeAliases[i];
                if (!colName || !typeAlias) continue;
                const typeVal = row[typeAlias];
                let val: unknown = row[colName];
                
                if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
                  val = Buffer.isBuffer(val) ? val.toString('utf8') : Buffer.from(val).toString('utf8');
                }
                
                if (typeVal === 'true') {
                  val = true;
                } else if (typeVal === 'false') {
                  val = false;
                } else if (typeVal !== 'text') {
                  val = parseJsonValue(val);
                }
                parsedRow[colName] = val;
              }
            } else {
              for (const key in row) {
                if (Object.prototype.hasOwnProperty.call(row, key)) {
                  parsedRow[key] = parseJsonValue(row[key]);
                }
              }
            }
            return parsedRow;
          }) ?? [];

        return {
          success: true,
          rowCount: parsedRows.length,
          rows: parsedRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Validate a JSON path syntax
 */
export function createJsonValidatePathTool(): ToolDefinition {
  return {
    name: "sqlite_json_validate_path",
    description: "Validate a JSON path syntax without executing a query.",
    group: "json",
    inputSchema: JsonValidatePathSchema,
    outputSchema: JsonValidatePathOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Validate JSON Path"),
    handler: (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = JsonValidatePathSchema.parse(params);
      } catch (error: unknown) {
        return Promise.resolve(formatHandlerError(error));
      }

      const path = input.path;
      const issues: string[] = [];

      // Check for valid path syntax using the shared utility
      try {
        validateJsonPath(path, "path");
      } catch (e: unknown) {
        if (e instanceof Error) {
          issues.push(e.message);
        } else {
          issues.push(String(e));
        }
      }

      return Promise.resolve({
        success: true,
        path,
        valid: issues.length === 0,
        issues: issues.length > 0 ? issues : undefined,
      });
    },
  };
}

/**
 * Analyze JSON schema from column data
 */
export function createAnalyzeJsonSchemaTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_json_analyze_schema",
    description:
      "Analyze JSON data in a column to infer its schema (types, nullability, counts).",
    group: "json",
    inputSchema: AnalyzeJsonSchemaSchema,
    outputSchema: AnalyzeJsonSchemaOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Analyze JSON Schema"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        input = AnalyzeJsonSchemaSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate names
        const safeTable = quoteIdentifier(input.table);
        const safeColumn = quoteIdentifier(input.column);
        await validateColumnExists(adapter, input.table, input.column);

        const isValidExpr = isJsonbSupported() ? `json_error_position(${safeColumn}) = 0` : `json_valid(${safeColumn}) = 1`;

        // Sample rows - safely handle both text JSON and JSONB blobs without aborting on malformed blobs
        const sql = `SELECT CASE WHEN ${isValidExpr} THEN json(${safeColumn}) ELSE NULL END as json_data, ${isValidExpr} as is_valid FROM ${safeTable} LIMIT ${input.sampleSize}`;
        const result = await adapter.executeReadQuery(sql, queryParams);

        // Infer schema
        interface PropertyType { type: string; nullable: boolean; count: number; itemType?: string; properties?: Record<string, PropertyType> }
        const properties: Record<string, PropertyType> = {};
        const objectCounts = new WeakMap<Record<string, PropertyType>, number>();
        objectCounts.set(properties, 0);
        let nullCount = 0;
        let errorCount = 0;
        let rootType = "unknown";
        let rootItemType: string | undefined;

        const rows = result.rows ?? [];
        for (let i = 0; i < rows.length; i++) {
          if (i > 0 && i % 500 === 0) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          const row = rows[i];
          if (!row) continue;
          const jsonData = row["json_data"];
          const isValid = row["is_valid"];
          
          if (isValid === 0) {
            errorCount++;
            continue;
          }
          
          if (jsonData === null || jsonData === undefined) {
            nullCount++;
            continue;
          }

          try {
            const jsonStr = Buffer.isBuffer(jsonData) 
              ? jsonData.toString("utf8") 
              : (jsonData instanceof Uint8Array ? Buffer.from(jsonData).toString("utf8") : jsonData);
            const parsed: unknown =
              typeof jsonStr === "string" ? JSON.parse(jsonStr) : jsonStr;

            if (parsed === null) {
              nullCount++;
              continue;
            }

            let currentRootType: string;
            if (Array.isArray(parsed)) {
              currentRootType = "array";
              if (parsed.length > 0) {
                let currentItemType = "null";
                const len = Math.min(parsed.length, 100);
                for (let j = 0; j < len; j++) {
                  let nextItemType: string;
                  if (parsed[j] === null) {
                    nextItemType = "null";
                  } else if (Array.isArray(parsed[j])) {
                    nextItemType = "array";
                  } else {
                    nextItemType = typeof parsed[j];
                  }
                  
                  if (nextItemType === "string") {
                    const isoDateTimeRegex = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;
                    const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
                    if (isoDateTimeRegex.test(parsed[j] as string)) nextItemType = "datetime";
                    else if (isoDateRegex.test(parsed[j] as string)) nextItemType = "date";
                  }
                  
                  if (currentItemType === "null") {
                    currentItemType = nextItemType;
                  } else if (nextItemType !== "null" && nextItemType !== currentItemType) {
                    currentItemType = "mixed";
                    break;
                  }
                }
                if (!rootItemType || rootItemType === "null") {
                  rootItemType = currentItemType;
                } else if (rootItemType !== currentItemType && currentItemType !== "null") {
                  rootItemType = "mixed";
                }
              }
            } else {
              currentRootType = typeof parsed;
              if (currentRootType === "string") {
                const isoDateTimeRegex = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;
                const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
                if (isoDateTimeRegex.test(parsed as string)) currentRootType = "datetime";
                else if (isoDateRegex.test(parsed as string)) currentRootType = "date";
              }
            }

            if (rootType === "unknown" || rootType === "null") {
              rootType = currentRootType;
            } else if (rootType !== currentRootType && currentRootType !== "null") {
              rootType = "mixed";
            }


            const MAX_DEPTH = 10;
            const analyzeObject = (
              obj: Record<string, unknown>,
              targetProps: Record<string, PropertyType>,
              depth: number
            ): void => {
              objectCounts.set(targetProps, (objectCounts.get(targetProps) ?? 0) + 1);
              if (depth > MAX_DEPTH) return;
              let propCount = Object.keys(targetProps).length;
              for (const key in obj) {
                if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
                if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
                
                if (!(key in targetProps)) {
                  if (propCount >= 100) continue;
                  propCount++;
                }

                const value = obj[key];
                targetProps[key] ??= {
                  type: "unknown",
                  nullable: false,
                  count: 0,
                };
                targetProps[key].count++;

                let valueType: string;
                if (value === null) {
                  valueType = "null";
                  targetProps[key].nullable = true;
                } else if (Array.isArray(value)) {
                  valueType = "array";
                  if (value.length > 0) {
                    let currentItemType = "null";
                    const len = Math.min(value.length, 100);
                    for (let j = 0; j < len; j++) {
                      let nextItemType: string;
                      if (value[j] === null) {
                        nextItemType = "null";
                      } else if (Array.isArray(value[j])) {
                        nextItemType = "array";
                      } else {
                        nextItemType = typeof value[j];
                      }
                      
                      if (nextItemType === "string") {
                        const isoDateTimeRegex = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;
                        const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
                        if (isoDateTimeRegex.test(value[j] as string)) nextItemType = "datetime";
                        else if (isoDateRegex.test(value[j] as string)) nextItemType = "date";
                      }
                      
                      if (currentItemType === "null") {
                        currentItemType = nextItemType;
                      } else if (nextItemType !== "null" && nextItemType !== currentItemType) {
                        currentItemType = "mixed";
                        break;
                      }
                    }
                    if (!targetProps[key].itemType || targetProps[key].itemType === "null") {
                      targetProps[key].itemType = currentItemType;
                    } else if (targetProps[key].itemType !== currentItemType && currentItemType !== "null") {
                      targetProps[key].itemType = "mixed";
                    }
                  }
                } else {
                  valueType = typeof value;
                  if (valueType === "string") {
                    const isoDateTimeRegex = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/;
                    if (isoDateTimeRegex.test(value as string)) {
                      valueType = "datetime";
                    } else {
                      const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
                      if (isoDateRegex.test(value as string)) {
                        valueType = "date";
                      }
                    }
                  }
                }

                if (targetProps[key].type === "unknown" || targetProps[key].type === "null") {
                  targetProps[key].type = valueType;
                } else if (
                  targetProps[key].type !== valueType &&
                  valueType !== "null"
                ) {
                  targetProps[key].type = "mixed";
                }

                if (
                  typeof value === "object" &&
                  value !== null &&
                  !Array.isArray(value)
                ) {
                  targetProps[key].properties ??= {};
                  analyzeObject(value as Record<string, unknown>, targetProps[key].properties, depth + 1);
                } else if (Array.isArray(value)) {
                  const arrValue = value as unknown[];
                  const objectsInArray: Record<string, unknown>[] = [];
                  const collectObjects = (arr: unknown[], currentDepth: number): void => {
                    if (currentDepth > 10) return; // relative depth from here
                    const l = Math.min(arr.length, 100);
                    for (let i = 0; i < l; i++) {
                      if (Array.isArray(arr[i])) {
                        collectObjects(arr[i] as unknown[], currentDepth + 1);
                      } else if (typeof arr[i] === "object" && arr[i] !== null) {
                        objectsInArray.push(arr[i] as Record<string, unknown>);
                      }
                    }
                  };
                  collectObjects(arrValue, 1);
                  for (const item of objectsInArray) {
                    targetProps[key].properties ??= {};
                    analyzeObject(item, targetProps[key].properties, depth + 1);
                  }
                }
              }
            };

            if (
              typeof parsed === "object" &&
              parsed !== null &&
              !Array.isArray(parsed)
            ) {
              analyzeObject(parsed as Record<string, unknown>, properties, 1);
            } else if (Array.isArray(parsed)) {
              const arrParsed = parsed as unknown[];
              const objectsInArray: Record<string, unknown>[] = [];
              const collectObjects = (arr: unknown[], currentDepth: number): void => {
                if (currentDepth > MAX_DEPTH) return;
                const l = Math.min(arr.length, 100);
                for (let i = 0; i < l; i++) {
                  if (Array.isArray(arr[i])) {
                    collectObjects(arr[i] as unknown[], currentDepth + 1);
                  } else if (typeof arr[i] === "object" && arr[i] !== null) {
                    objectsInArray.push(arr[i] as Record<string, unknown>);
                  }
                }
              };
              collectObjects(arrParsed, 1);
              for (const item of objectsInArray) {
                analyzeObject(item, properties, 1);
              }
            }
          } catch {
            errorCount++;
          }
        }

        const sampleSize = result.rows?.length ?? 0;
        const validJsonCount = sampleSize - nullCount - errorCount;

        if (sampleSize > 0 && validJsonCount === 0 && errorCount > 0) {
          throw new ValidationError(
            `Column '${input.column}' does not contain any valid JSON in the sampled rows`,
            "MALFORMED_JSON",
            { suggestion: "Verify that the column contains valid JSON data." }
          );
        }

        // Mark missing properties as nullable (recursively)
        const markNullable = (props: Record<string, PropertyType>, parentCount: number): void => {
          for (const prop of Object.values(props)) {
            if (prop.count < parentCount) {
              prop.nullable = true;
            }
            if (prop.properties) {
              markNullable(prop.properties, objectCounts.get(prop.properties) ?? prop.count);
            }
          }
        };
        
        markNullable(properties, objectCounts.get(properties) ?? (sampleSize - nullCount - errorCount));

        return {
          success: true,
          schema: {
            type: rootType === "unknown" ? "object" : rootType,
            itemType: rootItemType,
            properties,
            sampleSize,
            nullCount,
            errorCount,
          },
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
