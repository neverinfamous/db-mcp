/**
 * SQLite Anomaly Detection Helper Utilities
 *
 * Shared input normalization, column/condition validation, and rowid resolution
 * helpers for sqlite_detect_query_anomalies.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { TableInfo } from "../../../../types/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import type { WhereCondition } from "../../schemas/where.js";
import {
  extractBareColumnName,
  validateColumnExists,
  isNumericType,
  validateNumericColumn,
} from "../stats/helpers.js";
import {
  quoteTableColumn,
  normalizeConvenienceConditions,
} from "../core/convenience.js";
import { splitTopLevelCsv } from "./anomaly-rowid.js";

export { preprocessDetectAnomaliesInput } from "./anomaly-preprocess.js";
export {
  round4,
  computePowerOf2Scale,
  splitTopLevelCsv,
  resolveRowidExpr,
} from "./anomaly-rowid.js";
export { resolveAnomalyTargetInput } from "./anomaly-target-helpers.js";

export interface AnomalyTableInfo extends TableInfo {
  isFtsTable?: boolean;
}

/**
 * Resolve schema-accurate TableInfo using pragma_table_xinfo(table, schema),
 * excluding FTS5 hidden virtual columns (hidden === 1) while keeping generated columns (hidden === 2, 3),
 * and accurately handling temp tables shadowing main tables.
 */
export async function resolveAnomalyTableInfo(
  adapter: SqliteAdapter,
  rawTableInput: string,
  resolvedTarget: { schema: string; table: string },
): Promise<AnomalyTableInfo> {
  try {
    const xinfoRes = await adapter.executeReadQuery(
      `SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?, ?)`,
      [resolvedTarget.table, resolvedTarget.schema],
    );
    const xinfoRows = xinfoRes.rows ?? [];
    if (xinfoRows.length > 0) {
      const listRes = await adapter.executeReadQuery(
        `SELECT type, wr FROM pragma_table_list WHERE LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?) LIMIT 1`,
        [resolvedTarget.schema, resolvedTarget.table],
      );
      const listRow = listRes.rows?.[0];
      const withoutRowid =
        Number(listRow?.["wr"] ?? 0) !== 0 ||
        (typeof listRow?.["type"] === "string" ? listRow["type"].toLowerCase() : "") === "view";
      const isFtsTable = xinfoRows.some(
        (r) =>
          Number(r["hidden"] ?? 0) === 1 &&
          typeof r["name"] === "string" &&
          r["name"].toLowerCase() === resolvedTarget.table.toLowerCase(),
      );
      const columns = xinfoRows
        .filter((r) => Number(r["hidden"] ?? 0) !== 1)
        .map((r) => ({
          name: typeof r["name"] === "string" ? r["name"] : "",
          type: typeof r["type"] === "string" ? r["type"] : "",
          nullable: Number(r["notnull"] ?? 0) === 0,
          primaryKey: Number(r["pk"] ?? 0) > 0,
          pkIndex: Number(r["pk"] ?? 0),
          defaultValue: r["dflt_value"],
        }));
      return { name: resolvedTarget.table, type: "table", withoutRowid, columns, isFtsTable };
    }
  } catch {
    // Fallback to adapter.describeTable below
  }
  return adapter.describeTable(rawTableInput);
}

async function filterAutoNumericCols(
  adapter: SqliteAdapter,
  safeTargetTable: string,
  tableInfo: AnomalyTableInfo,
): Promise<string[]> {
  const candidates = (tableInfo.columns ?? []).filter((c) =>
    isNumericType((c.type ?? "").toLowerCase()),
  );
  const dynCols = candidates.filter((c) =>
    ["", "any"].includes((c.type ?? "").trim().toLowerCase()),
  );
  if (dynCols.length === 0) return candidates.map((c) => c.name);

  const excludedLower = new Set<string>();
  try {
    const exprs = dynCols
      .map((c, i) => {
        const qc = quoteSingleIdentifier(c.name);
        return `SUM(CASE WHEN typeof(${qc}) IN ('integer', 'real') THEN 1 ELSE 0 END) as n_${String(i)}, SUM(CASE WHEN ${qc} IS NOT NULL AND typeof(${qc}) NOT IN ('integer', 'real') THEN 1 ELSE 0 END) as t_${String(i)}`;
      })
      .join(", ");
    const row =
      (await adapter.executeReadQuery(`SELECT ${exprs} FROM ${safeTargetTable}`))
        .rows?.[0] ?? {};
    for (const [i, c] of dynCols.entries()) {
      const numCnt = Number(row[`n_${String(i)}`] ?? 0);
      const txtCnt = Number(row[`t_${String(i)}`] ?? 0);
      if (
        numCnt === 0 &&
        (txtCnt > 0 || Boolean(tableInfo.isFtsTable && (c.type ?? "").trim() === ""))
      ) {
        excludedLower.add(c.name.toLowerCase());
      }
    }
  } catch {
    if (tableInfo.isFtsTable) {
      dynCols.forEach((c) => excludedLower.add(c.name.toLowerCase()));
    }
  }
  return candidates
    .filter((c) => !excludedLower.has(c.name.toLowerCase()))
    .map((c) => c.name);
}

