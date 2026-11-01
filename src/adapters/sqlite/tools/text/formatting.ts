import {
  VALID_TEXT_CASE_MODES,
  VALID_TRIM_MODES,
  validateTableExists,
  resolveTextValidateTableExists,
  validateColumnExists,
  validateColumnsExist,
  preprocessConcatParams,
  preprocessTrimParams,
  preprocessCaseParams,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  buildRegexSelectSql,
  buildRegexWhereClause,
  truncateSurrogateSafe,
} from "./helpers.js";
/**
 * Text Formatting Tools
 *
 * String manipulation: concat, replace, trim, case, substring.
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
  TextConcatOutputSchema,
  TextTrimOutputSchema,
  TextCaseOutputSchema,
} from "../../schemas/text.js";
import {
  TextConcatSchema,
  TextTrimSchema,
  TextCaseSchema,
} from "../../schemas/text.js";

export function createTextConcatTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_concat",
    description: "Concatenate multiple columns with optional separator.",
    group: "text",
    inputSchema: TextConcatSchema,
    outputSchema: TextConcatOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Concat"),
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const input = TextConcatSchema.parse(preprocessConcatParams(params));

        // Validate and quote identifiers, then verify columns exist
        let effectiveTable = input.table;
        let effectiveColumns = input.columns;
        let tableCheck: { schema: string; table: string } | undefined;
        try {
          tableCheck = await validateTableExists(adapter, effectiveTable);
        } catch (err: unknown) {
          let parsedTbl = parseTableReference(effectiveTable);
          if (
            parsedTbl.schema === undefined &&
            unquoteIdentifier(effectiveTable.trim()) !== effectiveTable.trim()
          ) {
            const innerTbl = parseTableReference(
              unquoteIdentifier(effectiveTable.trim()),
            );
            if (innerTbl.schema !== undefined && innerTbl.schema !== "") {
              parsedTbl = innerTbl;
            }
          }
          const firstCol = effectiveColumns[0];
          if (parsedTbl.schema === undefined && firstCol !== undefined) {
            if (firstCol.includes(".")) {
              const rawFirstCol = firstCol.trim();
              const unquotedFirstCol = unquoteIdentifier(rawFirstCol);
              const parsedFirstCol = parseTableReference(
                unquotedFirstCol !== rawFirstCol &&
                  parseTableReference(rawFirstCol).schema === undefined
                  ? unquotedFirstCol
                  : rawFirstCol,
              );
              if (
                parsedFirstCol.schema !== undefined &&
                parsedFirstCol.schema !== "" &&
                parsedFirstCol.table !== ""
              ) {
                const candidateTable = buildAttachedCandidateTable(
                  unquoteIdentifier(effectiveTable.trim()),
                  parsedFirstCol.schema,
                );
                try {
                  tableCheck = await validateTableExists(
                    adapter,
                    candidateTable,
                  );
                  effectiveTable = candidateTable;
                } catch {
                  // Fall through to multi-column / error handling
                }
              }
            }
            if (tableCheck === undefined && effectiveColumns.length >= 2) {
              const candidateTable = buildAttachedCandidateTable(
                unquoteIdentifier(effectiveTable.trim()),
                unquoteIdentifier(firstCol.trim()),
              );
              try {
                tableCheck = await validateTableExists(adapter, candidateTable);
                effectiveTable = candidateTable;
                effectiveColumns = effectiveColumns.slice(1);
              } catch {
                try {
                  const cleanFirstCol = unquoteIdentifier(firstCol.trim());
                  const dbList = await adapter.executeReadQuery(
                    "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
                    [cleanFirstCol],
                  );
                  if ((dbList.rows ?? []).length > 0) {
                    const swappedTable = buildAttachedCandidateTable(
                      cleanFirstCol,
                      unquoteIdentifier(effectiveTable.trim()),
                    );
                    tableCheck = await validateTableExists(
                      adapter,
                      swappedTable,
                    );
                    effectiveTable = swappedTable;
                    effectiveColumns = effectiveColumns.slice(1);
                  }
                } catch {
                  throw err;
                }
              }
            }
            if (tableCheck === undefined) {
              throw err;
            }
          } else if (parsedTbl.schema !== undefined && parsedTbl.schema !== "") {
            try {
              const dbList = await adapter.executeReadQuery(
                "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
                [parsedTbl.table],
              );
              if ((dbList.rows ?? []).length > 0) {
                const swappedTable = buildAttachedCandidateTable(
                  parsedTbl.table,
                  parsedTbl.schema,
                );
                tableCheck = await validateTableExists(adapter, swappedTable);
                effectiveTable = swappedTable;
              }
            } catch {
              // Fall through to qualified column check
            }
            if (tableCheck === undefined) {
              try {
                const innerParsed = parseTableReference(parsedTbl.table);
                const candidateTable =
                  innerParsed.schema !== undefined && innerParsed.schema !== ""
                    ? buildAttachedCandidateTable(
                        parsedTbl.schema,
                        innerParsed.schema,
                      )
                    : parsedTbl.schema;
                const candidateFirstCol =
                  innerParsed.schema !== undefined && innerParsed.schema !== ""
                    ? innerParsed.table
                    : parsedTbl.table;
                tableCheck = await validateTableExists(adapter, candidateTable);
                await validateColumnExists(
                  adapter,
                  candidateTable,
                  candidateFirstCol,
                );
                effectiveTable = candidateTable;
                effectiveColumns = [candidateFirstCol, ...effectiveColumns];
              } catch {
                throw err;
              }
            }
          } else {
            throw err;
          }
        }
        let resolvedCols: string[];
        try {
          resolvedCols = await validateColumnsExist(
            adapter,
            effectiveTable,
            effectiveColumns,
          );
        } catch (colErr: unknown) {
          const parsedTbl = parseTableReference(effectiveTable);
          const firstCol = effectiveColumns[0];
          if (
            parsedTbl.schema === undefined &&
            firstCol !== undefined &&
            effectiveColumns.length >= 2
          ) {
            try {
              const cleanFirstCol = unquoteIdentifier(firstCol.trim());
              const dbList = await adapter.executeReadQuery(
                "SELECT 1 FROM pragma_database_list WHERE LOWER(name) = LOWER(?)",
                [cleanFirstCol],
              );
              if ((dbList.rows ?? []).length > 0) {
                const swappedTable = buildAttachedCandidateTable(
                  cleanFirstCol,
                  unquoteIdentifier(effectiveTable.trim()),
                );
                tableCheck = await validateTableExists(adapter, swappedTable);
                resolvedCols = await validateColumnsExist(
                  adapter,
                  swappedTable,
                  effectiveColumns.slice(1),
                );
                effectiveTable = swappedTable;
                effectiveColumns = effectiveColumns.slice(1);
              } else {
                throw colErr;
              }
            } catch {
              throw colErr;
            }
          } else {
            throw colErr;
          }
        }

        const table = formatRegexTable(effectiveTable, tableCheck);
        const existingColumns = await getTableColumnSet(adapter, tableCheck);

        const colInfo = effectiveColumns.map((col, idx) => {
          const resolvedCol = resolvedCols[idx] ?? col;
          const colName = resolveBareColumnName(
            resolvedCol,
            tableCheck.table,
            existingColumns,
            tableCheck.schema,
          );
          const quotedCol =
            !existingColumns.has(colName.toLowerCase()) &&
            ["rowid", "_rowid_", "oid"].includes(colName.toLowerCase())
              ? colName.toLowerCase()
              : quoteSingleIdentifier(colName);
          const colAlias = `__mcp_concat_${String(idx)}__`;
          return {
            colName,
            quotedCol,
            colAlias,
          };
        });

        const valExprs = colInfo.map(
          (c) =>
            `CASE WHEN typeof(${c.quotedCol}) = 'blob' AND COALESCE(json_valid(${c.quotedCol}, 8), 0) = 1 THEN json(${c.quotedCol}) WHEN typeof(${c.quotedCol}) = 'integer' AND (${c.quotedCol} > 9007199254740991 OR ${c.quotedCol} < -9007199254740991) THEN CAST(${c.quotedCol} AS TEXT) ELSE ${c.quotedCol} END AS ${quoteSingleIdentifier(c.colAlias)}`,
        );
        let sql = await buildRegexSelectSql(
          adapter,
          table,
          tableCheck,
          valExprs.join(", "),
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
        const outputRows = rows.map((r, i) => {
          const parts: string[] = [];
          for (const c of colInfo) {
            const val =
              r[c.colAlias] !== undefined ? r[c.colAlias] : r[c.colName];
            if (val !== null && val !== undefined) {
              let strVal: string;
              if (typeof val === "string") {
                strVal = val;
              } else if (
                val instanceof Uint8Array ||
                (typeof Buffer !== "undefined" && Buffer.isBuffer(val))
              ) {
                const slice =
                  val.length > 300000 ? val.subarray(0, 300000) : val;
                strVal = new TextDecoder().decode(slice);
              } else if (typeof val === "object") {
                try {
                  strVal = JSON.stringify(
                    val,
                    (_: string, v: unknown) =>
                      typeof v === "bigint" ? v.toString() : v,
                    2,
                  );
                } catch {
                  strVal = "[unserializable]";
                }
              } else {
                strVal =
                  typeof val === "number" || typeof val === "boolean"
                    ? String(val)
                    : typeof val === "bigint"
                      ? val.toString()
                      : "";
              }
              if (strVal.length > 10000) {
                strVal = truncateSurrogateSafe(strVal, 10000);
              }
              parts.push(strVal);
            }
          }
          const joined = parts.join(input.separator);
          const finalVal =
            joined.length > 10000
              ? truncateSurrogateSafe(joined, 10000)
              : joined;
          const rowid = extractRowId(r, i);

          return { rowid, value: finalVal };
        });

        return {
          success: true,
          rowCount: outputRows.length,
          rows: outputRows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

export { createTextReplaceTool } from "./replace.js";

const DEFAULT_TRIM_WHITESPACE =
  " \t\n\r\x0b\x0c\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

function normalizeTrimModeString(modeStr: string | undefined): string {
  const rawMode = modeStr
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

function buildAttachedCandidateTable(
  schemaCandidate: string,
  tableCandidate: string,
): string {
  const sTrimmed = schemaCandidate.trim();
  const tTrimmed = tableCandidate.trim();
  const isSimpleSchema = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(sTrimmed);
  const isSimpleTbl = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tTrimmed);
  return isSimpleSchema && isSimpleTbl
    ? `${sTrimmed}.${tTrimmed}`
    : `${quoteSingleIdentifier(sTrimmed)}.${quoteSingleIdentifier(tTrimmed)}`;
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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = TextTrimSchema.parse(preprocessTrimParams(params));
        const queryParams: unknown[] = [];

        let effectiveTable = input.table;
        let effectiveColumn = input.column;
        let effectiveCharacters = input.characters;
        let normalizedMode = normalizeTrimModeString(input.mode);
        let preValidatedTableCheck: { schema: string; table: string } | undefined;

        const tryShiftSchemaTable = async (): Promise<
          { schema: string; table: string } | undefined
        > => {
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
              try {
                const resolved = await validateTableExists(
                  adapter,
                  parsedTable.schema,
                );
                effectiveTable = parsedTable.schema;
                effectiveColumn = parsedTable.table;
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
              } catch {
                return undefined;
              }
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
              const candidateMode = normalizeTrimModeString(effectiveCharacters);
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
        let tableCheck: { schema: string; table: string };
        if (preValidatedTableCheck !== undefined) {
          tableCheck = preValidatedTableCheck;
        } else {
          const resolvedTarget = {
            table: effectiveTable,
            column: effectiveColumn,
          };
          try {
            tableCheck = await resolveTextValidateTableExists(
              adapter,
              resolvedTarget,
            );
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
        let resolvedCol: string;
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

        const valExpr = `CASE WHEN typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) = 1 THEN json(${column}) ELSE ${column} END`;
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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = TextCaseSchema.parse(preprocessCaseParams(params));
        const queryParams: unknown[] = [];

        const rawMode = input.mode
          ? input.mode
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toLowerCase()
          : "";
        const normalizedMode =
          rawMode === "uppercase" ||
          rawMode === "touppercase" ||
          rawMode === "to_upper"
            ? "upper"
            : rawMode === "lowercase" ||
                rawMode === "tolowercase" ||
                rawMode === "to_lower"
              ? "lower"
              : rawMode;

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
        const resolvedTarget = {
          table: input.table,
          column: input.column,
        };
        const tableCheck = await resolveTextValidateTableExists(
          adapter,
          resolvedTarget,
        );
        const effectiveTable = resolvedTarget.table;
        const effectiveColumn = resolvedTarget.column;
        const resolvedCol = await validateColumnExists(
          adapter,
          effectiveTable,
          effectiveColumn,
        );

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

        const valExpr = `CASE WHEN typeof(${column}) = 'blob' THEN CASE WHEN COALESCE(json_valid(${column}, 8), 0) = 1 THEN json(${column}) ELSE CAST(${column} AS TEXT) END ELSE ${column} END`;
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

export { createTextSubstringTool } from "./substring.js";

// =============================================================================
// New Text Tools: Fuzzy, Phonetic, Normalize, Validate
// =============================================================================

/**
 * Calculate Levenshtein distance between two strings
 */
