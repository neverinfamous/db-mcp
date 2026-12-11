import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  buildWhereClause,
  getWhereClause,
  type WhereCondition,
} from "../../../../utils/where-clause.js";
import {
  formatSafeRowCells,
  splitDottedTableColumn,
} from "../../../sqlite/tools/stats/helpers.js";
import {
  validateColumnInTable,
  validateWindowTableExists,
  type WindowTableMetadata,
} from "./table-column-validation.js";

/**
 * Numeric column types for validation.
 */
export const NUMERIC_TYPES = new Set([
  "integer",
  "int",
  "int2",
  "int4",
  "int8",
  "real",
  "float",
  "double",
  "numeric",
  "num",
  "decimal",
  "number",
  "smallint",
  "bigint",
  "tinyint",
  "mediumint",
  "boolean",
  "bool",
]);

/**
 * Check if a column type string matches a known numeric type.
 */
export function isNumericType(typeStr: string): boolean {
  const lower = typeStr.trim().toLowerCase();
  if (lower === "" || lower === "any") return true;
  const normalized = lower.replace(/^unsigned\s+/, "");
  if (normalized.startsWith("big int")) return true;
  for (const nt of NUMERIC_TYPES) {
    if (
      normalized === nt ||
      normalized.startsWith(`${nt}(`) ||
      normalized.startsWith(`${nt} `)
    ) {
      return true;
    }
  }
  return false;
}

