/**
 * JSON Merge Tool
 *
 * Merge JSON object into existing JSON column using json_patch() or json_set().
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  JsonMergeOutputSchema,
  JsonMergeSchema,
  type JsonMergeInput,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, unquoteIdentifier } from "../../../../utils/index.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  formatHandlerError,
  ValidationError,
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
import { serializeJson } from "./helpers.js";
import {
  findInvalidJsonJsValue,
  isRowidAlias,
  resolveConditionsPolymorphism,
  resolveDottedTableColumnParam,
  unwrapSingleStringFields,
} from "../json-operations/helpers.js";
import { validateColumnExists } from "../column-validation.js";

const MERGE_ALIAS_MAP = {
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
} as const;

export function validateNoNullByteKeys(val: unknown, seen = new WeakSet()): void {
  if (val === null || typeof val !== "object" || ArrayBuffer.isView(val)) {
    return;
  }
  if (seen.has(val)) return;
  seen.add(val);
  if (Array.isArray(val)) {
    for (const item of val) validateNoNullByteKeys(item, seen);
    return;
  }
  if (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") {
    for (const item of val as Iterable<unknown>) validateNoNullByteKeys(item, seen);
    return;
  }
  if (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]") {
    for (const [k, v] of val as Iterable<[unknown, unknown]>) {
      if (typeof k === "string" && k.includes("\x00")) {
        throw new ValidationError(
          "JSON object keys cannot contain null bytes",
          "INVALID_JSON_PATH",
          { suggestion: "Remove null bytes (\\x00) from JSON object keys." },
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
        { suggestion: "Remove null bytes (\\x00) from JSON object keys." },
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
    description: "Merge JSON object into existing JSON column using json_patch().",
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
          preprocessTableParams(resolveAliases(params, MERGE_ALIAS_MAP)),
          ["table", "column"],
        );
        aliasedParams = await resolveDottedTableColumnParam(
          adapter,
          aliasedParams,
          "mergeData",
        );
        aliasedParams = resolveConditionsPolymorphism(aliasedParams);
        input = JsonMergeSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        const tableError = await validateConvenienceTableExists(adapter, input.table);
        if (tableError) return tableError;

        const resolvedTarget = await resolveConvenienceTableTarget(adapter, input.table);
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
          if (metaErr instanceof ValidationError) throw metaErr;
        }

        if (input.mergeData === undefined) {
          throw new ValidationError(
            "Missing required parameter: mergeData",
            "VALIDATION_ERROR",
            { suggestion: "Provide JSON data to merge." },
          );
        }

        const invalidJsMsg = findInvalidJsonJsValue(input.mergeData);
        if (invalidJsMsg !== null) {
          throw new ValidationError(invalidJsMsg, "VALIDATION_ERROR");
        }
        validateNoNullByteKeys(input.mergeData);
        const mergeJson = serializeJson(input.mergeData);

        const resolvedColMap = new Map<string, string>();
        if (input.conditions) {
          for (const cond of input.conditions) {
            if (!cond.isExpression) {
              quoteTableColumn(cond.column, resolvedTarget.table, resolvedTarget.schema);
              try {
                const resolvedCondCol = await validateColumnExists(
                  adapter,
                  input.table,
                  cond.column,
                );
                resolvedColMap.set(cond.column, resolvedCondCol);
              } catch (colErr: unknown) {
                if (isRowidAlias(cond.column, resolvedTarget.table, resolvedTarget.schema)) {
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
          let setExpr = `CASE WHEN json_type(${nonEmptyCol}) = 'object' THEN ${safeColumn} ELSE '{}' END`;
          let setExprBlob = `CASE WHEN json_type(${nonEmptyCol}) = 'object' THEN ${safeColumn} ELSE jsonb('{}') END`;
          const chunkParams: unknown[] = [];
          for (let i = 0; i < keys.length; i += 60) {
            const chunk = keys.slice(i, i + 60);
            setExpr = `json_set(${setExpr}`;
            if (isJsonb) setExprBlob = `jsonb_set(${setExprBlob}`;

            for (const key of chunk) {
              const valJson = serializeJson(input.mergeData[key]);
              const safeKey = key.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
              setExpr += `, ?, json(?)`;
              if (isJsonb) setExprBlob += `, ?, json(?)`;
              chunkParams.push(`$."${safeKey}"`, valJson);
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