export function levenshtein(
  a: string,
  b: string,
  maxDistance?: number,
): number {
  let aLower = a.toLowerCase();
  let bLower = b.toLowerCase();

  // Handle edge cases
  if (aLower === bLower) return 0;
  if (aLower.length === 0) return bLower.length;
  if (bLower.length === 0) return aLower.length;

  // Early exit if length difference exceeds maxDistance
  if (
    maxDistance !== undefined &&
    Math.abs(aLower.length - bLower.length) > maxDistance
  ) {
    return Math.abs(aLower.length - bLower.length);
  }

  // Guard against massive strings to prevent OOM / CPU exhaustion
  // Cap at 255 characters (similar to phonetic matching) for reasonable performance
  const origLenA = aLower.length;
  const origLenB = bLower.length;
  let tailPenalty = 0;
  if (origLenA > 255 || origLenB > 255) {
    const maxChunkedLen = 4096;
    const chunkBound = Math.min(Math.max(origLenA, origLenB), maxChunkedLen);
    for (let offset = 255; offset < chunkBound; offset += 255) {
      const chunkA = aLower.slice(offset, offset + 255);
      const chunkB = bLower.slice(offset, offset + 255);
      if (chunkA.length > 0 && chunkB.length > 0) {
        tailPenalty += levenshtein(chunkA, chunkB);
      } else {
        tailPenalty += Math.abs(chunkA.length - chunkB.length);
      }
    }
    if (origLenA > maxChunkedLen || origLenB > maxChunkedLen) {
      const remA = aLower.slice(maxChunkedLen);
      const remB = bLower.slice(maxChunkedLen);
      tailPenalty +=
        remA === remB
          ? 0
          : Math.max(1, Math.abs(remA.length - remB.length));
    }
  }

  if (aLower.length > 255) aLower = aLower.substring(0, 255);
  if (bLower.length > 255) bLower = bLower.substring(0, 255);

  let prevRow = new Int32Array(aLower.length + 1);
  let currRow = new Int32Array(aLower.length + 1);

  for (let j = 0; j <= aLower.length; j++) {
    prevRow[j] = j;
  }

  for (let i = 1; i <= bLower.length; i++) {
    currRow[0] = i;
    for (let j = 1; j <= aLower.length; j++) {
      const cost = (bLower[i - 1] === aLower[j - 1]) ? 0 : 1;
      const del = (prevRow[j] ?? 0) + 1;
      const ins = (currRow[j - 1] ?? 0) + 1;
      const sub = (prevRow[j - 1] ?? 0) + cost;
      currRow[j] = Math.min(del, ins, sub);
    }
    const temp = prevRow;
    prevRow = currRow;
    currRow = temp;
  }

  return (prevRow[aLower.length] ?? 0) + tailPenalty;
}

