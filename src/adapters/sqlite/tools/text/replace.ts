import {
  validateTableExists,
  resolveTextTableTarget,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  buildRegexWhereClause,
} from "./helpers.js";
import { isJsonbSupported } from "../../json-utils.js";
import { validateColumnExists } from "../column-validation.js";
import { isSpatialiteSystemTable } from "../schema/system-filters.js";
import { assertNotShadowTableTarget } from "../table-validation.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  formatHandlerError,
  ValidationError,
  ConflictError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  RegexReplaceOutputSchema,
  TextReplaceCodeModeValidationSchema,
  TextReplaceSchema,
  TextReplaceValidationSchema,
  extractDirectReplaceTrimDottedContext,
} from "../../schemas/text.js";
import { resolveDirectSingleColumnTarget } from "./regex-target.js";

interface ReplaceMutableTarget {
  tableStr: string;
  columnStr: string;
  searchStr: string;
  replaceStr: string;
  expectedVersion: number | undefined;
}

function parseReplaceDottedTable(tableStr: string): ReturnType<typeof parseTableReference> | undefined {
  try {
    let parsedTbl = parseTableReference(tableStr);
    if (
      parsedTbl.schema === undefined &&
      unquoteIdentifier(tableStr.trim()) !== tableStr.trim()
    ) {
      const innerTbl = parseTableReference(unquoteIdentifier(tableStr.trim()));
      if (innerTbl.schema !== undefined && innerTbl.schema !== "") {
        parsedTbl = innerTbl;
      }
    }
    return parsedTbl;
  } catch {
    return undefined;
  }
}

async function resolveFiveArgReplaceFallback(
  adapter: SqliteAdapter,
  state: ReplaceMutableTarget,
  origErr: unknown,
): Promise<Awaited<ReturnType<typeof validateTableExists>>> {
  const parsedTbl = parseReplaceDottedTable(state.tableStr);
  const cleanedVer = state.replaceStr
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();
  if (
    parsedTbl?.schema === undefined ||
    state.expectedVersion !== undefined ||
    !/^[+-]?\d+$/.test(cleanedVer) ||
    !Number.isSafeInteger(Number(cleanedVer))
  ) {
    throw origErr;
  }

  try {
    const fallbackCheck = await validateTableExists(adapter, parsedTbl.schema);
    state.expectedVersion = Number(cleanedVer);
    state.replaceStr = state.searchStr;
    state.searchStr = state.columnStr;
    state.columnStr = parsedTbl.table;
    state.tableStr = parsedTbl.schema;
    return fallbackCheck;
  } catch {
    const innerCol = parseTableReference(parsedTbl.table);
    if (
      innerCol.schema === undefined ||
      innerCol.schema === "" ||
      innerCol.table === ""
    ) {
      throw origErr;
    }
    try {
      const threePartTbl = `${quoteSingleIdentifier(parsedTbl.schema)}.${quoteSingleIdentifier(innerCol.schema)}`;
      const fallback3Check = await validateTableExists(adapter, threePartTbl);
      state.expectedVersion = Number(cleanedVer);
      state.replaceStr = state.searchStr;
      state.searchStr = state.columnStr;
      state.columnStr = innerCol.table;
      state.tableStr = threePartTbl;
      return fallback3Check;
    } catch {
      throw origErr;
    }
  }
}