export function splitWindowTargetWithOuterUnwrap(
  val: string,
): { table: string; column: string } | null {
  const direct =
    splitDottedTableColumn(val) ??
    splitDottedTableColumn(unquoteIdentifier(val));
  if (
    direct !== null &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(direct.table.trim()) &&
    /^["'`[].*["'`\]]$/.test(direct.column.trim())
  ) {
    const inner = splitDottedTableColumn(unquoteIdentifier(direct.column));
    if (inner !== null) {
      return {
        table: `${direct.table}.${inner.table}`,
        column: inner.column,
      };
    }
  }
  return direct;
}

async function loadNumericColumnTypeMap(
  adapter: NativeSqliteAdapter,
  tableNameRef: string,
  tableCheck: { schema?: string; table: string },
): Promise<Map<string, string>> {
  let tableInfo: { rows?: Record<string, unknown>[] } | undefined;
  try {
    tableInfo = await adapter.executeReadQuery(
      `SELECT name, type FROM pragma_table_xinfo(?, ?)`,
      [tableCheck.table, tableCheck.schema ?? null],
    );
  } catch {
    // Schema may not exist (e.g., table with literal dot)
  }
  if (!tableInfo?.rows || tableInfo.rows.length === 0) {
    try {
      tableInfo = await adapter.executeReadQuery(
        `SELECT name, type FROM pragma_table_xinfo(?)`,
        [tableCheck.table],
      );
    } catch {
      // Ignore
    }
  }
  const columnMap = new Map(
    (tableInfo?.rows ?? []).map((c) => [
      rowString(c, "name").toLowerCase(),
      rowString(c, "type").toLowerCase(),
    ]),
  );
  if (columnMap.size === 0) {
    try {
      const desc = await adapter.describeTable(tableNameRef);
      for (const c of desc.columns ?? []) {
        columnMap.set(c.name.toLowerCase(), (c.type ?? "").toLowerCase());
      }
    } catch {
      // Ignore
    }
  }
  return columnMap;
}

/**
 * Validate that a column is a numeric type.
 */
export async function validateNumericColumn(
  adapter: NativeSqliteAdapter,
  tableNameRef: string,
  columnName: string,
  allowSwappedSchema = false,
  resolvedMeta?: WindowTableMetadata,
): Promise<void> {
  const tableCheck = resolvedMeta
    ? {
        table: resolvedMeta.table,
        ...(resolvedMeta.schema !== null
          ? { schema: resolvedMeta.schema }
          : {}),
      }
    : await validateWindowTableExists(
        adapter,
        tableNameRef,
        allowSwappedSchema,
      );
  let resolvedColName: string | undefined;
  try {
    resolvedColName = await validateColumnInTable(
      adapter,
      tableNameRef,
      columnName,
      allowSwappedSchema,
      resolvedMeta,
    );
  } catch {
    resolvedColName = undefined;
  }

  const columnMap =
    resolvedMeta?.columnTypesByLower && resolvedMeta.columnTypesByLower.size > 0
      ? resolvedMeta.columnTypesByLower
      : await loadNumericColumnTypeMap(adapter, tableNameRef, tableCheck);
  const colParsed = parseTableReference(columnName);
  const unquotedCol = unquoteIdentifier(columnName).toLowerCase();
  const prefix = `${tableCheck.table.toLowerCase()}.`;
  const parsedCol =
    unquotedCol.startsWith(prefix) && unquotedCol.length > prefix.length
      ? unquoteIdentifier(unquotedCol.slice(prefix.length))
      : colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
        ? colParsed.table.toLowerCase()
        : unquotedCol;
  const colType =
    (resolvedColName !== undefined
      ? columnMap.get(resolvedColName.toLowerCase())
      : undefined) ??
    columnMap.get(columnName.toLowerCase()) ??
    columnMap.get(unquotedCol) ??
    columnMap.get(parsedCol) ??
    "";

  if (!isNumericType(colType)) {
    throw new ValidationError(
      `Column '${columnName}' in table '${tableNameRef}' is not numeric (type: ${colType || "unknown"}). This operation requires a numeric column.`,
      "VALIDATION_ERROR",
      {
        suggestion:
          "Use numeric columns (INTEGER, REAL, FLOAT, etc.) for statistical analysis.",
        details: {
          resourceType: "column",
          resourceName: columnName,
          table: tableNameRef,
        },
      },
    );
  }
}

export function preParseLagLeadTargetSplit(aliasedParams: unknown): {
  unsplitTableCandidate?: string;
  unsplitMissingField: "column" | "orderBy";
  rawSelectColumnsWasSingleString: boolean;
} {
  let unsplitTableCandidate: string | undefined;
  let unsplitMissingField: "column" | "orderBy" = "column";
  let rawSelectColumnsWasSingleString = false;
  if (isRecord(aliasedParams)) {
    if (
      typeof aliasedParams["selectColumns"] === "string" &&
      !aliasedParams["selectColumns"].includes(",") &&
      !aliasedParams["selectColumns"].trim().startsWith("[")
    ) {
      rawSelectColumnsWasSingleString = true;
    }
    const hasOrderBy =
      aliasedParams["orderBy"] !== undefined ||
      aliasedParams["order"] !== undefined ||
      aliasedParams["sort"] !== undefined ||
      aliasedParams["sortBy"] !== undefined ||
      aliasedParams["orderColumn"] !== undefined ||
      aliasedParams["sortColumn"] !== undefined;
    const buildUnsplitCand = (tbl: string): string => {
      const rawSchema =
        aliasedParams["schema"] ??
        aliasedParams["database"] ??
        aliasedParams["db"] ??
        aliasedParams["alias"];
      return typeof rawSchema === "string" && rawSchema.trim() !== ""
        ? `${unquoteIdentifier(rawSchema.trim())}.${quoteSingleIdentifier(unquoteIdentifier(tbl))}`
        : tbl;
    };
    if (
      typeof aliasedParams["table"] === "string" &&
      aliasedParams["column"] === undefined
    ) {
      const split = splitWindowTargetWithOuterUnwrap(aliasedParams["table"]);
      if (split !== null) {
        unsplitTableCandidate = buildUnsplitCand(aliasedParams["table"]);
        unsplitMissingField = "column";
        aliasedParams["table"] = split.table;
        aliasedParams["column"] = split.column;
      }
    } else if (
      typeof aliasedParams["column"] === "string" &&
      aliasedParams["table"] === undefined
    ) {
      const split = splitWindowTargetWithOuterUnwrap(aliasedParams["column"]);
      if (split !== null) {
        aliasedParams["table"] = split.table;
        aliasedParams["column"] = split.column;
      }
    } else if (
      typeof aliasedParams["table"] === "string" &&
      typeof aliasedParams["column"] === "string" &&
      !hasOrderBy
    ) {
      const split = splitWindowTargetWithOuterUnwrap(aliasedParams["table"]);
      if (split !== null) {
        unsplitTableCandidate = buildUnsplitCand(aliasedParams["table"]);
        unsplitMissingField = "orderBy";
        aliasedParams["table"] = split.table;
        aliasedParams["orderBy"] = aliasedParams["column"];
        aliasedParams["column"] = split.column;
      }
    }
  }
  return {
    ...(unsplitTableCandidate !== undefined ? { unsplitTableCandidate } : {}),
    unsplitMissingField,
    rawSelectColumnsWasSingleString,
  };
}

function normalizeWindowConditions(
  adapter: NativeSqliteAdapter,
  table: string,
  conditions: WhereCondition[] | undefined,
  isCodeMode: boolean,
  resolvedMeta?: WindowTableMetadata,
): Promise<WhereCondition[] | undefined> {
  if (!conditions || conditions.length === 0) {
    return Promise.resolve(undefined);
  }
  return conditions.reduce<Promise<WhereCondition[]>>(
    (accPromise, cond) =>
      accPromise.then(async (acc) => {
        if (cond.isExpression) {
          acc.push(cond);
          return acc;
        }
        const resolvedCondCol = await validateColumnInTable(
          adapter,
          table,
          cond.column,
          isCodeMode,
          resolvedMeta,
        );
        acc.push(
          /^(rowid|_rowid_|oid)$/i.test(resolvedCondCol)
            ? {
                ...cond,
                column: resolvedCondCol.toLowerCase(),
                isExpression: true,
              }
            : {
                ...cond,
                column: quoteSingleIdentifier(resolvedCondCol),
              },
        );
        return acc;
      }),
    Promise.resolve([]),
  );
}

export async function buildNormalizedWindowWhere(
  adapter: NativeSqliteAdapter,
  table: string,
  input: {
    conditions?: WhereCondition[] | undefined;
    whereClause?: string | undefined;
  },
  isCodeMode: boolean,
  resolvedMeta?: WindowTableMetadata,
): Promise<{ whereSql: string; whereParams: unknown[] }> {
  const hasWhereClause =
    "whereClause" in input && Boolean(input.whereClause);
  if (!input.conditions && !hasWhereClause) {
    return { whereSql: "", whereParams: [] };
  }
  const normalizedConditions = await normalizeWindowConditions(
    adapter,
    table,
    input.conditions,
    isCodeMode,
    resolvedMeta,
  );
  const { sql, params } = buildWhereClause(
    normalizedConditions,
    getWhereClause(input),
  );
  return { whereSql: sql, whereParams: params };
}

export function formatWindowResultRows(
  rows: Record<string, unknown>[] | undefined,
): Record<string, unknown>[] {
  return rows?.map((row) => formatSafeRowCells(row)) ?? [];
}
