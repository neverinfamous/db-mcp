/**
 * Target Schema & Dynamic Numeric Column Helpers for Stats Tools
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { preprocessStatsDirectBase } from "../../schemas/stats.js";
import { resolveValidatedSchemaAndTable } from "../performance/indexes.js";
import { validateIdentifierReference } from "../table-validation.js";
import {
  resolveDottedTableAndColumn,
  splitDottedTableColumn,
} from "./numeric-helpers.js";

/**
 * Validate an explicit `schema` parameter (`schema`/`database`/`db`/`alias`)
 * against `PRAGMA database_list` (`DATABASE_NOT_FOUND` / `INVALID_IDENTIFIER`)
 * and resolve the qualified `schema.table` target, including Code Mode
 * dotted `table.column` fallback when `isCodeMode === true`.
 */
export async function resolveExplicitStatsSchemaTarget(
  adapter: SqliteAdapter,
  schemaInput: string,
  tableInput: string,
  columnInput: string | undefined,
  isCodeMode = true,
): Promise<{
  effectiveTable: string;
  effectiveColumn: string | undefined;
  tableCheck: { schema: string; table: string };
}> {
  const effectiveTable = tableInput;
  let effectiveColumn = columnInput;
  let validatedSchema: string;
  let matchedTable: string | undefined;

  try {
    const res = await resolveValidatedSchemaAndTable(
      adapter,
      schemaInput,
      effectiveTable,
      isCodeMode,
    );
    validatedSchema = res.validatedSchema;
    matchedTable = res.matchedTable;
  } catch (err: unknown) {
    if (err instanceof ResourceNotFoundError && err.code === "TABLE_NOT_FOUND") {
      validateIdentifierReference(effectiveTable);
    }
    if (isCodeMode && effectiveColumn === undefined) {
      const rawUnq = unquoteIdentifier(effectiveTable);
      const dottedResolved =
        (await resolveDottedTableAndColumn(
          adapter,
          `${unquoteIdentifier(schemaInput.trim())}.${rawUnq}`,
        )) ??
        splitDottedTableColumn(effectiveTable) ??
        (rawUnq !== effectiveTable.trim()
          ? splitDottedTableColumn(rawUnq)
          : null);
      if (dottedResolved !== null) {
        try {
          const splitTblPart = dottedResolved.table.toLowerCase().startsWith(
            `${unquoteIdentifier(schemaInput.trim()).toLowerCase()}.`,
          )
            ? dottedResolved.table.slice(
                unquoteIdentifier(schemaInput.trim()).length + 1,
              )
            : dottedResolved.table;
          const splitRes = await resolveValidatedSchemaAndTable(
            adapter,
            schemaInput,
            splitTblPart,
            isCodeMode,
          );
          validatedSchema = splitRes.validatedSchema;
          matchedTable = splitRes.matchedTable;
          effectiveColumn = dottedResolved.column;
        } catch {
          throw err;
        }
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }

  const resolvedTable = matchedTable ?? unquoteIdentifier(effectiveTable);
  const safeQualifiedTable = `${quoteSingleIdentifier(validatedSchema)}.${quoteSingleIdentifier(resolvedTable)}`;
  return {
    effectiveTable: safeQualifiedTable,
    effectiveColumn,
    tableCheck: {
      schema: validatedSchema,
      table: resolvedTable,
    },
  };
}

/**
 * When an aggregate query on a column with empty/dynamic declared type (`""` or `"any"`,
 * such as FTS5 columns, computed VIEW expressions, or untyped columns) yields 0 numeric
 * values, verify whether the column actually holds non-numeric (`text`/`blob`) data
 * (or is a text-only FTS5 virtual column) and throw `VALIDATION_ERROR` if so.
 *
 * Preserves declared numeric columns containing dirty strings (e.g. `REAL` with `'not a number'`),
 * empty untyped tables (`CREATE TABLE dyn (val)`), and numeric `UNINDEXED` FTS5 columns.
 */
export async function assertDynamicNumericColumn(
  adapter: SqliteAdapter,
  effectiveTable: string,
  tableCheck: { schema: string; table: string },
  resolvedCol: string,
  requestedColumn: string,
  safeTable: string,
  quotedCol: string,
  whereClauseSql: string,
  nonnumCount: number,
): Promise<void> {
  const pragmaQuery = tableCheck.schema
    ? "SELECT name, type, hidden FROM pragma_table_xinfo(?, ?)"
    : "SELECT name, type, hidden FROM pragma_table_xinfo(?)";
  const pragmaParams: unknown[] = tableCheck.schema
    ? [tableCheck.table, tableCheck.schema]
    : [tableCheck.table];

  let pragmaRows: Record<string, unknown>[];
  try {
    const pragmaRes = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
    pragmaRows = pragmaRes.rows ?? [];
  } catch {
    return;
  }

  const matchedRow = pragmaRows.find(
    (r) =>
      typeof r["name"] === "string" &&
      r["name"].toLowerCase() === resolvedCol.toLowerCase(),
  );
  if (
    matchedRow === undefined &&
    /^(rowid|_rowid_|oid)$/i.test(resolvedCol)
  ) {
    return;
  }
  const declType =
    typeof matchedRow?.["type"] === "string"
      ? matchedRow["type"].trim().toLowerCase()
      : "";
  if (declType !== "" && declType !== "any") {
    return;
  }

  const isFtsTable = pragmaRows.some(
    (r) =>
      Number(r["hidden"] ?? 0) === 1 &&
      typeof r["name"] === "string" &&
      r["name"].toLowerCase() === tableCheck.table.toLowerCase(),
  );

  let isNonNumeric = nonnumCount > 0;
  if (!isNonNumeric && whereClauseSql !== "") {
    try {
      const unfilteredRes = await adapter.executeReadQuery(
        `SELECT COUNT(CASE WHEN typeof(${quotedCol}) IN ('integer', 'real') AND ${quotedCol} > -9e999 AND ${quotedCol} < 9e999 THEN 1 END) as ucnt, COUNT(CASE WHEN typeof(${quotedCol}) IN ('text', 'blob') THEN 1 END) as unonnum FROM ${safeTable}`,
      );
      const uRow = unfilteredRes.rows?.[0];
      const uCnt = Number(uRow?.["ucnt"] ?? 0);
      const uNonnum = Number(uRow?.["unonnum"] ?? 0);
      if (uCnt === 0 && (uNonnum > 0 || (isFtsTable && declType === ""))) {
        isNonNumeric = true;
      }
    } catch {
      if (isFtsTable && declType === "") {
        isNonNumeric = true;
      }
    }
  } else if (!isNonNumeric && isFtsTable && declType === "") {
    isNonNumeric = true;
  }

  if (isNonNumeric) {
    throw new ValidationError(
      `Column '${requestedColumn}' in table '${effectiveTable}' is not numeric (type: text). This operation requires a numeric column.`,
      "VALIDATION_ERROR",
      {
        suggestion:
          "Use numeric columns (INTEGER, REAL, FLOAT, etc.) for statistical analysis.",
        details: {
          resourceType: "column",
          resourceName: requestedColumn,
          tableName: effectiveTable,
        },
      },
    );
  }
}

/**
 * Schema-aware dotted `table.column` resolver when `table` or `column` is omitted.
 */
export async function resolveDottedWithOptionalSchema(
  adapter: SqliteAdapter,
  dottedInput: string,
  schemaHint: unknown,
  allowSwappedSchema = true,
): Promise<{ table: string; column: string } | null> {
  if (typeof schemaHint === "string") {
    const cleanSchema = unquoteIdentifier(schemaHint.trim()).trim();
    if (cleanSchema !== "" && !cleanSchema.includes(".")) {
      const withSchema = await resolveDottedTableAndColumn(
        adapter,
        `${cleanSchema}.${unquoteIdentifier(dottedInput)}`,
        allowSwappedSchema,
      );
      if (withSchema !== null) {
        const rawTbl = withSchema.table;
        const lowerTbl = rawTbl.toLowerCase();
        const barePrefix = `${cleanSchema.toLowerCase()}.`;
        const quotedPrefix = `${quoteSingleIdentifier(cleanSchema).toLowerCase()}.`;
        const tbl = lowerTbl.startsWith(barePrefix)
          ? rawTbl.slice(barePrefix.length)
          : lowerTbl.startsWith(quotedPrefix)
            ? rawTbl.slice(quotedPrefix.length)
            : rawTbl;
        return { table: tbl, column: withSchema.column };
      }
    }
  }
  return resolveDottedTableAndColumn(adapter, dottedInput, allowSwappedSchema);
}

/**
 * Normalize Direct MCP stats parameters and resolve omitted-`table` dotted
 * `column` references (`[schema.]table.column`, including tables/columns with
 * literal dots) against the live database without Code Mode swapped-schema
 * heuristics.
 */
export async function resolveDirectStatsCandidate(
  adapter: SqliteAdapter,
  params: unknown,
  allowDistinct = false,
): Promise<unknown> {
  const directPre = preprocessStatsDirectBase(params, allowDistinct);
  if (
    isRecord(directPre) &&
    directPre["table"] === undefined &&
    typeof directPre["column"] === "string" &&
    directPre["column"].includes(".")
  ) {
    const split = await resolveDottedWithOptionalSchema(
      adapter,
      directPre["column"],
      directPre["schema"],
      false,
    );
    if (split !== null) {
      return {
        ...directPre,
        table: split.table,
        column: split.column,
      };
    }
  }
  return params;
}

/**
 * Dynamic numeric check for `sqlite_stats_group_by` when `stat !== "count"` and
 * every returned group's `_mcp_stat_value` is `null` (or 0 groups matched).
 * Skips scanning data when `pragma_table_xinfo` reports an explicit numeric type.
 */
export async function assertGroupByDynamicNumericColumn(
  adapter: SqliteAdapter,
  effectiveTable: string,
  tableCheck: { schema: string; table: string },
  resolvedCol: string,
  requestedColumn: string,
  safeTable: string,
  quotedCol: string,
  whereClauseSql: string,
  whereParams: unknown[],
): Promise<void> {
  const pragmaQuery = tableCheck.schema
    ? "SELECT name, type FROM pragma_table_xinfo(?, ?)"
    : "SELECT name, type FROM pragma_table_xinfo(?)";
  const pragmaParams: unknown[] = tableCheck.schema
    ? [tableCheck.table, tableCheck.schema]
    : [tableCheck.table];

  let pragmaRows: Record<string, unknown>[];
  try {
    const pragmaRes = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
    pragmaRows = pragmaRes.rows ?? [];
  } catch {
    return;
  }

  const matchedRow = pragmaRows.find(
    (r) =>
      typeof r["name"] === "string" &&
      r["name"].toLowerCase() === resolvedCol.toLowerCase(),
  );
  if (
    matchedRow === undefined &&
    /^(rowid|_rowid_|oid)$/i.test(resolvedCol)
  ) {
    return;
  }
  const declType =
    typeof matchedRow?.["type"] === "string"
      ? matchedRow["type"].trim().toLowerCase()
      : "";
  if (declType !== "" && declType !== "any") {
    return;
  }

  let countSql = `SELECT COUNT(CASE WHEN typeof(${quotedCol}) IN ('integer', 'real') AND ${quotedCol} > -9e999 AND ${quotedCol} < 9e999 THEN 1 END) as cnt, COUNT(CASE WHEN typeof(${quotedCol}) IN ('text', 'blob') THEN 1 END) as nonnum_count FROM ${safeTable}`;
  if (whereClauseSql !== "") {
    countSql += ` WHERE ${whereClauseSql}`;
  }
  const countRes = await adapter.executeReadQuery(countSql, whereParams);
  const cnt = Number(countRes.rows?.[0]?.["cnt"] ?? 0);
  if (cnt > 0) {
    return;
  }
  const nonnumCount = Number(countRes.rows?.[0]?.["nonnum_count"] ?? 0);
  await assertDynamicNumericColumn(
    adapter,
    effectiveTable,
    tableCheck,
    resolvedCol,
    requestedColumn,
    safeTable,
    quotedCol,
    whereClauseSql,
    nonnumCount,
  );
}

/**
 * Dynamic numeric check for window aggregate tools (`running_total`, `moving_avg`)
 * when every returned row's window output is `null` (or 0 rows matched).
 * Zero overhead when at least one returned row has a non-null numeric output or
 * when `pragma_table_xinfo` reports an explicit numeric column type.
 */
export async function assertWindowDynamicNumericColumn(
  adapter: SqliteAdapter,
  effectiveTable: string,
  tableCheck: { schema?: string | undefined; table: string },
  resolvedCol: string,
  requestedColumn: string,
  safeTable: string,
  safeCol: string,
  finiteExpr: string,
  whereClauseSql: string,
  whereParams: unknown[],
  rows: Record<string, unknown>[] | undefined,
  outputKey: "running_total" | "moving_avg",
): Promise<void> {
  if (
    rows?.some((r) => r[outputKey] !== null && r[outputKey] !== undefined) ===
    true
  ) {
    return;
  }

  const schemaName = tableCheck.schema ?? "";
  const pragmaQuery =
    schemaName !== ""
      ? "SELECT name, type, hidden FROM pragma_table_xinfo(?, ?)"
      : "SELECT name, type, hidden FROM pragma_table_xinfo(?)";
  const pragmaParams: unknown[] =
    schemaName !== "" ? [tableCheck.table, schemaName] : [tableCheck.table];

  let pragmaRows: Record<string, unknown>[];
  try {
    const pragmaRes = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
    pragmaRows = pragmaRes.rows ?? [];
  } catch {
    return;
  }

  const matchedRow = pragmaRows.find(
    (r) =>
      typeof r["name"] === "string" &&
      r["name"].toLowerCase() === resolvedCol.toLowerCase(),
  );
  if (matchedRow === undefined && /^(rowid|_rowid_|oid)$/i.test(resolvedCol)) {
    return;
  }

  const declType =
    typeof matchedRow?.["type"] === "string"
      ? matchedRow["type"].trim().toLowerCase()
      : "";
  if (declType !== "" && declType !== "any") {
    return;
  }

  let countSql = `SELECT COUNT(${finiteExpr}) as cnt, COUNT(CASE WHEN ${safeCol} IS NOT NULL AND (${finiteExpr}) IS NULL THEN 1 END) as nonnum_count FROM ${safeTable}`;
  if (whereClauseSql !== "") {
    countSql += ` WHERE ${whereClauseSql}`;
  }
  const countRes = await adapter.executeReadQuery(countSql, whereParams);
  const cnt = Number(countRes.rows?.[0]?.["cnt"] ?? 0);
  if (cnt > 0) {
    return;
  }
  const nonnumCount = Number(countRes.rows?.[0]?.["nonnum_count"] ?? 0);

  const isFtsTable = pragmaRows.some(
    (r) =>
      Number(r["hidden"] ?? 0) === 1 &&
      typeof r["name"] === "string" &&
      r["name"].toLowerCase() === tableCheck.table.toLowerCase(),
  );

  let isNonNumeric = nonnumCount > 0;
  if (!isNonNumeric && whereClauseSql !== "") {
    try {
      const unfilteredRes = await adapter.executeReadQuery(
        `SELECT COUNT(${finiteExpr}) as ucnt, COUNT(CASE WHEN ${safeCol} IS NOT NULL AND (${finiteExpr}) IS NULL THEN 1 END) as unonnum FROM ${safeTable}`,
      );
      const uRow = unfilteredRes.rows?.[0];
      const uCnt = Number(uRow?.["ucnt"] ?? 0);
      const uNonnum = Number(uRow?.["unonnum"] ?? 0);
      if (uCnt === 0 && (uNonnum > 0 || (isFtsTable && declType === ""))) {
        isNonNumeric = true;
      }
    } catch {
      if (isFtsTable && declType === "") {
        isNonNumeric = true;
      }
    }
  } else if (!isNonNumeric && isFtsTable && declType === "") {
    isNonNumeric = true;
  }

  if (isNonNumeric) {
    throw new ValidationError(
      `Column '${requestedColumn}' in table '${effectiveTable}' is not numeric (type: text). This operation requires a numeric column.`,
      "VALIDATION_ERROR",
      {
        suggestion:
          "Use numeric columns (INTEGER, REAL, FLOAT, etc.) for statistical analysis.",
        details: {
          resourceType: "column",
          resourceName: requestedColumn,
          tableName: effectiveTable,
        },
      },
    );
  }
}