async function resolveReplaceTarget(
  adapter: SqliteAdapter,
  params: unknown,
  schema: string | undefined,
  state: ReplaceMutableTarget,
  isCodeMode: boolean,
): Promise<{
  tableCheck: Awaited<ReturnType<typeof validateTableExists>>;
  resolvedCol: string;
}> {
  if (!isCodeMode) {
    const resolved = await resolveDirectSingleColumnTarget(
      adapter,
      params,
      {
        table: state.tableStr,
        column: state.columnStr,
        schema,
      },
      extractDirectReplaceTrimDottedContext,
      false,
    );
    state.tableStr = resolved.table;
    state.columnStr = resolved.column;
    return { tableCheck: resolved.tableCheck, resolvedCol: resolved.resolvedCol };
  }

  const resolvedTarget = {
    table: state.tableStr,
    column: state.columnStr,
    schema,
  };
  let tableCheck: Awaited<ReturnType<typeof validateTableExists>>;
  try {
    tableCheck = await resolveTextTableTarget(adapter, resolvedTarget);
    state.tableStr = resolvedTarget.table;
    state.columnStr = resolvedTarget.column;
  } catch (err: unknown) {
    // [INVARIANT] Explicit `schema` forbids 5-arg positional fallback so
    // unknown schemas surface DATABASE_NOT_FOUND rather than TABLE_NOT_FOUND.
    if (schema !== undefined) {
      throw err;
    }
    tableCheck = await resolveFiveArgReplaceFallback(adapter, state, err);
  }
  const resolvedCol = await validateColumnExists(
    adapter,
    state.tableStr,
    state.columnStr,
  );
  return { tableCheck, resolvedCol };
}

function buildReplaceUpdateQuery(
  table: string,
  column: string,
  whereSql: string,
  whereParams: unknown[],
  state: ReplaceMutableTarget,
): { sql: string; queryParams: unknown[] } {
  const queryParams: unknown[] = [];
  const jsonbSupported = isJsonbSupported();
  const isJsonbBlobExpr = `typeof(${column}) = 'blob' AND COALESCE(json_valid(${column}, 8), 0) = 1`;
  const valExpr = jsonbSupported
    ? `CASE WHEN ${isJsonbBlobExpr} THEN json(${column}) ELSE ${column} END`
    : column;
  const setExpr = jsonbSupported
    ? `CASE WHEN ${isJsonbBlobExpr} THEN CASE WHEN COALESCE(json_valid(replace(json(${column}), ?, ?), 1), 0) = 1 THEN jsonb(replace(json(${column}), ?, ?)) ELSE replace(json(${column}), ?, ?) END ELSE replace(${column}, ?, ?) END`
    : `replace(${column}, ?, ?)`;
  const versionUpdate =
    state.expectedVersion !== undefined ? ", _version = _version + 1" : "";

  if (jsonbSupported) {
    queryParams.push(
      state.searchStr,
      state.replaceStr,
      state.searchStr,
      state.replaceStr,
      state.searchStr,
      state.replaceStr,
      state.searchStr,
      state.replaceStr,
    );
  } else {
    queryParams.push(state.searchStr, state.replaceStr);
  }

  const whereParts: string[] = [];
  if (whereSql !== "") {
    whereParts.push(`(${whereSql})`);
    queryParams.push(...whereParams);
  }
  if (state.expectedVersion !== undefined) {
    whereParts.push(`typeof(_version) = 'integer' AND _version = ?`);
    queryParams.push(state.expectedVersion);
    const notExistsWhere =
      whereSql !== ""
        ? `(${whereSql}) AND (_version IS NULL OR typeof(_version) != 'integer' OR _version != ?)`
        : `(_version IS NULL OR typeof(_version) != 'integer' OR _version != ?)`;
    whereParts.push(
      `NOT EXISTS (SELECT 1 FROM ${table} WHERE ${notExistsWhere})`,
    );
    if (whereSql !== "") {
      queryParams.push(...whereParams);
    }
    queryParams.push(state.expectedVersion);
  }
  whereParts.push(`instr(${valExpr}, ?) > 0`);
  queryParams.push(state.searchStr);

  return {
    sql: `UPDATE ${table} SET ${column} = ${setExpr}${versionUpdate} WHERE ${whereParts.join(" AND ")}`,
    queryParams,
  };
}

