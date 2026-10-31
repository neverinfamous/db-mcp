import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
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
  quoteSingleIdentifier,
  unquoteIdentifier,
  validateJsonPath,
  parseTableReference,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
  QueryError,
  ConflictError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import {
  quoteTableColumn,
  normalizeConvenienceConditions,
} from "../core/convenience.js";
import { normalizeBindValue } from "../core/bind-values.js";

import { serializeJson } from "./helpers.js";
import {
  isRowidAlias,
  resolveDottedTableColumnParam,
  unwrapSinglePathParam,
  unwrapSingleStringFields,
} from "../json-operations/helpers.js";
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
        let aliasedParams = unwrapSingleStringFields(
          preprocessTableParams(
            resolveAliases(params, {
              tableName: "table",
              name: "table",
              tbl: "table",
              columnName: "column",
              col: "column",
              field: "column",
              jsonColumn: "column",
              dataColumn: "column",
              value: "data",
              json: "data",
              document: "data",
              doc: "data",
              additionalColumns: "otherColumns",
              extraColumns: "otherColumns",
            }),
          ),
          ["table", "column"],
        );
        aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          aliasedParams,
        );
        input = JsonInsertSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        let tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
        );
        if (tableError) {
          const parsedShift = parseTableReference(input.table);
          if (
            parsedShift.schema !== undefined &&
            parsedShift.schema !== "" &&
            !["main", "temp"].includes(parsedShift.schema.toLowerCase()) &&
            parsedShift.table !== ""
          ) {
            const candidateTblError = await validateConvenienceTableExists(
              adapter,
              parsedShift.schema,
            );
            if (!candidateTblError) {
              try {
                await validateColumnExists(
                  adapter,
                  parsedShift.schema,
                  parsedShift.table,
                );
                if (
                  input.otherColumns === undefined &&
                  isRecord(input.data)
                ) {
                  // Recover from 4-arg insert(table, column, stringData, otherColumns)
                  // where table.column was combined as schema.table
                  input = {
                    table: parsedShift.schema,
                    column: parsedShift.table,
                    data: input.column,
                    otherColumns: input.data,
                  };
                  tableError = null;
                } else {
                  // Recover from 3-arg insert(table, column, { column: ..., data: ... })
                  const reconstructedDoc: Record<string, unknown> = {
                    column: input.column,
                    data: input.data,
                    ...(input.otherColumns ? { otherColumns: input.otherColumns } : {}),
                  };
                  if (isRecord(params)) {
                    for (const [k, v] of Object.entries(params)) {
                      if (k !== "table" && !(k in reconstructedDoc)) {
                        reconstructedDoc[k] = v;
                      }
                    }
                  }
                  input = {
                    table: parsedShift.schema,
                    column: parsedShift.table,
                    data: reconstructedDoc,
                  };
                  tableError = null;
                }
              } catch {
                // Not a valid column on candidateTbl; preserve original tableError
              }
            }
          } else if (parsedShift.schema === undefined) {
            const cleanSchema = unquoteIdentifier(input.table.trim()).trim();
            const cleanTbl = unquoteIdentifier(input.column.trim()).trim();
            if (
              cleanSchema !== "" &&
              cleanTbl !== "" &&
              !["main", "temp"].includes(cleanSchema.toLowerCase())
            ) {
              const isSimple =
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchema) &&
                /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTbl);
              const candidateQualified = isSimple
                ? `${cleanSchema}.${cleanTbl}`
                : `"${cleanSchema.replace(/"/g, '""')}"."${cleanTbl.replace(/"/g, '""')}"`;
              const attachedTblError = await validateConvenienceTableExists(
                adapter,
                candidateQualified,
              );
              if (!attachedTblError) {
                try {
                  if (
                    typeof input.data === "string" &&
                    input.otherColumns !== undefined
                  ) {
                    await validateColumnExists(
                      adapter,
                      candidateQualified,
                      input.data,
                    );
                    input = {
                      table: candidateQualified,
                      column: input.data,
                      data: input.otherColumns,
                    };
                    tableError = null;
                  } else if (isRecord(input.data)) {
                    const reAliased = unwrapSingleStringFields(
                      resolveAliases(
                        { ...input.data, table: candidateQualified },
                        {
                          columnName: "column",
                          col: "column",
                          field: "column",
                          jsonColumn: "column",
                          dataColumn: "column",
                          value: "data",
                          json: "data",
                          document: "data",
                          doc: "data",
                          additionalColumns: "otherColumns",
                          extraColumns: "otherColumns",
                        },
                      ),
                      ["table", "column"],
                    );
                    const candidateInput = JsonInsertSchema.parse(reAliased);
                    await validateColumnExists(
                      adapter,
                      candidateInput.table,
                      candidateInput.column,
                    );
                    input = candidateInput;
                    tableError = null;
                  }
                } catch {
                  // Preserve original tableError
                }
              }
            }
          }
          if (tableError) return tableError;
        }

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );
        const safeTable = resolvedTarget.safeTable;
        const rawSafeMainCol = quoteTableColumn(
          input.column,
          resolvedTarget.table,
          resolvedTarget.schema,
        );
        if (unquoteIdentifier(rawSafeMainCol).toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot manually insert JSON into _version column. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }
        const resolvedMainCol = await validateColumnExists(
          adapter,
          input.table,
          input.column,
        );
        const safeColumn = quoteSingleIdentifier(resolvedMainCol);
        const normalizedMainCol = resolvedMainCol.toLowerCase();

        if (normalizedMainCol === "_version") {
          throw new ValidationError(
            "Cannot manually insert JSON into _version column. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }

        const generatedCols = new Set<string>();
        try {
          const tableTypeInfo = await adapter.executeReadQuery(
            "SELECT type, strict FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
            [resolvedTarget.table, resolvedTarget.schema],
          );
          const resolvedTableRow = tableTypeInfo.rows?.[0];
          const tableType = resolvedTableRow?.["type"];
          if (tableType === "virtual" || tableType === "shadow") {
            throw new ValidationError(
              `Cannot insert JSON into a ${tableType} table`,
              "VALIDATION_ERROR",
            );
          }
          const isStrict = Number(resolvedTableRow?.["strict"] ?? 0) === 1;
          const colXInfo = await adapter.executeReadQuery(
            "SELECT name, type, hidden FROM pragma_table_xinfo(?, ?)",
            [resolvedTarget.table, resolvedTarget.schema],
          );
          for (const row of colXInfo.rows ?? []) {
            const cName = typeof row["name"] === "string" ? row["name"] : "";
            const cHidden = Number(row["hidden"] ?? 0);
            if (cHidden === 2 || cHidden === 3) {
              generatedCols.add(cName.toLowerCase());
            }
            if (cName.toLowerCase() === normalizedMainCol) {
              if (cHidden === 2 || cHidden === 3) {
                throw new ValidationError(
                  `Cannot insert into generated column '${resolvedMainCol}'`,
                  "GENERATED_COLUMN_MODIFICATION",
                );
              }
              const colDeclaredType =
                isStrict && typeof row["type"] === "string"
                  ? row["type"].trim().toUpperCase()
                  : "";
              if (
                isStrict &&
                (colDeclaredType === "INT" ||
                  colDeclaredType === "INTEGER" ||
                  colDeclaredType === "REAL")
              ) {
                throw new ValidationError(
                  `Cannot insert JSON into '${resolvedMainCol}' (${colDeclaredType}) in STRICT table '${resolvedTarget.table}'. STRICT numeric columns cannot store TEXT or BLOB JSON values.`,
                  "DATATYPE_MISMATCH",
                );
              }
            }
          }
        } catch (metaErr: unknown) {
          if (metaErr instanceof ValidationError) {
            throw metaErr;
          }
        }

        if (input.data === undefined) {
          throw new ValidationError(
            "Missing required parameter: data",
            "VALIDATION_ERROR",
            {
              suggestion: "Provide JSON data to insert.",
            },
          );
        }

        validateNoNullByteKeys(input.data);
        const valueJson = serializeJson(input.data);
        const useJsonb = isJsonbSupported();
        let sql: string;
        let sqlTextFallback: string;

        if (input.otherColumns && Object.keys(input.otherColumns).length > 0) {
          const keys = Object.keys(input.otherColumns);
          const safeKeys: string[] = [];
          const seenOtherCols = new Set<string>();

          queryParams.push(valueJson); // first parameter is the json string
          for (const key of keys) {
            const rawSafeKey = quoteTableColumn(
              key,
              resolvedTarget.table,
              resolvedTarget.schema,
            );
            const preNormalizedKey = unquoteIdentifier(rawSafeKey).toLowerCase();

            if (preNormalizedKey === "_version") {
              throw new ValidationError(
                "Cannot manually set _version column in otherColumns. It is managed automatically by OCC triggers.",
                "VALIDATION_ERROR",
              );
            }

            const resolvedOtherCol = await validateColumnExists(
              adapter,
              input.table,
              key,
            );
            const safeKey = quoteSingleIdentifier(resolvedOtherCol);
            const normalizedKey = resolvedOtherCol.toLowerCase();

            if (normalizedKey === normalizedMainCol) {
              throw new ValidationError(
                `otherColumns cannot contain the primary JSON column '${input.column}' (found '${key}')`,
                "VALIDATION_ERROR",
                {
                  suggestion:
                    "Remove the primary JSON column from otherColumns.",
                },
              );
            }
            if (normalizedKey === "_version") {
              throw new ValidationError(
                "Cannot manually set _version column in otherColumns. It is managed automatically by OCC triggers.",
                "VALIDATION_ERROR",
              );
            }
            if (generatedCols.has(normalizedKey)) {
              throw new ValidationError(
                `Cannot insert into generated column '${resolvedOtherCol}' in otherColumns`,
                "GENERATED_COLUMN_MODIFICATION",
              );
            }
            if (seenOtherCols.has(normalizedKey)) {
              throw new ValidationError(
                `Duplicate column '${key}' in otherColumns`,
                "VALIDATION_ERROR",
                {
                  suggestion:
                    "Provide each column at most once in otherColumns.",
                },
              );
            }
            seenOtherCols.add(normalizedKey);

            const rawVal = input.otherColumns[key];
            if (typeof rawVal === "function" || typeof rawVal === "symbol") {
              throw new ValidationError(
                `Unsupported value type for column '${key}' in otherColumns`,
                "VALIDATION_ERROR",
              );
            }
            validateNoNullByteKeys(rawVal);
            safeKeys.push(safeKey);
            queryParams.push(normalizeBindValue(rawVal));
          }

          const placeholders = safeKeys.map(() => "?");
          const allCols = [safeColumn, ...safeKeys].join(", ");

          sqlTextFallback = `INSERT INTO ${safeTable} (${allCols}) VALUES (json(?), ${placeholders.join(", ")})`;
          sql = useJsonb
            ? `INSERT INTO ${safeTable} (${allCols}) VALUES (jsonb(?), ${placeholders.join(", ")})`
            : sqlTextFallback;
        } else {
          sqlTextFallback = `INSERT INTO ${safeTable} (${safeColumn}) VALUES (json(?))`;
          sql = useJsonb
            ? `INSERT INTO ${safeTable} (${safeColumn}) VALUES (jsonb(?))`
            : sqlTextFallback;
          queryParams.push(valueJson);
        }

        let result;
        try {
          result = await adapter.executeWriteQuery(sql, queryParams);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          if (
            useJsonb &&
            /cannot store BLOB value in TEXT column|CHECK constraint failed/i.test(
              msg,
            )
          ) {
            result = await adapter.executeWriteQuery(
              sqlTextFallback,
              queryParams,
            );
          } else {
            throw err;
          }
        }

        const response: Record<string, unknown> = {
          success: true,
          message: `Inserted new row into ${input.table}.${input.column}`,
          rowsAffected: result.rowsAffected,
        };

        if (result.lastInsertId !== undefined) {
          response["lastInsertRowid"] = Number(result.lastInsertId);
        } else if ("lastInsertRowid" in result) {
          const res: Record<string, unknown> =
            typeof result === "object" && result !== null ? { ...result } : {};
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

function validateJsonUpdatePath(path: string): void {
  validateJsonPath(path);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (unquotedPath.includes("[*]")) {
    throw new ValidationError(
      "SQLite json_update does not support wildcard '[*]' paths. Specify a concrete array index like $[0] or $[#-1].",
      "INVALID_JSON_PATH",
    );
  }
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      "SQLite json_update does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.",
      "INVALID_JSON_PATH",
    );
  }
  if (unquotedPath.includes("[#]")) {
    throw new ValidationError(
      "SQLite json_update only updates existing paths and does not support '[#]' append paths. Use $[#-1] to update the last element, or sqlite_json_array_append to append.",
      "INVALID_JSON_PATH",
    );
  }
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
        let aliasedParams = unwrapSingleStringFields(
          preprocessTableParams(
            resolveAliases(params, {
              tableName: "table",
              name: "table",
              tbl: "table",
              columnName: "column",
              col: "column",
              field: "column",
              jsonColumn: "column",
              dataColumn: "column",
              jsonPath: "path",
              paths: "path",
              targetPath: "path",
              objectPath: "path",
              arrayPath: "path",
              newValue: "value",
              data: "value",
              condition: "conditions",
              filter: "conditions",
              where: "whereClause",
              version: "expectedVersion",
            }),
          ),
          ["table", "column"],
        );
        aliasedParams = unwrapSinglePathParam(aliasedParams);
        aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          aliasedParams,
        );
        if (isRecord(aliasedParams)) {
          const target: Record<string, unknown> = { ...aliasedParams };
          if (typeof target["conditions"] === "string") {
            try {
              const parsed = JSON.parse(target["conditions"]) as unknown;
              if (!Array.isArray(parsed) && !isRecord(parsed)) {
                target["whereClause"] = target["conditions"];
                delete target["conditions"];
              }
            } catch {
              target["whereClause"] = target["conditions"];
              delete target["conditions"];
            }
          } else if (
            target["whereClause"] !== undefined &&
            (Array.isArray(target["whereClause"]) ||
              isRecord(target["whereClause"]))
          ) {
            target["conditions"] = target["whereClause"];
            delete target["whereClause"];
          }
          aliasedParams = target;
        }
        input = JsonUpdateSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );
        const safeTable = resolvedTarget.safeTable;
        const rawSafeMainCol = quoteTableColumn(
          input.column,
          resolvedTarget.table,
          resolvedTarget.schema,
        );
        if (unquoteIdentifier(rawSafeMainCol).toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot manually update _version column. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }
        const resolvedMainCol = await validateColumnExists(
          adapter,
          input.table,
          input.column,
        );
        const safeColumn = quoteSingleIdentifier(resolvedMainCol);

        if (resolvedMainCol.toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot manually update _version column. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }

        try {
          const tableTypeInfo = await adapter.executeReadQuery(
            "SELECT type, strict FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
            [resolvedTarget.table, resolvedTarget.schema],
          );
          const resolvedTableRow = tableTypeInfo.rows?.[0];
          const tableType = resolvedTableRow?.["type"];
          if (tableType === "virtual" || tableType === "shadow") {
            throw new ValidationError(
              `Cannot update JSON in a ${tableType} table`,
              "VALIDATION_ERROR",
            );
          }
          const isStrict = Number(resolvedTableRow?.["strict"] ?? 0) === 1;
          const colXInfo = await adapter.executeReadQuery(
            "SELECT type, hidden FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?)",
            [resolvedTarget.table, resolvedTarget.schema, resolvedMainCol],
          );
          const colInfoRow = colXInfo.rows?.[0];
          const colHidden = Number(colInfoRow?.["hidden"] ?? 0);
          if (colHidden === 2 || colHidden === 3) {
            throw new ValidationError(
              `Cannot update generated column '${resolvedMainCol}'`,
              "GENERATED_COLUMN_MODIFICATION",
            );
          }
          const colDeclaredType =
            isStrict && typeof colInfoRow?.["type"] === "string"
              ? colInfoRow["type"].trim().toUpperCase()
              : "";
          if (
            isStrict &&
            (colDeclaredType === "INT" ||
              colDeclaredType === "INTEGER" ||
              colDeclaredType === "REAL")
          ) {
            throw new ValidationError(
              `Cannot update JSON in '${resolvedMainCol}' (${colDeclaredType}) in STRICT table '${resolvedTarget.table}'. STRICT numeric columns cannot store TEXT or BLOB JSON values.`,
              "DATATYPE_MISMATCH",
            );
          }
        } catch (metaErr: unknown) {
          if (metaErr instanceof ValidationError) {
            throw metaErr;
          }
        }

        // Validate JSON path format
        validateJsonUpdatePath(input.path);

        if (input.value === undefined) {
          throw new ValidationError(
            "Missing required parameter: value",
            "VALIDATION_ERROR",
            {
              suggestion: "Provide a value to update.",
            },
          );
        }

        validateNoNullByteKeys(input.value);
        const valueJson = serializeJson(input.value);

        const resolvedColMap = new Map<string, string>();
        if (input.conditions) {
          for (const cond of input.conditions) {
            if (!cond.isExpression) {
              quoteTableColumn(
                cond.column,
                resolvedTarget.table,
                resolvedTarget.schema,
              );
              try {
                const resolvedCondCol = await validateColumnExists(
                  adapter,
                  input.table,
                  cond.column,
                );
                resolvedColMap.set(cond.column, resolvedCondCol);
              } catch (colErr: unknown) {
                if (
                  isRowidAlias(
                    cond.column,
                    resolvedTarget.table,
                    resolvedTarget.schema,
                  )
                ) {
                  try {
                    const safeRowidCol = quoteTableColumn(
                      cond.column,
                      resolvedTarget.table,
                      resolvedTarget.schema,
                    );
                    await adapter.executeReadQuery(
                      `SELECT ${safeRowidCol} FROM ${safeTable} LIMIT 0`,
                    );
                  } catch {
                    throw colErr;
                  }
                } else {
                  throw colErr;
                }
              }
            }
          }
        }
        const normalizedConditions = input.conditions
          ? normalizeConvenienceConditions(
              input.conditions,
              resolvedTarget.table,
              resolvedColMap,
              resolvedTarget.schema,
            )
          : undefined;
        const { sql: whereSqlBuilder, params: whereParams } = buildWhereClause(
          normalizedConditions,
          getWhereClause(input),
        );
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
                  suggestion:
                    "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                },
              ),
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
              {
                suggestion:
                  "Remove expectedVersion from your request, or add a _version column to the table.",
              },
            );
          }
          whereSql = whereSql
            ? `(${whereSql}) AND typeof(_version) = 'integer' AND _version = ?`
            : `typeof(_version) = 'integer' AND _version = ?`;
          whereParams.push(input.expectedVersion);
        }

        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let jsonValidCheck = `COALESCE(json_valid(${safeColumn}), 0) = 1`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match && isJsonbSupported()) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            jsonValidCheck = `COALESCE(json_valid(${safeColumn}, 9), 0) = 1`;
          }
        }

        const pathExistsExpr = `(CASE WHEN ${jsonValidCheck} THEN json_type(${safeColumn}, ?) ELSE NULL END IS NOT NULL)`;
        const fullWhere = whereSql
          ? `(${whereSql}) AND ${pathExistsExpr}`
          : pathExistsExpr;
        let sql: string;
        const versionUpdate =
          input.expectedVersion !== undefined ? ", _version = _version + 1" : "";

        if (isJsonbSupported()) {
          sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN typeof(${safeColumn}) = 'blob' AND length(${safeColumn}) > 0 THEN jsonb_replace(${safeColumn}, ?, json(?)) ELSE json_replace(${safeColumn}, ?, json(?)) END${versionUpdate}`;
          sql += ` WHERE ${fullWhere}`;
          queryParams.push(
            input.path,
            valueJson,
            input.path,
            valueJson,
            ...whereParams,
            input.path,
          );
        } else {
          sql = `UPDATE ${safeTable} SET ${safeColumn} = json_replace(${safeColumn}, ?, json(?))${versionUpdate}`;
          sql += ` WHERE ${fullWhere}`;
          queryParams.push(input.path, valueJson, ...whereParams, input.path);
        }

        const result = await adapter.executeWriteQuery(sql, queryParams);

        if (result.rowsAffected === 0 && input.expectedVersion !== undefined) {
          return formatHandlerError(
            new ConflictError(
              `Version conflict, row not found, or JSON path '${input.path}' does not exist. expectedVersion ${input.expectedVersion} was provided but 0 rows were affected.`,
              "CONFLICT_ERROR",
              {
                conflictType: "version_mismatch_or_not_found_or_path_missing",
                suggestion:
                  "Verify the row exists, the version matches, and the JSON path exists.",
              },
            ),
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

function validateNoNullByteKeys(
  val: unknown,
  seen = new WeakSet(),
): void {
  if (val === null || typeof val !== "object" || ArrayBuffer.isView(val)) {
    return;
  }
  if (seen.has(val)) return;
  seen.add(val);
  if (Array.isArray(val)) {
    for (const item of val) {
      validateNoNullByteKeys(item, seen);
    }
    return;
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    for (const item of val as Iterable<unknown>) {
      validateNoNullByteKeys(item, seen);
    }
    return;
  }
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    for (const [k, v] of val as Iterable<[unknown, unknown]>) {
      if (typeof k === "string" && k.includes("\x00")) {
        throw new ValidationError(
          "JSON object keys cannot contain null bytes",
          "INVALID_JSON_PATH",
          {
            suggestion: "Remove null bytes (\\x00) from JSON object keys.",
          },
        );
      }
      validateNoNullByteKeys(v, seen);
    }
    return;
  }
  for (const [k, v] of Object.entries(val)) {
    if (k.includes("\x00")) {
      throw new ValidationError(
        "JSON object keys cannot contain null bytes",
        "INVALID_JSON_PATH",
        {
          suggestion: "Remove null bytes (\\x00) from JSON object keys.",
        },
      );
    }
    validateNoNullByteKeys(v, seen);
  }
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
        let aliasedParams = unwrapSingleStringFields(
          preprocessTableParams(
            resolveAliases(params, {
              tableName: "table",
              name: "table",
              tbl: "table",
              columnName: "column",
              col: "column",
              field: "column",
              jsonColumn: "column",
              dataColumn: "column",
              merge_data: "mergeData",
              data: "mergeData",
              patch: "mergeData",
              value: "mergeData",
              values: "mergeData",
              object: "mergeData",
              json: "mergeData",
              doc: "mergeData",
              document: "mergeData",
              condition: "conditions",
              filter: "conditions",
              where: "whereClause",
              version: "expectedVersion",
              deepMerge: "deep",
              recursive: "deep",
            }),
          ),
          ["table", "column"],
        );
        if (isRecord(aliasedParams)) {
          const target: Record<string, unknown> = { ...aliasedParams };
          if (typeof target["conditions"] === "string") {
            try {
              const parsed = JSON.parse(target["conditions"]) as unknown;
              if (!Array.isArray(parsed) && !isRecord(parsed)) {
                target["whereClause"] = target["conditions"];
                delete target["conditions"];
              }
            } catch {
              target["whereClause"] = target["conditions"];
              delete target["conditions"];
            }
          } else if (
            target["whereClause"] !== undefined &&
            (Array.isArray(target["whereClause"]) ||
              isRecord(target["whereClause"]))
          ) {
            target["conditions"] = target["whereClause"];
            delete target["whereClause"];
          }
          aliasedParams = target;
        }
        input = JsonMergeSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
        );
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
        );
        const safeTable = resolvedTarget.safeTable;
        const rawSafeMainCol = quoteTableColumn(
          input.column,
          resolvedTarget.table,
          resolvedTarget.schema,
        );
        if (unquoteIdentifier(rawSafeMainCol).toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot manually merge into _version column. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }
        const resolvedMainCol = await validateColumnExists(
          adapter,
          input.table,
          input.column,
        );
        const safeColumn = quoteSingleIdentifier(resolvedMainCol);

        if (resolvedMainCol.toLowerCase() === "_version") {
          throw new ValidationError(
            "Cannot manually merge into _version column. It is managed automatically by OCC triggers.",
            "VALIDATION_ERROR",
          );
        }

        let isStrictBlobColumn = false;
        try {
          const tableTypeInfo = await adapter.executeReadQuery(
            "SELECT type, strict FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
            [resolvedTarget.table, resolvedTarget.schema],
          );
          const resolvedTableRow = tableTypeInfo.rows?.[0];
          const tableType = resolvedTableRow?.["type"];
          if (tableType === "virtual" || tableType === "shadow") {
            throw new ValidationError(
              `Cannot merge JSON in a ${tableType} table`,
              "VALIDATION_ERROR",
            );
          }
          const isStrict = Number(resolvedTableRow?.["strict"] ?? 0) === 1;
          const colXInfo = await adapter.executeReadQuery(
            "SELECT type, hidden FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?)",
            [resolvedTarget.table, resolvedTarget.schema, resolvedMainCol],
          );
          const colInfoRow = colXInfo.rows?.[0];
          const colHidden = Number(colInfoRow?.["hidden"] ?? 0);
          if (colHidden === 2 || colHidden === 3) {
            throw new ValidationError(
              `Cannot merge into generated column '${resolvedMainCol}'`,
              "GENERATED_COLUMN_MODIFICATION",
            );
          }
          const colDeclaredType =
            isStrict && typeof colInfoRow?.["type"] === "string"
              ? colInfoRow["type"].trim().toUpperCase()
              : "";
          if (isStrict && colDeclaredType !== "") {
            if (
              colDeclaredType === "INT" ||
              colDeclaredType === "INTEGER" ||
              colDeclaredType === "REAL"
            ) {
              throw new ValidationError(
                `Cannot merge JSON into '${resolvedMainCol}' (${colDeclaredType}) in STRICT table '${resolvedTarget.table}'. STRICT numeric columns cannot store TEXT or BLOB JSON values.`,
                "DATATYPE_MISMATCH",
              );
            }
            if (colDeclaredType === "BLOB") {
              isStrictBlobColumn = true;
            }
          }
        } catch (metaErr: unknown) {
          if (metaErr instanceof ValidationError) {
            throw metaErr;
          }
        }

        if (input.mergeData === undefined) {
          throw new ValidationError(
            "Missing required parameter: mergeData",
            "VALIDATION_ERROR",
            {
              suggestion: "Provide JSON data to merge.",
            },
          );
        }

        validateNoNullByteKeys(input.mergeData);
        const mergeJson = serializeJson(input.mergeData);

        const resolvedColMap = new Map<string, string>();
        if (input.conditions) {
          for (const cond of input.conditions) {
            if (!cond.isExpression) {
              quoteTableColumn(
                cond.column,
                resolvedTarget.table,
                resolvedTarget.schema,
              );
              try {
                const resolvedCondCol = await validateColumnExists(
                  adapter,
                  input.table,
                  cond.column,
                );
                resolvedColMap.set(cond.column, resolvedCondCol);
              } catch (colErr: unknown) {
                if (
                  isRowidAlias(
                    cond.column,
                    resolvedTarget.table,
                    resolvedTarget.schema,
                  )
                ) {
                  try {
                    const safeRowidCol = quoteTableColumn(
                      cond.column,
                      resolvedTarget.table,
                      resolvedTarget.schema,
                    );
                    await adapter.executeReadQuery(
                      `SELECT ${safeRowidCol} FROM ${safeTable} LIMIT 0`,
                    );
                  } catch {
                    throw colErr;
                  }
                } else {
                  throw colErr;
                }
              }
            }
          }
        }
        const normalizedConditions = input.conditions
          ? normalizeConvenienceConditions(
              input.conditions,
              resolvedTarget.table,
              resolvedColMap,
              resolvedTarget.schema,
            )
          : undefined;

        // Use json_patch for deep merge (RFC 7396) or json_set for shallow merge
        const { sql: whereSqlBuilder, params: whereParams } = buildWhereClause(
          normalizedConditions,
          getWhereClause(input),
        );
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
                  suggestion:
                    "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                },
              ),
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
              {
                suggestion:
                  "Remove expectedVersion from your request, or add a _version column to the table.",
              },
            );
          }
          whereSql = whereSql
            ? `(${whereSql}) AND typeof(_version) = 'integer' AND _version = ?`
            : `typeof(_version) = 'integer' AND _version = ?`;
          whereParams.push(input.expectedVersion);
        }

        const baseCondition = `1=1`;
        let sql: string;
        const versionUpdate =
          input.expectedVersion !== undefined ? ", _version = _version + 1" : "";
        const nonEmptyCol = `nullif(nullif(${safeColumn}, ''), X'')`;
        const safeCol = `ifnull(${nonEmptyCol}, '{}')`;
        const health =
          typeof adapter.getHealth === "function"
            ? await adapter.getHealth()
            : { version: "3.46.0" };
        const version = health.version || "0.0.0";
        let jsonValidCheck = `(json_valid(${safeCol}) = 1)`;
        const match = /^(\d+)\.(\d+)/.exec(version);
        if (match && isJsonbSupported()) {
          const major = parseInt(match[1] || "0", 10);
          const minor = parseInt(match[2] || "0", 10);
          if (major > 3 || (major === 3 && minor >= 45)) {
            jsonValidCheck = `(json_valid(${safeCol}, 9) = 1)`;
          }
        }

        // Deep merge -> use json_patch
        if (input.deep) {
          if (isJsonbSupported()) {
            if (isStrictBlobColumn) {
              sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE jsonb_patch(COALESCE(${nonEmptyCol}, jsonb('{}')), json(?)) END${versionUpdate}`;
              queryParams.push(mergeJson);
            } else {
              sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} WHEN typeof(${safeColumn}) = 'blob' AND length(${safeColumn}) > 0 THEN jsonb_patch(COALESCE(${nonEmptyCol}, jsonb('{}')), json(?)) ELSE json_patch(COALESCE(${nonEmptyCol}, '{}'), json(?)) END${versionUpdate}`;
              queryParams.push(mergeJson, mergeJson);
            }
          } else {
            sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE json_patch(COALESCE(${nonEmptyCol}, '{}'), json(?)) END${versionUpdate}`;
            queryParams.push(mergeJson);
          }
        } else {
          // Shallow merge -> use json_set on top-level keys
          const keys = Object.keys(input.mergeData).filter(
            (k) => input.mergeData[k] !== undefined,
          );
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
              {
                suggestion:
                  "Use deep: true to merge larger objects, or update in smaller batches.",
              },
            );
          }

          const isJsonb = isJsonbSupported();

          // Chunk json_set calls to avoid SQLite 127 argument limit
          let setExpr = `CASE WHEN json_type(${nonEmptyCol}) = 'object' THEN ${safeColumn} ELSE '{}' END`;
          let setExprBlob = `CASE WHEN json_type(${nonEmptyCol}) = 'object' THEN ${safeColumn} ELSE jsonb('{}') END`;
          const chunkParams: unknown[] = [];
          for (let i = 0; i < keys.length; i += 60) {
            const chunk = keys.slice(i, i + 60);
            setExpr = `json_set(${setExpr}`;
            if (isJsonb) setExprBlob = `jsonb_set(${setExprBlob}`;

            for (const key of chunk) {
              const val = input.mergeData[key];
              const valJson = serializeJson(val);
              const safeKey = key.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
              setExpr += `, ?, json(?)`;
              if (isJsonb) setExprBlob += `, ?, json(?)`;
              chunkParams.push(`$."${safeKey}"`);
              chunkParams.push(valJson);
            }
            setExpr += `)`;
            if (isJsonb) setExprBlob += `)`;
          }

          if (isJsonb) {
            if (isStrictBlobColumn) {
              sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE ${setExprBlob} END${versionUpdate}`;
              queryParams.push(...chunkParams);
            } else {
              sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} WHEN typeof(${safeColumn}) = 'blob' AND length(${safeColumn}) > 0 THEN ${setExprBlob} ELSE ${setExpr} END${versionUpdate}`;
              queryParams.push(...chunkParams, ...chunkParams);
            }
          } else {
            sql = `UPDATE ${safeTable} SET ${safeColumn} = CASE WHEN COALESCE(${jsonValidCheck}, 0) = 0 THEN ${safeColumn} ELSE ${setExpr} END${versionUpdate}`;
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
              },
            ),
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
      let unwrappedParams: unknown;
      try {
        const resolvedObj = resolveAliases(params, {
          table: "tableName",
          table_name: "tableName",
          tbl: "tableName",
          name: "tableName",
          collection: "tableName",
          collectionName: "tableName",
          collection_name: "tableName",
          database: "schema",
          db: "schema",
          alias: "schema",
          id: "idColumn",
          idCol: "idColumn",
          id_column: "idColumn",
          pk: "idColumn",
          primaryKey: "idColumn",
          primary_key: "idColumn",
          data: "dataColumn",
          dataCol: "dataColumn",
          data_column: "dataColumn",
          column: "dataColumn",
          columnName: "dataColumn",
          column_name: "dataColumn",
          jsonColumn: "dataColumn",
          json_column: "dataColumn",
          col: "dataColumn",
          timestamp: "timestamps",
          withTimestamps: "timestamps",
          with_timestamps: "timestamps",
          includeTimestamps: "timestamps",
          include_timestamps: "timestamps",
          index: "indexes",
          paths: "indexes",
          indexPaths: "indexes",
          index_paths: "indexes",
          indexedPaths: "indexes",
          indexed_paths: "indexes",
          path: "indexes",
          jsonPath: "indexes",
        });
        unwrappedParams = unwrapSingleStringFields(resolvedObj, [
          "tableName",
          "idColumn",
          "dataColumn",
          "schema",
        ]);
        let aliasedParams: unknown = unwrappedParams;
        if (isRecord(unwrappedParams)) {
          const rawSchemaVal = unwrappedParams["schema"];
          const rawTableVal = unwrappedParams["tableName"];
          if (
            typeof rawSchemaVal === "string" &&
            typeof rawTableVal === "string" &&
            rawTableVal.trim() !== ""
          ) {
            const rawSchemaTrimmed = rawSchemaVal.trim();
            const rawTableTrimmed = rawTableVal.trim();
            const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
            const rawTable = unquoteIdentifier(rawTableTrimmed);
            if (rawSchemaTrimmed === "" || rawSchema.trim() === "") {
              aliasedParams = {
                ...unwrappedParams,
                tableName: `"".${rawTableTrimmed}`,
              };
            } else {
              const parsedRef = parseTableReference(rawTableTrimmed);
              if (parsedRef.schema === undefined) {
                const isSimple =
                  /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema) &&
                  /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable);
                aliasedParams = {
                  ...unwrappedParams,
                  tableName: isSimple
                    ? `${rawSchema}.${rawTable}`
                    : `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`,
                };
              } else if (
                parsedRef.schema === "" ||
                parsedRef.schema.toLowerCase() !== rawSchema.toLowerCase()
              ) {
                aliasedParams = {
                  ...unwrappedParams,
                  tableName: `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`,
                };
              }
            }
          }
        }
        input = CreateJsonCollectionSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        // Validate table name and resolve optional schema vs literal dotted table name
        const rawUnquoted = unquoteIdentifier(input.tableName);
        if (rawUnquoted.trim().length === 0) {
          throw new ValidationError(
            "Invalid identifier: must be a non-empty string",
            "INVALID_IDENTIFIER",
          );
        }
        quoteSingleIdentifier(rawUnquoted);

        const parsed = parseTableReference(input.tableName);
        if (parsed.schema !== undefined) {
          if (parsed.table.trim() === "") {
            quoteSingleIdentifier("");
          }
          quoteSingleIdentifier(parsed.table);
          if (
            parsed.schema !== "" ||
            /^(""|''|``|\[\])\./.test(input.tableName.trim())
          ) {
            if (parsed.schema.trim() === "") {
              quoteSingleIdentifier("");
            }
            quoteSingleIdentifier(parsed.schema);
          }
        }

        let resolvedSchema: string | undefined;
        let actualTableName: string;
        if (parsed.schema === "") {
          resolvedSchema = undefined;
          actualTableName = rawUnquoted;
        } else if (parsed.schema !== undefined) {
          let isKnownSchema =
            parsed.schema.toLowerCase() === "main" ||
            parsed.schema.toLowerCase() === "temp";
          if (!isKnownSchema) {
            try {
              const dbListResult = await adapter.executeReadQuery(
                "PRAGMA database_list",
                [],
              );
              isKnownSchema = (dbListResult.rows ?? []).some(
                (r) =>
                  typeof r["name"] === "string" &&
                  r["name"].toLowerCase() === parsed.schema?.toLowerCase(),
              );
            } catch {
              isKnownSchema = false;
            }
          }
          if (isKnownSchema) {
            resolvedSchema = parsed.schema;
            actualTableName = parsed.table;
          } else {
            resolvedSchema = undefined;
            actualTableName = rawUnquoted;
          }
        } else {
          resolvedSchema = undefined;
          actualTableName = parsed.table;
          if (
            isRecord(unwrappedParams) &&
            unwrappedParams["schema"] === undefined &&
            typeof unwrappedParams["idColumn"] === "string" &&
            unwrappedParams["idColumn"].trim() !== "" &&
            !["main", "temp"].includes(rawUnquoted.toLowerCase())
          ) {
            try {
              const dbListResult = await adapter.executeReadQuery(
                "PRAGMA database_list",
                [],
              );
              const isAttachedDb = (dbListResult.rows ?? []).some(
                (r) =>
                  typeof r["name"] === "string" &&
                  r["name"].toLowerCase() === rawUnquoted.toLowerCase(),
              );
              if (isAttachedDb) {
                const shiftedTableRaw = unwrappedParams["idColumn"].trim();
                const shiftedTableUnquoted =
                  unquoteIdentifier(shiftedTableRaw);
                if (shiftedTableUnquoted.trim().length === 0) {
                  throw new ValidationError(
                    "Invalid identifier: must be a non-empty string",
                    "INVALID_IDENTIFIER",
                  );
                }
                quoteSingleIdentifier(shiftedTableUnquoted);
                resolvedSchema = rawUnquoted;
                actualTableName = shiftedTableUnquoted;
                const shiftedIdCol =
                  typeof unwrappedParams["dataColumn"] === "string" &&
                  unwrappedParams["dataColumn"].trim() !== ""
                    ? unwrappedParams["dataColumn"].trim()
                    : "id";
                input = {
                  ...input,
                  tableName: `${rawUnquoted}.${shiftedTableUnquoted}`,
                  idColumn: shiftedIdCol,
                  dataColumn: "data",
                };
              } else if (unwrappedParams["dataColumn"] === undefined) {
                const candidateSchemaUnquoted = unquoteIdentifier(
                  unwrappedParams["idColumn"].trim(),
                ).trim();
                const isCandidateSchema =
                  candidateSchemaUnquoted.toLowerCase() === "main" ||
                  candidateSchemaUnquoted.toLowerCase() === "temp" ||
                  (dbListResult.rows ?? []).some(
                    (r) =>
                      typeof r["name"] === "string" &&
                      r["name"].toLowerCase() ===
                        candidateSchemaUnquoted.toLowerCase(),
                  );
                if (isCandidateSchema && candidateSchemaUnquoted !== "") {
                  quoteSingleIdentifier(candidateSchemaUnquoted);
                  resolvedSchema = candidateSchemaUnquoted;
                  actualTableName = rawUnquoted;
                  input = {
                    ...input,
                    tableName: `${candidateSchemaUnquoted}.${rawUnquoted}`,
                    idColumn: "id",
                  };
                }
              }
            } catch (err: unknown) {
              if (err instanceof ValidationError) throw err;
            }
          }
        }

        if (actualTableName.toLowerCase().startsWith("sqlite_")) {
          throw new ValidationError(
            `Object name reserved for internal use: '${actualTableName}'`,
            "VALIDATION_ERROR",
          );
        }

        const safeTableName = resolvedSchema
          ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(actualTableName)}`
          : quoteSingleIdentifier(actualTableName);

        const splitFirstUnquotedDot = (ref: string): string | undefined => {
          let inQuote: string | null = null;
          for (let i = 0; i < ref.length; i++) {
            const ch = ref[i];
            if (inQuote) {
              if (ch === inQuote) {
                if (i + 1 < ref.length && ref[i + 1] === inQuote) {
                  i++;
                } else {
                  inQuote = null;
                }
              } else if (inQuote === "[" && ch === "]") {
                inQuote = null;
              }
            } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
              inQuote = ch;
            } else if (ch === ".") {
              return ref.slice(i + 1).trim();
            }
          }
          return undefined;
        };

        const resolveCollectionCol = (rawColInput: string): string => {
          const trimmedCol = rawColInput.trim();
          const rawUnquoted = unquoteIdentifier(trimmedCol);
          const tablePrefix = `${actualTableName.toLowerCase()}.`;
          const colParsed = parseTableReference(trimmedCol);
          if (colParsed.schema !== undefined && colParsed.schema !== "") {
            if (colParsed.table.trim() === "") {
              quoteSingleIdentifier("");
            }
            const rawRest = splitFirstUnquotedDot(trimmedCol) ?? colParsed.table;
            if (
              colParsed.schema.toLowerCase() === actualTableName.toLowerCase() &&
              parseTableReference(rawRest).schema === undefined
            ) {
              return colParsed.table;
            }
            if (
              rawUnquoted.toLowerCase().startsWith(tablePrefix) &&
              rawUnquoted.length > tablePrefix.length
            ) {
              const rem = rawUnquoted.slice(tablePrefix.length).trim();
              if (rem !== "" && parseTableReference(rem).schema === undefined) {
                return unquoteIdentifier(rem);
              }
            }
            const effectiveSchema = (resolvedSchema ?? "main").toLowerCase();
            if (colParsed.schema.toLowerCase() === effectiveSchema) {
              const innerParsed = parseTableReference(rawRest);
              if (
                innerParsed.schema !== undefined &&
                innerParsed.schema !== "" &&
                innerParsed.schema.toLowerCase() ===
                  actualTableName.toLowerCase() &&
                innerParsed.table.trim() !== ""
              ) {
                return innerParsed.table;
              }
              const innerUnquoted = unquoteIdentifier(rawRest);
              if (
                innerUnquoted.toLowerCase().startsWith(tablePrefix) &&
                innerUnquoted.length > tablePrefix.length
              ) {
                const rem = innerUnquoted.slice(tablePrefix.length).trim();
                if (
                  rem !== "" &&
                  parseTableReference(rem).schema === undefined
                ) {
                  return unquoteIdentifier(rem);
                }
              }
            }
            throw new ValidationError(
              `Column qualifier in '${rawColInput}' does not match table '${actualTableName}'`,
              "VALIDATION_ERROR",
            );
          }
          return rawUnquoted;
        };

        const idCol = resolveCollectionCol(input.idColumn ?? "id");
        const dataCol = resolveCollectionCol(input.dataColumn ?? "data");
        if (idCol.trim().length === 0 || dataCol.trim().length === 0) {
          throw new ValidationError(
            "Invalid identifier: must be a non-empty string",
            "INVALID_IDENTIFIER",
          );
        }
        if (idCol.trim().toLowerCase() === dataCol.trim().toLowerCase()) {
          throw new ValidationError(
            "dataColumn: idColumn and dataColumn cannot have the same name",
            "VALIDATION_ERROR",
          );
        }
        if (input.timestamps) {
          const reserved = ["created_at", "updated_at"];
          if (
            reserved.includes(idCol.trim().toLowerCase()) ||
            reserved.includes(dataCol.trim().toLowerCase())
          ) {
            throw new ValidationError(
              "idColumn: idColumn and dataColumn cannot be named 'created_at' or 'updated_at' when timestamps are enabled",
              "VALIDATION_ERROR",
            );
          }
        }
        const safeIdCol = quoteSingleIdentifier(idCol);
        const safeDataCol = quoteSingleIdentifier(dataCol);
        const sqls: string[] = [];

        // Check if table or view already exists using PRAGMA table_info and sqlite_master fallback
        // (wrapping PRAGMA table_info in try/catch handles broken views whose underlying table was dropped)
        const checkSql = resolvedSchema
          ? `PRAGMA ${quoteSingleIdentifier(resolvedSchema)}.table_info(${quoteSingleIdentifier(actualTableName)})`
          : `PRAGMA table_info(${quoteSingleIdentifier(actualTableName)})`;
        let tableExists = false;
        try {
          const checkResult = await adapter.executeReadQuery(checkSql, []);
          tableExists = (checkResult.rows?.length ?? 0) > 0;
        } catch {
          tableExists = false;
        }
        if (!tableExists) {
          try {
            const masterTable =
              resolvedSchema?.toLowerCase() === "temp"
                ? "sqlite_temp_master"
                : resolvedSchema !== undefined
                  ? `${quoteSingleIdentifier(resolvedSchema)}.sqlite_master`
                  : "sqlite_master";
            const masterCheck = await adapter.executeReadQuery(
              `SELECT type FROM ${masterTable} WHERE lower(name) = lower(?) AND type IN ('table', 'view')`,
              [actualTableName],
            );
            tableExists = (masterCheck.rows?.length ?? 0) > 0;
            if (!tableExists && resolvedSchema === undefined) {
              const tempMasterCheck = await adapter.executeReadQuery(
                "SELECT type FROM sqlite_temp_master WHERE lower(name) = lower(?) AND type IN ('table', 'view')",
                [actualTableName],
              );
              tableExists = (tempMasterCheck.rows?.length ?? 0) > 0;
            }
          } catch {
            // Fall through if metadata query fails
          }
        }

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
            const unquotedPath = idx.path.replace(
              /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
              "",
            );
            if (unquotedPath.includes("[*]")) {
              throw new ValidationError(
                "SQLite json_extract index expressions do not support wildcard '[*]' paths. Specify a concrete array index like $[0] or a scalar path.",
                "INVALID_JSON_PATH",
              );
            }
            if (/\[-\d+\]/.test(unquotedPath)) {
              throw new ValidationError(
                "SQLite json_extract index expressions do not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.",
                "INVALID_JSON_PATH",
              );
            }
            if (unquotedPath.includes("[#]")) {
              throw new ValidationError(
                "SQLite json_extract index expressions do not support '[#]' append paths. Use $[#-1] to reference the last element of an array.",
                "INVALID_JSON_PATH",
              );
            }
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
          `${safeIdCol} TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16))))`,
          // Use json_type() IS NOT NULL instead of json_valid() to support both text JSON and JSONB
          // ANY affinity prevents SQLite from casting jsonb (BLOB) back to text JSON
          `${safeDataCol} ANY NOT NULL CHECK(json_type(${safeDataCol}) IS NOT NULL)`,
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
          const cleanTablePrefix = actualTableName.replace(/[^a-zA-Z0-9_]/g, "_");
          const seenIndexes = new Set<string>();
          const existingIndexes = new Set<string>();
          try {
            const masterTable =
              resolvedSchema?.toLowerCase() === "temp"
                ? "sqlite_temp_master"
                : resolvedSchema !== undefined
                  ? `${quoteSingleIdentifier(resolvedSchema)}.sqlite_master`
                  : "sqlite_master";
            const existingRes = await adapter.executeReadQuery(
              `SELECT name FROM ${masterTable} WHERE type = 'index' AND name IS NOT NULL`,
              [],
            );
            for (const row of existingRes.rows ?? []) {
              if (typeof row["name"] === "string") {
                existingIndexes.add(row["name"].toLowerCase());
              }
            }
          } catch {
            // Ignore metadata query failures and rely on SQLite execution check
          }

          const reservedExplicit = new Set<string>();
          for (const idx of input.indexes) {
            if (idx.name !== undefined) {
              const unquoted = unquoteIdentifier(idx.name);
              if (unquoted.trim().length > 0) {
                reservedExplicit.add(unquoted.toLowerCase());
              }
            }
          }

          for (const idx of input.indexes) {
            const explicitName =
              idx.name !== undefined ? unquoteIdentifier(idx.name) : undefined;
            if (explicitName?.trim().length === 0) {
              throw new ValidationError(
                "Invalid identifier: must be a non-empty string",
                "INVALID_IDENTIFIER",
              );
            }
            if (explicitName?.toLowerCase().startsWith("sqlite_")) {
              throw new ValidationError(
                `Object name reserved for internal use: '${explicitName}'`,
                "VALIDATION_ERROR",
              );
            }
            let indexName =
              explicitName ??
              `idx_${cleanTablePrefix}_${idx.path.replace(/[^a-zA-Z0-9_]/g, "_")}`;

            if (explicitName !== undefined) {
              if (seenIndexes.has(indexName.toLowerCase())) {
                throw new ValidationError(
                  `Duplicate explicit index name provided: '${idx.name}'`,
                  "INDEX_CREATION_FAILED",
                  { suggestion: "Ensure all explicit index names are unique." }
                );
              }
            } else {
              let counter = 1;
              const baseName = indexName;
              while (
                seenIndexes.has(indexName.toLowerCase()) ||
                existingIndexes.has(indexName.toLowerCase()) ||
                reservedExplicit.has(indexName.toLowerCase())
              ) {
                indexName = `${baseName}_${counter}`;
                counter++;
              }
            }
            seenIndexes.add(indexName.toLowerCase());

            const safeIndexName = quoteSingleIdentifier(indexName);
            const safePath = idx.path.replace(/'/g, "''");
            const safeSchema = resolvedSchema
              ? `${quoteSingleIdentifier(resolvedSchema)}.`
              : "";
            const safeTableUnqualified = quoteSingleIdentifier(actualTableName);
            const indexSql = `CREATE INDEX ${safeSchema}${safeIndexName} ON ${safeTableUnqualified}(json_extract(${safeDataCol}, '${safePath}'))`;
            sqls.push(indexSql);
            indexCount++;
          }
        }

        // Execute all statements atomically using SAVEPOINT so active caller transactions are preserved
        const script = `SAVEPOINT create_json_collection;\n${sqls.join(";\n")};\nRELEASE SAVEPOINT create_json_collection;`;
        try {
          await adapter.executeScript(script);
        } catch (err) {
          try {
            await adapter.executeScript(
              "ROLLBACK TO SAVEPOINT create_json_collection; RELEASE SAVEPOINT create_json_collection;",
            );
          } catch {
            // Ignore rollback errors
          }
          const errMsg = err instanceof Error ? err.message : String(err);
          throw new QueryError(
            `Failed to create collection: ${errMsg}`,
            "COLLECTION_CREATION_FAILED",
            {
              suggestion: "Check your JSON paths and index names.",
              details: { error: errMsg }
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
