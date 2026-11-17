/**
 * Text Trim Tool
 *
 * Trims whitespace or specified characters from text column values.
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
  TextTrimCodeModeValidationSchema,
  TextTrimOutputSchema,
  TextTrimSchema,
  TextTrimValidationSchema,
  extractDirectReplaceTrimDottedContext,
} from "../../schemas/text.js";
import { resolveDirectSingleColumnTarget } from "./regex-target.js";
import {
  VALID_TRIM_MODES,
  validateTableExists,
  resolveTextTableTarget,
  validateColumnExists,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  buildRegexSelectSql,
  buildRegexWhereClause,
  truncateSurrogateSafe,
  buildAttachedCandidateTable,
} from "./helpers.js";
import { isJsonbSupported } from "../../json-utils.js";

const DEFAULT_TRIM_WHITESPACE =
  " \t\n\r\x0b\x0c\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

function normalizeTrimModeString(modeStr: string | undefined): string {
  const rawMode =
    modeStr !== undefined
      ? modeStr
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, "_")
      : "both";
  return rawMode === "ltrim" ||
    rawMode === "start" ||
    rawMode === "leading" ||
    rawMode === "trim_start" ||
    rawMode === "trimstart" ||
    rawMode === "trim_left" ||
    rawMode === "trimleft"
    ? "left"
    : rawMode === "rtrim" ||
        rawMode === "end" ||
        rawMode === "trailing" ||
        rawMode === "trim_end" ||
        rawMode === "trimend" ||
        rawMode === "trim_right" ||
        rawMode === "trimright"
      ? "right"
      : rawMode === "trim" || rawMode === "all" || rawMode === "sides"
        ? "both"
        : rawMode;
}

/**
 * Trim whitespace
 */
export function createTextTrimTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_trim",
    description: "Trim whitespace from text column values.",
    group: "text",
    inputSchema: TextTrimSchema,
    outputSchema: TextTrimOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Trim"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const isCodeMode = context.isCodeMode === true;
        const input = isCodeMode
          ? TextTrimCodeModeValidationSchema.parse(params)
          : TextTrimValidationSchema.parse(params);
        const queryParams: unknown[] = [];

        let effectiveTable = input.table;
        let effectiveColumn = input.column;
        let effectiveCharacters = input.characters;
        let normalizedMode = normalizeTrimModeString(input.mode);
        let tableCheck: { schema: string; table: string };
        let resolvedCol: string;

        if (!isCodeMode) {
          // Handler-side enum validation (schema uses z.string() to prevent raw MCP -32602)
          if (
            !VALID_TRIM_MODES.includes(
              normalizedMode as (typeof VALID_TRIM_MODES)[number],
            )
          ) {
            throw new ValidationError(
              `Invalid mode '${input.mode}'. Must be one of: ${VALID_TRIM_MODES.join(", ")}`,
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
            extractDirectReplaceTrimDottedContext,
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
              const candidateMode = normalizeTrimModeString(effectiveColumn);
              if (
                VALID_TRIM_MODES.includes(
                  candidateMode as (typeof VALID_TRIM_MODES)[number],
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
                      resolved = await validateTableExists(adapter, nextTable);
                    } catch {
                      return undefined;
                    }
                  } else {
                    return undefined;
                  }
                }
                effectiveTable = nextTable;
                effectiveColumn = nextCol;
                normalizedMode = candidateMode;
                if (
                  input.mode !== undefined &&
                  effectiveCharacters === undefined &&
                  !VALID_TRIM_MODES.includes(
                    normalizeTrimModeString(
                      input.mode,
                    ) as (typeof VALID_TRIM_MODES)[number],
                  )
                ) {
                  effectiveCharacters = input.mode;
                }
                return resolved;
              }
              return undefined;
            }
            if (input.mode === undefined) {
              return undefined;
            }
            const candidateTable = buildAttachedCandidateTable(
              effectiveTable,
              effectiveColumn,
            );
            let resolved: { schema: string; table: string } | undefined;
            let nextTable = candidateTable;
            try {
              resolved = await validateTableExists(adapter, candidateTable);
            } catch {
              try {
                const dbList = await adapter.executeReadQuery(
                  "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
                  [
                    effectiveColumn
                      .trim()
                      .replace(/^["'`[]|["'`\]]$/g, "")
                      .trim(),
                  ],
                );
                if ((dbList.rows ?? []).length > 0) {
                  nextTable = buildAttachedCandidateTable(
                    effectiveColumn,
                    effectiveTable,
                  );
                  resolved = await validateTableExists(adapter, nextTable);
                }
              } catch {
                return undefined;
              }
            }
            if (resolved !== undefined) {
              effectiveTable = nextTable;
              effectiveColumn = input.mode;
              if (effectiveCharacters !== undefined) {
                const candidateMode = normalizeTrimModeString(
                  effectiveCharacters,
                );
                if (
                  VALID_TRIM_MODES.includes(
                    candidateMode as (typeof VALID_TRIM_MODES)[number],
                  )
                ) {
                  normalizedMode = candidateMode;
                  effectiveCharacters = undefined;
                } else {
                  normalizedMode = "both";
                }
              } else {
                normalizedMode = "both";
              }
            }
            return resolved;
          };

          if (
            !VALID_TRIM_MODES.includes(
              normalizedMode as (typeof VALID_TRIM_MODES)[number],
            )
          ) {
            preValidatedTableCheck = await tryShiftSchemaTable();
          }

          // Handler-side enum validation (schema uses z.string() to prevent raw MCP -32602)
          if (
            !VALID_TRIM_MODES.includes(
              normalizedMode as (typeof VALID_TRIM_MODES)[number],
            )
          ) {
            throw new ValidationError(
              `Invalid mode '${input.mode}'. Must be one of: ${VALID_TRIM_MODES.join(", ")}`,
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

        let trimFunc: string;
        switch (normalizedMode) {
          case "left":
            trimFunc = "ltrim";
            break;
          case "right":
            trimFunc = "rtrim";
            break;
          default:
            trimFunc = "trim";
        }

        const valExpr = isJsonbSupported()
          ? `CASE WHEN typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) = 1 THEN json(${column}) ELSE ${column} END`
          : column;
        const effectiveChars = effectiveCharacters ?? DEFAULT_TRIM_WHITESPACE;
        const trimExpr = `${trimFunc}(${valExpr}, ?) AS __mcp_trimmed__`;
        queryParams.push(effectiveChars);

        let sql = await buildRegexSelectSql(
          adapter,
          table,
          tableCheck,
          trimExpr,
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
        const results: { rowid: number | string; trimmed: unknown }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            const rowid = extractRowId(row, i);
            let trimmed =
              row["__mcp_trimmed__"] !== undefined
                ? row["__mcp_trimmed__"]
                : row["trimmed"];
            if (trimmed instanceof Uint8Array) {
              const slice =
                trimmed.length > 300000 ? trimmed.subarray(0, 300000) : trimmed;
              trimmed = new TextDecoder().decode(slice);
            }
            if (typeof trimmed === "string") {
              let trimmedStr = trimmed;
              if (effectiveCharacters === undefined) {
                trimmedStr =
                  normalizedMode === "left"
                    ? trimmedStr.trimStart()
                    : normalizedMode === "right"
                      ? trimmedStr.trimEnd()
                      : trimmedStr.trim();
              }
              if (trimmedStr.length > 10000) {
                trimmedStr = truncateSurrogateSafe(trimmedStr, 10000);
              }
              trimmed = trimmedStr;
            }
            results.push({ rowid, trimmed });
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
