/**
 * Text Case Tool
 *
 * Converts text column values to uppercase or lowercase.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  TextCaseCodeModeValidationSchema,
  TextCaseOutputSchema,
  TextCaseSchema,
  TextCaseValidationSchema,
  extractDirectCaseSubstringDottedContext,
} from "../../schemas/text.js";
import { resolveDirectSingleColumnTarget } from "./regex-target.js";
import {
  VALID_TEXT_CASE_MODES,
  validateTableExists,
  resolveTextTableTarget,
  validateColumnExists,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  buildTextTransformValueExpr,
  buildRegexSelectSql,
  buildRegexWhereClause,
  truncateSurrogateSafe,
  buildAttachedCandidateTable,
} from "./helpers.js";
import { splitUnquotedDots } from "./helpers-preprocess-core.js";

function normalizeCaseModeString(modeVal: string | undefined): string {
  const rawMode = modeVal
    ? modeVal
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim()
        .toLowerCase()
    : "";
  return rawMode === "uppercase" ||
    rawMode === "touppercase" ||
    rawMode === "to_upper"
    ? "upper"
    : rawMode === "lowercase" ||
        rawMode === "tolowercase" ||
        rawMode === "to_lower"
      ? "lower"
      : rawMode;
}

/**
 * Change text case
 */