/**
 * Simple Metaphone implementation
 */
export function metaphone(word: string): string {
  const vowels = "AEIOU";
  let result = "";
  // Guard against massive strings to prevent OOM / CPU exhaustion
  if (word.length > 255) word = word.slice(0, 255);
  let w = word.toUpperCase().replace(/[^A-Z]/g, "");
  if (!w) return "";

  if (/^(KN|GN|PN|AE|WR)/.test(w)) {
    w = w.slice(1);
  } else if (w.startsWith("WH")) {
    w = "W" + w.slice(2);
  } else if (w.startsWith("X")) {
    w = "S" + w.slice(1);
  }

  for (let i = 0; i < w.length && result.length < 4; i++) {
    const c = w.charAt(i);
    const prev = i > 0 ? w.charAt(i - 1) : "";
    const next = i < w.length - 1 ? w.charAt(i + 1) : "";

    // Skip duplicate adjacent letters
    if (c === prev && c !== "C") continue;

    // Skip vowels except at start
    if (vowels.includes(c) && i > 0) continue;

    // Consonant rules
    if (c === "B" && i === w.length - 1 && prev === "M") continue;
    if (c === "C") {
      if (next === "H") {
        result += "X";
        i++;
      } else if (next !== "" && "IEY".includes(next)) result += "S";
      else result += "K";
    } else if (c === "D") {
      const afterNext = w.charAt(i + 2);
      if (next === "G" && afterNext !== "" && "IEY".includes(afterNext)) {
        result += "J";
        i++;
      } else result += "T";
    } else if (c === "G") {
      if (next === "H") continue;
      if (next !== "" && "IEY".includes(next)) result += "J";
      else result += "K";
    } else if (c === "K" && prev === "C") continue;
    else if (c === "P" && next === "H") {
      result += "F";
      i++;
    } else if (c === "Q") result += "K";
    else if (c === "S" && next === "H") {
      result += "X";
      i++;
    } else if (c === "T" && next === "H") {
      result += "0";
      i++;
    } else if (c === "V") result += "F";
    else if (c === "W" && next !== "" && vowels.includes(next)) result += "W";
    else if (c === "Y" && next !== "" && vowels.includes(next)) result += "Y";
    else if (c === "X") result += "KS";
    else if (c === "Z") result += "S";
    else if (!"HWY".includes(c)) result += c;
  }

  return result;
}