function validateReplaceColumnAndVersion(
  resolvedCol: string,
  tableStr: string,
  tableCheck: { table: string; schema: string },
  existingColumns: ReadonlySet<string>,
  expectedVersion: number | undefined,
): string {
  const colName = resolveBareColumnName(
    resolvedCol,
    tableCheck.table,
    existingColumns,
    tableCheck.schema,
  );
  if (colName.toLowerCase() === "_version") {
    throw new ValidationError(
      "Cannot directly modify the '_version' column. It is managed automatically by optimistic concurrency control.",
    );
  }

  const hasVersionCol = existingColumns.has("_version");
  if (hasVersionCol && expectedVersion === undefined) {
    throw new ConflictError(
      `expectedVersion is required when updating versioned table '${tableStr}'`,
      "CONFLICT_ERROR",
      {
        conflictType: "missing_expected_version",
        suggestion:
          "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
      },
    );
  }
  if (!hasVersionCol && expectedVersion !== undefined) {
    throw new ValidationError(
      `expectedVersion was provided, but table '${tableStr}' is not versioned (missing _version column)`,
    );
  }
  return colName;
}

async function verifyReplaceZeroRowsVersion(
  adapter: SqliteAdapter,
  table: string,
  whereSql: string,
  whereParams: unknown[],
  expectedVersion: number,
): Promise<void> {
  const checkSql =
    whereSql !== ""
      ? `SELECT _version, typeof(_version) AS vtype FROM ${table} WHERE ${whereSql}`
      : `SELECT _version, typeof(_version) AS vtype FROM ${table}`;
  const checkRes = await adapter.executeReadQuery(
    checkSql,
    whereSql !== "" ? whereParams : [],
  );
  const matchedRows = checkRes.rows ?? [];
  const hasConflictOrNotFound =
    matchedRows.length === 0 ||
    matchedRows.some(
      (r) =>
        r["vtype"] !== "integer" || Number(r["_version"]) !== expectedVersion,
    );
  if (hasConflictOrNotFound) {
    throw new ConflictError(
      `Version conflict or row not found. expectedVersion ${String(expectedVersion)} was provided but no matching row with that version exists.`,
      "CONFLICT_ERROR",
      {
        conflictType: "version_mismatch_or_not_found",
        suggestion: "Verify the row exists and the version matches.",
      },
    );
  }
}

async function handleTextReplace(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  try {
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? TextReplaceCodeModeValidationSchema.parse(params)
      : TextReplaceValidationSchema.parse(params);
    const state: ReplaceMutableTarget = {
      tableStr: input.table,
      columnStr: input.column,
      searchStr: input.search,
      replaceStr: input.replacement,
      expectedVersion: input.expectedVersion,
    };

    const { tableCheck, resolvedCol } = await resolveReplaceTarget(
      adapter,
      params,
      input.schema,
      state,
      isCodeMode,
    );
    if (
      tableCheck.table.toLowerCase().startsWith("sqlite_") ||
      isSpatialiteSystemTable(tableCheck.table)
    ) {
      throw new ValidationError("Cannot modify system tables");
    }
    await assertNotShadowTableTarget(
      adapter,
      tableCheck.schema,
      tableCheck.table,
      state.tableStr,
    );

    const table = formatRegexTable(state.tableStr, tableCheck);
    const existingColumns = await getTableColumnSet(adapter, tableCheck);
    const colName = validateReplaceColumnAndVersion(
      resolvedCol,
      state.tableStr,
      tableCheck,
      existingColumns,
      state.expectedVersion,
    );

    const column = quoteSingleIdentifier(colName);
    const { whereSql, whereParams } = await buildRegexWhereClause(
      adapter,
      state.tableStr,
      table,
      tableCheck.table,
      input,
      existingColumns,
    );
    const { sql, queryParams } = buildReplaceUpdateQuery(
      table,
      column,
      whereSql,
      whereParams,
      state,
    );
    const result = await adapter.executeWriteQuery(sql, queryParams);

    if (result.rowsAffected === 0 && state.expectedVersion !== undefined) {
      await verifyReplaceZeroRowsVersion(
        adapter,
        table,
        whereSql,
        whereParams,
        state.expectedVersion,
      );
    }

    return {
      success: true,
      rowsAffected: result.rowsAffected,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Replace text in column
 */
export function createTextReplaceTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_replace",
    description: "Replace text in a column using SQLite replace() function.",
    group: "text",
    inputSchema: TextReplaceSchema,
    outputSchema: RegexReplaceOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Text Replace"),
    handler: (params: unknown, context: RequestContext) =>
      handleTextReplace(adapter, params, context),
  };
}