export function createTextCaseTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_case",
    description: "Convert text to uppercase or lowercase.",
    group: "text",
    inputSchema: TextCaseSchema,
    outputSchema: TextCaseOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Case"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const isCodeMode = context.isCodeMode === true;
        const input = isCodeMode
          ? TextCaseCodeModeValidationSchema.parse(params)
          : TextCaseValidationSchema.parse(params);
        const queryParams: unknown[] = [];

        let effectiveTable = input.table;
        let effectiveColumn = input.column;
        let normalizedMode = normalizeCaseModeString(input.mode);
        let tableCheck: { schema: string; table: string };
        let resolvedCol: string;

        if (!isCodeMode) {
          // Handler-side enum validation (schema uses z.string() to provide friendly error messages)
          if (
            !normalizedMode ||
            !VALID_TEXT_CASE_MODES.includes(
              normalizedMode as (typeof VALID_TEXT_CASE_MODES)[number],
            )
          ) {
            throw new ValidationError(
              `Invalid mode '${input.mode}'. Must be one of: ${VALID_TEXT_CASE_MODES.join(", ")}`,
            );
          }

          const resolved = await resolveDirectSingleColumnTarget(
            adapter,
            params,
            {
              table: effectiveTable,
              column: effectiveColumn,
              schema: input.schema,
            },
            extractDirectCaseSubstringDottedContext,
            true,
          );
          effectiveTable = resolved.table;
          effectiveColumn = resolved.column;
          tableCheck = resolved.tableCheck;
          resolvedCol = resolved.resolvedCol;
        } else {
          let preValidatedTableCheck:
            | { schema: string; table: string }
            | undefined;

          const tryShiftSchemaTable = async (): Promise<
            { schema: string; table: string } | undefined
          > => {
            // [INVARIANT] Explicit `schema` forbids table.column shifting so
            // unknown schemas surface DATABASE_NOT_FOUND rather than TABLE_NOT_FOUND.
            if (input.schema !== undefined) {
              return undefined;
            }
            let parsedTable = parseTableReference(effectiveTable);
            if (
              parsedTable.schema === undefined &&
              unquoteIdentifier(effectiveTable.trim()) !== effectiveTable.trim()
            ) {
              const innerTbl = parseTableReference(
                unquoteIdentifier(effectiveTable.trim()),
              );
              if (innerTbl.schema !== undefined && innerTbl.schema !== "") {
                parsedTable = innerTbl;
              }
            }
            if (parsedTable.schema !== undefined) {
              const candidateMode = normalizeCaseModeString(effectiveColumn);
              if (
                VALID_TEXT_CASE_MODES.includes(
                  candidateMode as (typeof VALID_TEXT_CASE_MODES)[number],
                )
              ) {
                let resolved: { schema: string; table: string } | undefined;
                let nextTable = parsedTable.schema;
                let nextCol = parsedTable.table;
                try {
                  resolved = await validateTableExists(
                    adapter,
                    parsedTable.schema,
                  );
                } catch {
                  const cleanTbl = unquoteIdentifier(effectiveTable.trim());
                  const tblParts = splitUnquotedDots(cleanTbl).filter(
                    (p) => p !== "",
                  );
                  if (tblParts.length >= 2) {
                    const candidateTblPart = tblParts.slice(0, -1).join(".");
                    const candidateColPart = tblParts[tblParts.length - 1] ?? "";
                    try {
                      nextTable = candidateTblPart;
                      nextCol = candidateColPart;
                      resolved = await validateTableExists(adapter, nextTable);
                    } catch {
                      const innerCol = parseTableReference(parsedTable.table);
                      if (
                        innerCol.schema !== undefined &&
                        innerCol.schema !== "" &&
                        innerCol.table !== ""
                      ) {
                        try {
                          nextTable = buildAttachedCandidateTable(
                            parsedTable.schema,
                            innerCol.schema,
                          );
                          nextCol = innerCol.table;
                          resolved = await validateTableExists(
                            adapter,
                            nextTable,
                          );
                        } catch {
                          return undefined;
                        }
                      } else {
                        return undefined;
                      }
                    }
                  } else {
                    return undefined;
                  }
                }
                effectiveTable = nextTable;
                effectiveColumn = nextCol;
                normalizedMode = candidateMode;
                return resolved;
              }
            }
            return undefined;
          };

          if (
            !normalizedMode ||
            !VALID_TEXT_CASE_MODES.includes(
              normalizedMode as (typeof VALID_TEXT_CASE_MODES)[number],
            )
          ) {
            preValidatedTableCheck = await tryShiftSchemaTable();
          }

          // Handler-side enum validation (schema uses z.string() to provide friendly error messages)
          if (
            !normalizedMode ||
            !VALID_TEXT_CASE_MODES.includes(
              normalizedMode as (typeof VALID_TEXT_CASE_MODES)[number],
            )
          ) {
            throw new ValidationError(
              `Invalid mode '${input.mode ?? ""}'. Must be one of: ${VALID_TEXT_CASE_MODES.join(", ")}`,
            );
          }

          // Validate and quote identifiers, then verify column exists
          if (preValidatedTableCheck !== undefined) {
            tableCheck = preValidatedTableCheck;
          } else {
            const resolvedTarget = {
              table: effectiveTable,
              column: effectiveColumn,
              schema: input.schema,
            };
            try {
              tableCheck = await resolveTextTableTarget(adapter, resolvedTarget);
              effectiveTable = resolvedTarget.table;
              effectiveColumn = resolvedTarget.column;
            } catch (err: unknown) {
              const shifted = await tryShiftSchemaTable();
              if (shifted !== undefined) {
                tableCheck = shifted;
              } else {
                throw err;
              }
            }
          }
          try {
            resolvedCol = await validateColumnExists(
              adapter,
              effectiveTable,
              effectiveColumn,
            );
          } catch (colErr: unknown) {
            const shifted = await tryShiftSchemaTable();
            if (shifted !== undefined) {
              tableCheck = shifted;
              resolvedCol = await validateColumnExists(
                adapter,
                effectiveTable,
                effectiveColumn,
              );
            } else {
              throw colErr;
            }
          }
        }

        const table = formatRegexTable(effectiveTable, tableCheck);
        const existingColumns = await getTableColumnSet(adapter, tableCheck);
        const colName = resolveBareColumnName(
          resolvedCol,
          tableCheck.table,
          existingColumns,
          tableCheck.schema,
        );
        const column =
          !existingColumns.has(colName.toLowerCase()) &&
          ["rowid", "_rowid_", "oid"].includes(colName.toLowerCase())
            ? colName.toLowerCase()
            : quoteSingleIdentifier(colName);

        const valExpr = buildTextTransformValueExpr(column);
        const sqlFunc = normalizedMode === "upper" ? "upper" : "lower";
        const caseExpr = `${sqlFunc}(substr(${valExpr}, 1, 10000)) AS __mcp_transformed__`;
        let sql = await buildRegexSelectSql(
          adapter,
          table,
          tableCheck,
          caseExpr,
        );
        if (input.conditions || input.whereClause) {
          const { whereSql, whereParams } = await buildRegexWhereClause(
            adapter,
            effectiveTable,
            table,
            tableCheck.table,
            input,
            existingColumns,
          );
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        sql += ` LIMIT ${String(input.limit)}`;
        if (input.offset !== undefined && input.offset > 0) {
          sql += ` OFFSET ${String(input.offset)}`;
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        const rows = result.rows ?? [];
        const n = rows.length;
        const results: { rowid: number | string; transformed: unknown }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            const rowid = extractRowId(row, i);
            let transformed =
              row["__mcp_transformed__"] !== undefined
                ? row["__mcp_transformed__"]
                : row["transformed"];
            if (transformed !== null && transformed !== undefined) {
              if (transformed instanceof Uint8Array) {
                const slice = transformed.length > 300000 ? transformed.subarray(0, 300000) : transformed;
                transformed = new TextDecoder().decode(slice);
              } else if (typeof transformed !== "string") {
                if (typeof transformed === "object") {
                  try {
                    transformed = JSON.stringify(transformed, (_: string, v: unknown) => typeof v === 'bigint' ? v.toString() : v);
                  } catch {
                    transformed = "[unserializable]";
                  }
                } else {
                  transformed = typeof transformed === "string" ? transformed : (typeof transformed === "number" || typeof transformed === "boolean") ? String(transformed) : (typeof transformed === "bigint" ? transformed.toString() : "");
                }
              }

              if (typeof transformed === "string") {
                let strValue: string = transformed;
                strValue = normalizedMode === "upper" ? strValue.toUpperCase() : strValue.toLowerCase();
                if (strValue.length > 10000) {
                  strValue = truncateSurrogateSafe(strValue, 10000);
                }
                transformed = strValue;
              }
            }
            results.push({ rowid, transformed });
          }
        }

        return {
          success: true,
          rowCount: results.length,
          results,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