/**
 * Strip accents from text
 */
export function stripAccents(text: string): string {
  const nfd = text.normalize("NFD");
  const stripped = nfd.replace(/[\u0300-\u036f]/g, "");
  return stripped === nfd ? text : stripped.normalize("NFC");
}

/**
 * Simple Soundex implementation for phonetic matching
 */
export function soundex(word: string): string {
  if (!word) return "0000";
  // Guard against massive strings to prevent OOM / CPU exhaustion
  if (word.length > 255) word = word.slice(0, 255);
  const upper = word.toUpperCase().replace(/[^A-Z]/g, "");
  if (!upper) return "0000";

  const first = upper[0] ?? "0";
  const mapping: Record<string, string> = {
    B: "1",
    F: "1",
    P: "1",
    V: "1",
    C: "2",
    G: "2",
    J: "2",
    K: "2",
    Q: "2",
    S: "2",
    X: "2",
    Z: "2",
    D: "3",
    T: "3",
    L: "4",
    M: "5",
    N: "5",
    R: "6",
  };

  let result = first;
  for (let i = 1; i < upper.length && result.length < 4; i++) {
    const char = upper[i];
    if (char && mapping[char]) {
      const code = mapping[char];
      if (code && !result.endsWith(code)) {
        result += code;
      }
    }
  }
  return (result + "000").slice(0, 4);
}

/**
 * Validation patterns
 */
export const VALIDATION_PATTERNS: Record<string, RegExp> = {
  email: /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/,
  phone: /^[+]?(?:[0-9]{1,4}[-\s.]?)?[(]?[0-9]{1,4}[)]?[-\s./0-9]{6,}$/,
  url: /^https?:\/\/[^\s/$.?#][^\s]+$/i,
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  ipv4: /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/,
};

/**
 * Fuzzy match using Levenshtein distance
 */


