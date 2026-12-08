/**
 * Text Case Tool
 *
 * Converts text column values to uppercase or lowercase.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { stringifyWithBigInt } from "../../../../utils/json-stringify.js";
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
  type ErrorResponse,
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
  isOneOf,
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

interface CaseMutableTarget {
  effectiveTable: string;
  effectiveColumn: string;
  normalizedMode: string;
  schema: string | undefined;
}

async function resolveShiftedDotCaseTable(
  adapter: SqliteAdapter,
  effectiveTable: string,
  parsedTable: { schema: string; table: string },
): Promise<{
  resolved: { schema: string; table: string };
  nextTable: string;
  nextCol: string;
} | undefined> {
  try {
    const resolved = await validateTableExists(adapter, parsedTable.schema);
    return { resolved, nextTable: parsedTable.schema, nextCol: parsedTable.table };
  } catch {
    const cleanTbl = unquoteIdentifier(effectiveTable.trim());
    const tblParts = splitUnquotedDots(cleanTbl).filter((p) => p !== "");
    if (tblParts.length < 2) return undefined;
    const candidateTblPart = tblParts.slice(0, -1).join(".");
    const candidateColPart = tblParts[tblParts.length - 1] ?? "";
    try {
      const resolved = await validateTableExists(adapter, candidateTblPart);
      return { resolved, nextTable: candidateTblPart, nextCol: candidateColPart };
    } catch {
      const innerCol = parseTableReference(parsedTable.table);
      if (
        innerCol.schema === undefined ||
        innerCol.schema === "" ||
        innerCol.table === ""
      ) {
        return undefined;
      }
      try {
        const nextTable = buildAttachedCandidateTable(
          parsedTable.schema,
          innerCol.schema,
        );
        const resolved = await validateTableExists(adapter, nextTable);
        return { resolved, nextTable, nextCol: innerCol.table };
      } catch {
        return undefined;
      }
    }
  }
}

async function tryShiftCaseSchemaTable(
  adapter: SqliteAdapter,
  state: CaseMutableTarget,
): Promise<{ schema: string; table: string } | undefined> {
  // [INVARIANT] Explicit `schema` forbids table.column shifting so
  // unknown schemas surface DATABASE_NOT_FOUND rather than TABLE_NOT_FOUND.
  if (state.schema !== undefined) {
    return undefined;
  }
  let parsedTable = parseTableReference(state.effectiveTable);
  if (
    parsedTable.schema === undefined &&
    unquoteIdentifier(state.effectiveTable.trim()) !== state.effectiveTable.trim()
  ) {
    const innerTbl = parseTableReference(
      unquoteIdentifier(state.effectiveTable.trim()),
    );
    if (innerTbl.schema !== undefined && innerTbl.schema !== "") {
      parsedTable = innerTbl;
    }
  }
  if (parsedTable.schema === undefined) {
    return undefined;
  }
  const candidateMode = normalizeCaseModeString(state.effectiveColumn);
  if (!isOneOf(candidateMode, VALID_TEXT_CASE_MODES)) {
    return undefined;
  }
  const shifted = await resolveShiftedDotCaseTable(adapter, state.effectiveTable, {
    schema: parsedTable.schema,
    table: parsedTable.table,
  });
  if (shifted === undefined) {
    return undefined;
  }
  state.effectiveTable = shifted.nextTable;
  state.effectiveColumn = shifted.nextCol;
  state.normalizedMode = candidateMode;
  return shifted.resolved;
}

async function resolveCaseTarget(
  adapter: SqliteAdapter,
  params: unknown,
  rawModeInput: string | undefined,
  state: CaseMutableTarget,
  isCodeMode: boolean,
): Promise<{ tableCheck: { schema: string; table: string }; resolvedCol: string }> {
  if (!isCodeMode) {
    if (!state.normalizedMode || !isOneOf(state.normalizedMode, VALID_TEXT_CASE_MODES)) {
      throw new ValidationError(
        `Invalid mode '${rawModeInput ?? ""}'. Must be one of: ${VALID_TEXT_CASE_MODES.join(", ")}`,
      );
    }
    const resolved = await resolveDirectSingleColumnTarget(
      adapter,
      params,
      {
        table: state.effectiveTable,
        column: state.effectiveColumn,
        schema: state.schema,
      },
      extractDirectCaseSubstringDottedContext,
      true,
    );
    state.effectiveTable = resolved.table;
    state.effectiveColumn = resolved.column;
    return { tableCheck: resolved.tableCheck, resolvedCol: resolved.resolvedCol };
  }

  let preValidatedTableCheck: { schema: string; table: string } | undefined;
  if (!state.normalizedMode || !isOneOf(state.normalizedMode, VALID_TEXT_CASE_MODES)) {
    preValidatedTableCheck = await tryShiftCaseSchemaTable(adapter, state);
  }
  if (!state.normalizedMode || !isOneOf(state.normalizedMode, VALID_TEXT_CASE_MODES)) {
    throw new ValidationError(
      `Invalid mode '${rawModeInput ?? ""}'. Must be one of: ${VALID_TEXT_CASE_MODES.join(", ")}`,
    );
  }

  let tableCheck: { schema: string; table: string };
  if (preValidatedTableCheck !== undefined) {
    tableCheck = preValidatedTableCheck;
  } else {
    const resolvedTarget = {
      table: state.effectiveTable,
      column: state.effectiveColumn,
      schema: state.schema,
    };
    try {
      tableCheck = await resolveTextTableTarget(adapter, resolvedTarget);
      state.effectiveTable = resolvedTarget.table;
      state.effectiveColumn = resolvedTarget.column;
    } catch (err: unknown) {
      const shifted = await tryShiftCaseSchemaTable(adapter, state);
      if (shifted === undefined) {
        throw err;
      }
      tableCheck = shifted;
    }
  }

  try {
    const resolvedCol = await validateColumnExists(
      adapter,
      state.effectiveTable,
      state.effectiveColumn,
    );
    return { tableCheck, resolvedCol };
  } catch (colErr: unknown) {
    const shifted = await tryShiftCaseSchemaTable(adapter, state);
    if (shifted === undefined) {
      throw colErr;
    }
    const resolvedCol = await validateColumnExists(
      adapter,
      state.effectiveTable,
      state.effectiveColumn,
    );
    return { tableCheck: shifted, resolvedCol };
  }
}

const UTF8_DECODER = new TextDecoder();

function formatCaseTransformedValue(
  rawTransformed: unknown,
  normalizedMode: string,
): unknown {
  if (rawTransformed === null || rawTransformed === undefined) {
    return rawTransformed;
  }
  let textVal: string;
  if (rawTransformed instanceof Uint8Array) {
    const slice =
      rawTransformed.length > 300000
        ? rawTransformed.subarray(0, 300000)
        : rawTransformed;
    textVal = UTF8_DECODER.decode(slice);
  } else if (typeof rawTransformed === "string") {
    textVal = rawTransformed;
  } else if (typeof rawTransformed === "object") {
    try {
      textVal = stringifyWithBigInt(rawTransformed);
    } catch {
      textVal = "[unserializable]";
    }
  } else {
    textVal =
      typeof rawTransformed === "number" || typeof rawTransformed === "boolean"
        ? String(rawTransformed)
        : typeof rawTransformed === "bigint"
          ? rawTransformed.toString()
          : "";
  }

  const cased =
    normalizedMode === "upper" ? textVal.toUpperCase() : textVal.toLowerCase();
  return cased.length > 10000 ? truncateSurrogateSafe(cased, 10000) : cased;
}

async function executeTextCaseQuery(
  adapter: SqliteAdapter,
  params: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const input = isCodeMode
    ? TextCaseCodeModeValidationSchema.parse(params)
    : TextCaseValidationSchema.parse(params);
  const queryParams: unknown[] = [];

  const state: CaseMutableTarget = {
    effectiveTable: input.table,
    effectiveColumn: input.column,
    normalizedMode: normalizeCaseModeString(input.mode),
    schema: input.schema,
  };
  const { tableCheck, resolvedCol } = await resolveCaseTarget(
    adapter,
    params,
    input.mode,
    state,
    isCodeMode,
  );

  const table = formatRegexTable(state.effectiveTable, tableCheck);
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
  const sqlFunc = state.normalizedMode === "upper" ? "upper" : "lower";
  const caseExpr = `${sqlFunc}(substr(${valExpr}, 1, 10000)) AS __mcp_transformed__`;
  let sql = await buildRegexSelectSql(adapter, table, tableCheck, caseExpr);
  if (input.conditions || input.whereClause) {
    const { whereSql, whereParams } = await buildRegexWhereClause(
      adapter,
      state.effectiveTable,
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
  const results: { rowid: number | string; transformed: unknown }[] = [];
  for (let i = 0; i < (result.rows ?? []).length; i++) {
    const row = result.rows?.[i];
    if (!row) continue;
    const rawTransformed =
      row["__mcp_transformed__"] !== undefined
        ? row["__mcp_transformed__"]
        : row["transformed"];
    results.push({
      rowid: extractRowId(row, i),
      transformed: formatCaseTransformedValue(
        rawTransformed,
        state.normalizedMode,
      ),
    });
  }

  return {
    success: true,
    rowCount: results.length,
    results,
  };
}

async function handleTextCase(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    return await executeTextCaseQuery(
      adapter,
      params,
      context.isCodeMode === true,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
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
    handler: (params: unknown, context: RequestContext) =>
      handleTextCase(adapter, params, context),
  };
}
