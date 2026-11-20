/**
 * JSON Insert Tool
 *
 * Insert a new row with JSON data into a JSON column.
 */

import {
  JsonInsertCodeModeValidationSchema,
  JsonInsertOutputSchema,
  JsonInsertSchema,
  JsonInsertValidationSchema,
  preprocessJsonInsertInput,
  type JsonInsertInput,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
  parseTableReference,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isJsonbSupported } from "../../json-utils.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  preprocessTableParams,
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { quoteTableColumn } from "../core/convenience.js";
import { normalizeBindValue } from "../core/bind-values.js";
import { serializeJson } from "./helpers.js";
import {
  findInvalidJsonJsValue,
  resolveDottedTableColumnParam,
  unwrapSingleStringFields,
} from "../json-operations/helpers.js";
import { validateColumnExists } from "../column-validation.js";
import { validateNoNullByteKeys } from "./merge.js";

const INSERT_ALIAS_MAP = {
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
} as const;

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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      const queryParams: unknown[] = [];
      let input: JsonInsertInput;

      try {
        if (isCodeMode) {
          const pre = preprocessJsonInsertInput(params, true);
          if (typeof pre === "symbol") {
            input = JsonInsertCodeModeValidationSchema.parse(pre);
          } else {
            let aliasedParams = unwrapSingleStringFields(
              preprocessTableParams(resolveAliases(pre, INSERT_ALIAS_MAP)),
              ["table", "column"],
            );
            aliasedParams = await resolveDottedTableColumnParam(
              adapter,
              aliasedParams,
            );
            input = JsonInsertCodeModeValidationSchema.parse(aliasedParams);
          }
        } else {
          input = JsonInsertValidationSchema.parse(params);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      try {
        let tableError = await validateConvenienceTableExists(
          adapter,
          input.table,
          isCodeMode,
        );
        if (tableError) {
          // [INVARIANT]: Only perform positional/attached-DB argument-swapping recovery
          // in Code Mode; direct MCP calls validate literal table/column parameters strictly.
          if (isCodeMode) {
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
                true,
              );
              if (!candidateTblError) {
                try {
                  await validateColumnExists(adapter, parsedShift.schema, parsedShift.table);
                  if (input.otherColumns === undefined && isRecord(input.data)) {
                    input = {
                      table: parsedShift.schema,
                      column: parsedShift.table,
                      data: input.column,
                      otherColumns: input.data,
                    };
                    tableError = null;
                  } else {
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
                  true,
                );
                if (!attachedTblError) {
                  try {
                    if (typeof input.data === "string" && input.otherColumns !== undefined) {
                      await validateColumnExists(adapter, candidateQualified, input.data);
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
                          INSERT_ALIAS_MAP,
                        ),
                        ["table", "column"],
                      );
                      const candidateInput =
                        JsonInsertCodeModeValidationSchema.parse(reAliased);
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
          }
          if (tableError) return tableError;
        }

        const resolvedTarget = await resolveConvenienceTableTarget(
          adapter,
          input.table,
          isCodeMode,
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
        let isWithoutRowid = false;
        let isStrictTextMainCol = false;
        let isStrictBlobMainCol = false;
        try {
          const tableTypeInfo = await adapter.executeReadQuery(
            "SELECT type, strict, wr FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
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
          isWithoutRowid = Number(resolvedTableRow?.["wr"] ?? 0) === 1;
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
              if (isStrict && colDeclaredType === "TEXT") {
                isStrictTextMainCol = true;
              } else if (isStrict && colDeclaredType === "BLOB") {
                isStrictBlobMainCol = true;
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
            { suggestion: "Provide JSON data to insert." },
          );
        }

        const invalidJsMsg = findInvalidJsonJsValue(input.data);
        if (invalidJsMsg !== null) {
          throw new ValidationError(invalidJsMsg, "VALIDATION_ERROR");
        }
        validateNoNullByteKeys(input.data);
        const valueJson = serializeJson(input.data);
        const useJsonb = isJsonbSupported() && !isStrictTextMainCol;
        let sql: string;
        let sqlTextFallback: string;

        if (input.otherColumns && Object.keys(input.otherColumns).length > 0) {
          const keys = Object.keys(input.otherColumns);
          const safeKeys: string[] = [];
          const seenOtherCols = new Set<string>();

          queryParams.push(valueJson);
          for (const key of keys) {
            const rawSafeKey = quoteTableColumn(
              key,
              resolvedTarget.table,
              resolvedTarget.schema,
            );
            if (unquoteIdentifier(rawSafeKey).toLowerCase() === "_version") {
              throw new ValidationError(
                "Cannot manually set _version column in otherColumns. It is managed automatically by OCC triggers.",
                "VALIDATION_ERROR",
              );
            }

            const resolvedOtherCol = await validateColumnExists(adapter, input.table, key);
            const safeKey = quoteSingleIdentifier(resolvedOtherCol);
            const normalizedKey = resolvedOtherCol.toLowerCase();

            if (normalizedKey === normalizedMainCol) {
              throw new ValidationError(
                `otherColumns cannot contain the primary JSON column '${input.column}' (found '${key}')`,
                "VALIDATION_ERROR",
                { suggestion: "Remove the primary JSON column from otherColumns." },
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
                { suggestion: "Provide each column at most once in otherColumns." },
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

          const placeholders = safeKeys.map(() => "?").join(", ");
          const allCols = [safeColumn, ...safeKeys].join(", ");

          sqlTextFallback = `INSERT INTO ${safeTable} (${allCols}) VALUES (json(?), ${placeholders})`;
          sql = useJsonb
            ? `INSERT INTO ${safeTable} (${allCols}) VALUES (jsonb(?), ${placeholders})`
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
          // [INVARIANT]: STRICT BLOB columns cannot accept json() TEXT values, so retrying
          // sqlTextFallback on a CHECK constraint violation would mask CONSTRAINT_VIOLATION
          // behind a spurious DATATYPE_MISMATCH error.
          if (
            useJsonb &&
            !isStrictBlobMainCol &&
            /cannot store BLOB value in TEXT column|CHECK constraint failed/i.test(msg)
          ) {
            result = await adapter.executeWriteQuery(sqlTextFallback, queryParams);
          } else {
            throw err;
          }
        }

        const response: Record<string, unknown> = {
          success: true,
          message: `Inserted new row into ${input.table}.${input.column}`,
          rowsAffected: result.rowsAffected,
        };

        // [INVARIANT]: SQLite does not update sqlite3_last_insert_rowid() for WITHOUT ROWID
        // inserts, so reading lastInsertId would leak a stale rowid from an unrelated table.
        if (!isWithoutRowid) {
          if (result.lastInsertId !== undefined) {
            response["lastInsertRowid"] = Number(result.lastInsertId);
          } else if ("lastInsertRowid" in result) {
            const res: Record<string, unknown> =
              typeof result === "object" && result !== null ? { ...result } : {};
            if (res["lastInsertRowid"] !== undefined) {
              response["lastInsertRowid"] = Number(res["lastInsertRowid"]);
            }
          }
        }

        return response;
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