function isWildcardColRef(
  colRef: string,
  hasLiteralStarCol: boolean,
  resolvedTableName: string,
  resolvedSchema: string | null | undefined,
): boolean {
  if (hasLiteralStarCol) return false;
  const trimmed = colRef.trim();
  if (trimmed === "*") return true;
  if (/["'`\]]\s*$/.test(trimmed)) return false;
  return (
    extractBareColumnName(trimmed, resolvedTableName, resolvedSchema ?? undefined) ===
    "*"
  );
}

async function resolveAnomalyColumnName(
  adapter: SqliteAdapter,
  rawTableInput: string,
  resolvedTableName: string,
  resolvedSchema: string | null | undefined,
  safeTargetTable: string,
  colByLower: ReadonlyMap<string, NonNullable<AnomalyTableInfo["columns"]>[number]>,
  colRef: string,
  isCodeMode: boolean,
): Promise<{
  canonical: string;
  preloaded: NonNullable<AnomalyTableInfo["columns"]>[number] | undefined;
}> {
  const bareName = extractBareColumnName(
    colRef,
    resolvedTableName,
    resolvedSchema ?? undefined,
  );
  const preloaded =
    colByLower.size > 0
      ? (colByLower.get(bareName.toLowerCase()) ??
        colByLower.get(unquoteIdentifier(colRef).toLowerCase()))
      : undefined;

  if (preloaded !== undefined) {
    const colType = (preloaded.type ?? "").toLowerCase();
    if (!isNumericType(colType)) {
      throw new ValidationError(
        `Column '${colRef}' in table '${rawTableInput}' is not numeric (type: ${preloaded.type || "unknown"}). This operation requires a numeric column.`,
        "VALIDATION_ERROR",
        {
          suggestion:
            "Use numeric columns (INTEGER, REAL, FLOAT, etc.) for statistical analysis.",
          details: {
            resourceType: "column",
            resourceName: colRef,
            tableName: rawTableInput,
            columnType: preloaded.type,
          },
        },
      );
    }
    return { canonical: preloaded.name, preloaded };
  }

  const columnTarget = isCodeMode ? safeTargetTable : rawTableInput;
  const resolvedCol = await validateColumnExists(
    adapter,
    columnTarget,
    colRef,
    isCodeMode,
  );
  await validateNumericColumn(adapter, columnTarget, colRef, isCodeMode);
  const matched = colByLower.get(resolvedCol.toLowerCase());
  return { canonical: matched ? matched.name : resolvedCol, preloaded: matched };
}

async function appendTargetAnomalyColumn(
  adapter: SqliteAdapter,
  rawTableInput: string,
  resolvedTableName: string,
  resolvedSchema: string | null | undefined,
  safeTargetTable: string,
  tableInfo: AnomalyTableInfo,
  colByLower: ReadonlyMap<string, NonNullable<AnomalyTableInfo["columns"]>[number]>,
  colRef: string,
  targetList: string[],
  seenLower: Set<string>,
  hasLiteralStarCol: boolean,
  isCodeMode = false,
): Promise<void> {
  quoteTableColumn(colRef, resolvedTableName, resolvedSchema);
  if (isWildcardColRef(colRef, hasLiteralStarCol, resolvedTableName, resolvedSchema)) {
    for (const name of await filterAutoNumericCols(adapter, safeTargetTable, tableInfo)) {
      const lower = name.toLowerCase();
      if (!seenLower.has(lower)) {
        seenLower.add(lower);
        targetList.push(name);
      }
    }
    return;
  }

  const { canonical, preloaded: matched } = await resolveAnomalyColumnName(
    adapter,
    rawTableInput,
    resolvedTableName,
    resolvedSchema,
    safeTargetTable,
    colByLower,
    colRef,
    isCodeMode,
  );
  if (tableInfo.isFtsTable && (matched?.type ?? "").trim() === "") {
    const ftsNum = await adapter.executeReadQuery(
      `SELECT 1 FROM ${safeTargetTable} WHERE typeof(${quoteSingleIdentifier(canonical)}) IN ('integer', 'real') LIMIT 1`,
    );
    if ((ftsNum.rows ?? []).length === 0) {
      throw new ValidationError(
        `Column '${colRef}' in table '${rawTableInput}' is not numeric (type: text). This operation requires a numeric column.`,
        "VALIDATION_ERROR",
        {
          suggestion:
            "Use numeric columns (INTEGER, REAL, FLOAT, etc.) for statistical analysis.",
          details: {
            resourceType: "column",
            resourceName: colRef,
            tableName: rawTableInput,
          },
        },
      );
    }
  }
  const lower = canonical.toLowerCase();
  if (!seenLower.has(lower)) {
    seenLower.add(lower);
    targetList.push(canonical);
  }
}

async function resolveExplicitAnomalyColumns(
  adapter: SqliteAdapter,
  rawTableInput: string,
  resolvedTableName: string,
  resolvedSchema: string | null | undefined,
  safeTargetTable: string,
  tableInfo: AnomalyTableInfo,
  columnInput: string | undefined,
  columnsInput: string[] | undefined,
  isCodeMode: boolean,
): Promise<string[]> {
  if (columnsInput?.length === 0 && columnInput === undefined) {
    throw new ValidationError(
      "columns: Array must contain at least 1 element(s)",
      "VALIDATION_ERROR",
    );
  }
  const hasLiteralStarCol = (tableInfo.columns ?? []).some((c) => c.name === "*");
  const colRefs: string[] = [];

  if (columnInput !== undefined) {
    const rawUnquotedCol = unquoteIdentifier(columnInput);
    const exactMatch = (tableInfo.columns ?? []).some(
      (c) =>
        c.name.toLowerCase() === rawUnquotedCol.toLowerCase() ||
        c.name.toLowerCase() === columnInput.trim().toLowerCase(),
    );
    if (!exactMatch && isCodeMode && columnInput.includes(",")) {
      const parts = splitTopLevelCsv(columnInput);
      colRefs.push(...(parts.length > 1 ? parts : [columnInput]));
    } else {
      colRefs.push(columnInput);
    }
  }
  if (columnsInput !== undefined) {
    colRefs.push(...columnsInput);
  }

  const seenLower = new Set<string>();
  const colByLower = new Map<
    string,
    NonNullable<AnomalyTableInfo["columns"]>[number]
  >();
  for (const c of tableInfo.columns ?? []) {
    colByLower.set(c.name.toLowerCase(), c);
  }
  const columnsToAnalyze: string[] = [];
  await colRefs.reduce<Promise<void>>(
    (chain, col) =>
      chain.then(() =>
        appendTargetAnomalyColumn(
          adapter,
          rawTableInput,
          resolvedTableName,
          resolvedSchema,
          safeTargetTable,
          tableInfo,
          colByLower,
          col,
          columnsToAnalyze,
          seenLower,
          hasLiteralStarCol,
          isCodeMode,
        ),
      ),
    Promise.resolve(),
  );
  return columnsToAnalyze;
}

async function resolveAnomalyConditionColumns(
  adapter: SqliteAdapter,
  rawTableInput: string,
  resolvedTableName: string,
  resolvedSchema: string | null | undefined,
  safeTargetTable: string,
  conditionsInput: WhereCondition[] | undefined,
  isCodeMode = false,
): Promise<WhereCondition[] | undefined> {
  if (!conditionsInput || conditionsInput.length === 0) {
    return conditionsInput;
  }
  const resolvedCondMap = new Map<string, string>();
  const nonExprConds = conditionsInput.filter((c) => !c.isExpression);
  await nonExprConds.reduce<Promise<void>>(async (prev, cond) => {
    await prev;
    quoteTableColumn(cond.column, resolvedTableName, resolvedSchema);
    const resolvedCondCol = await validateColumnExists(
      adapter,
      isCodeMode ? safeTargetTable : rawTableInput,
      cond.column,
      isCodeMode,
    );
    resolvedCondMap.set(cond.column, resolvedCondCol);
  }, Promise.resolve());

  return normalizeConvenienceConditions(
    conditionsInput,
    resolvedTableName,
    resolvedCondMap,
    resolvedSchema,
  );
}

/** Validate and resolve target columns and WHERE conditions for anomaly detection. */
export async function resolveAnomalyTargets(
  adapter: SqliteAdapter,
  rawTableInput: string,
  resolvedTableName: string,
  tableInfo: AnomalyTableInfo,
  columnInput: string | undefined,
  columnsInput: string[] | undefined,
  conditionsInput: WhereCondition[] | undefined,
  resolvedSchema?: string | null,
  isCodeMode = false,
): Promise<{
  columnsToAnalyze: string[];
  normalizedConditions: WhereCondition[] | undefined;
}> {
  const safeTargetTable =
    resolvedSchema !== undefined && resolvedSchema !== null && resolvedSchema !== ""
      ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(resolvedTableName)}`
      : quoteSingleIdentifier(resolvedTableName);

  const columnsToAnalyze =
    columnInput !== undefined || columnsInput !== undefined
      ? await resolveExplicitAnomalyColumns(
          adapter,
          rawTableInput,
          resolvedTableName,
          resolvedSchema,
          safeTargetTable,
          tableInfo,
          columnInput,
          columnsInput,
          isCodeMode,
        )
      : await filterAutoNumericCols(adapter, safeTargetTable, tableInfo);

  const normalizedConditions = await resolveAnomalyConditionColumns(
    adapter,
    rawTableInput,
    resolvedTableName,
    resolvedSchema,
    safeTargetTable,
    conditionsInput,
    isCodeMode,
  );

  return { columnsToAnalyze, normalizedConditions };
}
