/**
 * Text Concat Tool
 *
 * Concatenates multiple columns with an optional separator.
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
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  TextConcatCodeModeValidationSchema,
  TextConcatOutputSchema,
  TextConcatSchema,
  TextConcatValidationSchema,
} from "../../schemas/text.js";
import {
  validateTableExists,
  validateColumnExists,
  validateColumnsExist,
  resolveTextSchemaTarget,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  formatTextColumnValueExpr,
  buildRegexSelectSql,
  buildRegexWhereClause,
  truncateSurrogateSafe,
  buildAttachedCandidateTable,
} from "./helpers.js";
import { resolveDirectConcatTarget } from "./regex-target.js";

export function createTextConcatTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_concat",
    description: "Concatenate multiple columns with optional separator.",
    group: "text",
    inputSchema: TextConcatSchema,
    outputSchema: TextConcatOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Concat"),
    handler: async (params: unknown, context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const isCodeMode = context.isCodeMode === true;
        const input = isCodeMode
          ? TextConcatCodeModeValidationSchema.parse(params)
          : TextConcatValidationSchema.parse(params);

        // Validate and quote identifiers, then verify columns exist
        let effectiveTable = input.table;
        let effectiveColumns = input.columns;
        let tableCheck: { schema: string; table: string };
        let resolvedCols: string[];

        if (!isCodeMode) {
          const resolved = await resolveDirectConcatTarget(
            adapter,
            params,
            input,
          );
          effectiveTable = resolved.table;
          effectiveColumns = resolved.columns;
          tableCheck = resolved.tableCheck;
          resolvedCols = resolved.resolvedCols;
        } else {
          const resolveUnscopedTable = async (): Promise<{
            schema: string;
            table: string;
          }> => {
          let resolvedCheck: { schema: string; table: string } | undefined;
          try {
            return await validateTableExists(adapter, effectiveTable);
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
                    resolvedCheck = await validateTableExists(
                      adapter,
                      candidateTable,
                    );
                    effectiveTable = candidateTable;
                  } catch {
                    // Fall through to multi-column / error handling
                  }
                }
              }
              if (resolvedCheck === undefined && effectiveColumns.length >= 2) {
                const candidateTable = buildAttachedCandidateTable(
                  unquoteIdentifier(effectiveTable.trim()),
                  unquoteIdentifier(firstCol.trim()),
                );
                try {
                  resolvedCheck = await validateTableExists(
                    adapter,
                    candidateTable,
                  );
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
                      resolvedCheck = await validateTableExists(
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
              if (resolvedCheck === undefined) {
                throw err;
              }
            } else if (
              parsedTbl.schema !== undefined &&
              parsedTbl.schema !== ""
            ) {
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
                  resolvedCheck = await validateTableExists(
                    adapter,
                    swappedTable,
                  );
                  effectiveTable = swappedTable;
                }
              } catch {
                // Fall through to qualified column check
              }
              if (resolvedCheck === undefined) {
                try {
                  const innerParsed = parseTableReference(parsedTbl.table);
                  const candidateTable =
                    innerParsed.schema !== undefined &&
                    innerParsed.schema !== ""
                      ? buildAttachedCandidateTable(
                          parsedTbl.schema,
                          innerParsed.schema,
                        )
                      : parsedTbl.schema;
                  const candidateFirstCol =
                    innerParsed.schema !== undefined &&
                    innerParsed.schema !== ""
                      ? innerParsed.table
                      : parsedTbl.table;
                  resolvedCheck = await validateTableExists(
                    adapter,
                    candidateTable,
                  );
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
          if (resolvedCheck === undefined) {
            throw new Error("Unable to resolve table");
          }
          return resolvedCheck;
        };

          tableCheck = await resolveTextSchemaTarget(
            adapter,
            input.schema,
            input.schema !== undefined
              ? () => validateTableExists(adapter, effectiveTable)
              : resolveUnscopedTable,
          );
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

        const valExprs = colInfo.map((c) =>
          formatTextColumnValueExpr(
            c.quotedCol,
            quoteSingleIdentifier(c.colAlias),
          ),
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
