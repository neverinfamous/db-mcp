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
import { isRecord } from "../../../../utils/type-guards.js";
import type { WhereCondition } from "../../schemas/where.js";
import {
  extractBareColumnName,
  splitDottedTableColumn,
  validateColumnExists,
  isNumericType,
  validateNumericColumn,
} from "../stats/helpers.js";
import {
  quoteTableColumn,
  normalizeConvenienceConditions,
} from "../core/convenience.js";

import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { getAttachedDatabaseNames } from "../admin/helpers.js";
import {
  checkTableExistsInSchema,
  resolveValidatedSchemaAndTable,
} from "./indexes.js";
import type { ErrorResponse } from "../../../../utils/errors/index.js";

export const round4 = (n: number): number => {
  if (!Number.isFinite(n)) return 0;
  const abs = Math.abs(n);
  if (abs === 0) return 0;
  if (abs >= 1e12) return n;
  if (abs < 1e-4) return Number(n.toPrecision(4));
  return Math.round(n * 10000) / 10000;
};

/**
 * Compute an exact power-of-2 scale factor for extreme IEEE-754 floats
 * (either > 1e100 or < 1e-100) so variance calculations neither overflow nor underflow.
 */
export function computePowerOf2Scale(maxAbs: number): number {
  if (!Number.isFinite(maxAbs) || maxAbs <= 0) return 1;
  if (maxAbs < 1e-100 || maxAbs > 1e100) {
    const exp = Math.max(-1022, Math.min(1023, Math.floor(Math.log2(maxAbs))));
    const scale = Math.pow(2, exp);
    return Number.isFinite(scale) && scale > 0 ? scale : 1;
  }
  return 1;
}

/**
 * Validate and resolve the target table for detectQueryAnomalies, including
 * attached-DB (schema, table) positional fallback.
 */
export async function resolveAnomalyTargetInput(
  adapter: SqliteAdapter,
  tableInput: string,
  columnInput: string | undefined,
  schemaInput?: string,
): Promise<{
  error?: ErrorResponse;
  effectiveTable: string;
  effectiveColumn: string | undefined;
  resolvedTarget?: { safeTable: string; schema: string; table: string };
}> {
  let effectiveTable = tableInput;
  let effectiveColumn = columnInput;
  if (schemaInput !== undefined) {
    let validatedSchema: string;
    let matchedTable: string | undefined;
    try {
      const res = await resolveValidatedSchemaAndTable(
        adapter,
        schemaInput,
        effectiveTable,
      );
      validatedSchema = res.validatedSchema;
      matchedTable = res.matchedTable;
    } catch (err: unknown) {
      if (effectiveColumn === undefined) {
        const rawUnq = unquoteIdentifier(effectiveTable);
        const split =
          splitDottedTableColumn(effectiveTable) ??
          (rawUnq !== effectiveTable.trim()
            ? splitDottedTableColumn(rawUnq)
            : null);
        if (split !== null) {
          try {
            const splitRes = await resolveValidatedSchemaAndTable(
              adapter,
              schemaInput,
              split.table,
            );
            validatedSchema = splitRes.validatedSchema;
            matchedTable = splitRes.matchedTable;
            effectiveTable = split.table;
            effectiveColumn = split.column;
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
    const safeTable = `${quoteSingleIdentifier(validatedSchema)}.${quoteSingleIdentifier(resolvedTable)}`;
    return {
      effectiveTable: safeTable,
      effectiveColumn,
      resolvedTarget: {
        safeTable,
        schema: validatedSchema,
        table: resolvedTable,
      },
    };
  }
  const rawTableUnquoted = unquoteIdentifier(effectiveTable);
  if (rawTableUnquoted.trim() === "") {
    quoteSingleIdentifier("");
  }
  let tableValidationErr = await validateConvenienceTableExists(
    adapter,
    effectiveTable,
  );
  if (tableValidationErr !== null && effectiveColumn !== undefined) {
    const dbNames = await getAttachedDatabaseNames(adapter);
    const matchedDb = !effectiveTable.trim().includes(".")
      ? dbNames.find(
          (name) => name.toLowerCase() === rawTableUnquoted.trim().toLowerCase(),
        )
      : undefined;
    if (matchedDb !== undefined) {
      const candidateTable = `${quoteSingleIdentifier(matchedDb)}.${quoteSingleIdentifier(unquoteIdentifier(effectiveColumn))}`;
      const candErr = await validateConvenienceTableExists(
        adapter,
        candidateTable,
      );
      if (candErr === null) {
        effectiveTable = candidateTable;
        effectiveColumn = undefined;
        tableValidationErr = null;
      } else {
        const rawColUnq = unquoteIdentifier(effectiveColumn);
        const splitCol =
          splitDottedTableColumn(effectiveColumn) ??
          (rawColUnq !== effectiveColumn.trim()
            ? splitDottedTableColumn(rawColUnq)
            : null);
        if (splitCol !== null) {
          const candTbl2 = `${quoteSingleIdentifier(matchedDb)}.${quoteSingleIdentifier(unquoteIdentifier(splitCol.table))}`;
          if ((await validateConvenienceTableExists(adapter, candTbl2)) === null) {
            effectiveTable = candTbl2;
            effectiveColumn = splitCol.column;
            tableValidationErr = null;
          }
        }
      }
    } else if (!effectiveColumn.includes(".") && !effectiveColumn.includes(",")) {
      const rawColUnquoted = unquoteIdentifier(effectiveColumn).trim();
      const swappedDb = dbNames.find(
        (name) => name.toLowerCase() === rawColUnquoted.toLowerCase(),
      );
      if (swappedDb !== undefined) {
        const candidateTable = `${quoteSingleIdentifier(swappedDb)}.${quoteSingleIdentifier(rawTableUnquoted)}`;
        const candErr = await validateConvenienceTableExists(
          adapter,
          candidateTable,
        );
        if (candErr === null) {
          effectiveTable = candidateTable;
          effectiveColumn = undefined;
          tableValidationErr = null;
        } else {
          const splitTbl =
            splitDottedTableColumn(effectiveTable) ??
            (rawTableUnquoted !== effectiveTable.trim()
              ? splitDottedTableColumn(rawTableUnquoted)
              : null);
          if (splitTbl !== null) {
            const candTbl2 = `${quoteSingleIdentifier(swappedDb)}.${quoteSingleIdentifier(unquoteIdentifier(splitTbl.table))}`;
            if ((await validateConvenienceTableExists(adapter, candTbl2)) === null) {
              effectiveTable = candTbl2;
              effectiveColumn = splitTbl.column;
              tableValidationErr = null;
            }
          }
        }
      }
    }
  }
  if (
    tableValidationErr === null &&
    effectiveColumn !== undefined &&
    !effectiveColumn.includes(".") &&
    !effectiveColumn.includes(",") &&
    effectiveColumn.trim() !== "*"
  ) {
    const rawColUnquoted = unquoteIdentifier(effectiveColumn).trim();
    const dbNames = await getAttachedDatabaseNames(adapter);
    const swappedDb = dbNames.find(
      (name) => name.toLowerCase() === rawColUnquoted.toLowerCase(),
    );
    if (swappedDb !== undefined) {
      const matchedTbl = await checkTableExistsInSchema(
        adapter,
        swappedDb,
        rawTableUnquoted,
      );
      if (matchedTbl !== undefined) {
        const colCheck = await adapter.executeReadQuery(
          `SELECT 1 FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?) AND hidden != 1 LIMIT 1`,
          [matchedTbl, swappedDb, rawColUnquoted],
        );
        if ((colCheck.rows ?? []).length === 0) {
          const safeTable = `${quoteSingleIdentifier(swappedDb)}.${quoteSingleIdentifier(matchedTbl)}`;
          return {
            effectiveTable: safeTable,
            effectiveColumn: undefined,
            resolvedTarget: {
              safeTable,
              schema: swappedDb,
              table: matchedTbl,
            },
          };
        }
      }
    }
  }
  if (
    tableValidationErr !== null &&
    rawTableUnquoted !== effectiveTable.trim() &&
    rawTableUnquoted.includes(".") &&
    !rawTableUnquoted.startsWith(".")
  ) {
    const unquotedErr = await validateConvenienceTableExists(
      adapter,
      rawTableUnquoted,
    );
    if (unquotedErr === null) {
      effectiveTable = rawTableUnquoted;
      tableValidationErr = null;
    }
  }
  if (tableValidationErr !== null && effectiveColumn === undefined) {
    const split =
      splitDottedTableColumn(effectiveTable) ??
      (rawTableUnquoted !== effectiveTable.trim()
        ? splitDottedTableColumn(rawTableUnquoted)
        : null);
    if (split !== null) {
      const splitErr = await validateConvenienceTableExists(
        adapter,
        split.table,
      );
      if (splitErr === null) {
        effectiveTable = split.table;
        effectiveColumn = split.column;
        tableValidationErr = null;
      }
    }
  }
  if (tableValidationErr !== null) {
    return {
      error: tableValidationErr,
      effectiveTable,
      effectiveColumn,
    };
  }
  const resolvedTarget = await resolveConvenienceTableTarget(
    adapter,
    effectiveTable,
  );
  return { effectiveTable, effectiveColumn, resolvedTarget };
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
): Promise<TableInfo> {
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
        (typeof listRow?.["type"] === "string"
          ? listRow["type"].toLowerCase()
          : "") === "view";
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
      return {
        name: resolvedTarget.table,
        type: "table",
        withoutRowid,
        columns,
      };
    }
  } catch {
    // Fallback to adapter.describeTable below
  }
  return adapter.describeTable(rawTableInput);
}

function splitTopLevelCsv(input: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? "";
    if (quote !== null) {
      cur += ch;
      if (ch === quote) {
        if (quote !== "]" && input[i + 1] === quote) cur += input[++i] ?? "";
        else quote = null;
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quote = ch === "[" ? "]" : ch;
      cur += ch;
    } else if (ch === ",") {
      if (cur.trim() !== "") parts.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim() !== "") parts.push(cur.trim());
  return parts;
}

/**
 * Normalize parameter aliases and polymorphism for detectQueryAnomalies before Zod parsing.
 */
export function preprocessDetectAnomaliesInput(params: unknown): unknown {
  if (!isRecord(params)) return params;
  const normalized: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(params)) {
    if (val === null && key !== "table") continue;
    normalized[key] = val;
  }
  const pickAlias = (primaryKey: string, aliasKeys: string[]): void => {
    const cur = normalized[primaryKey];
    const isEmptyStr =
      typeof cur === "string" && unquoteIdentifier(cur).trim() === "";
    if (cur === undefined || cur === null || isEmptyStr) {
      const nonEmpty = aliasKeys
        .map((k) => normalized[k])
        .find(
          (v) =>
            v !== undefined &&
            v !== null &&
            !(typeof v === "string" && unquoteIdentifier(v).trim() === ""),
        );
      if (nonEmpty !== undefined) {
        normalized[primaryKey] = nonEmpty;
        return;
      }
      if (cur === undefined || cur === null) {
        const anyDefined = aliasKeys
          .map((k) => normalized[k])
          .find((v) => v !== undefined);
        if (anyDefined !== undefined) normalized[primaryKey] = anyDefined;
      }
    }
  };
  pickAlias("table", ["tableName", "table_name", "tbl", "name"]);
  pickAlias("schema", ["database", "db", "alias"]);
  pickAlias("column", ["columnName", "column_name", "col", "field"]);
  pickAlias("columns", [
    "cols",
    "columnNames",
    "column_names",
    "fields",
    "selectColumns",
    "select_columns",
  ]);
  normalized["threshold"] ??=
    normalized["zScore"] ??
    normalized["zscore"] ??
    normalized["z_score"] ??
    normalized["minZScore"] ??
    normalized["min_z_score"];
  normalized["limit"] ??=
    normalized["maxResults"] ??
    normalized["max_results"] ??
    normalized["max"] ??
    normalized["topK"] ??
    normalized["top_k"] ??
    normalized["maxAnomalies"] ??
    normalized["max_anomalies"];
  if (
    normalized["column"] instanceof Set ||
    Object.prototype.toString.call(normalized["column"]) === "[object Set]"
  ) {
    normalized["column"] = Array.from(
      normalized["column"] as Iterable<unknown>,
    );
  }
  if (
    normalized["columns"] instanceof Set ||
    Object.prototype.toString.call(normalized["columns"]) === "[object Set]"
  ) {
    normalized["columns"] = Array.from(
      normalized["columns"] as Iterable<unknown>,
    );
  }
  if (
    Array.isArray(normalized["column"]) &&
    normalized["columns"] === undefined
  ) {
    normalized["columns"] = normalized["column"];
    delete normalized["column"];
  } else if (typeof normalized["columns"] === "string") {
    const trimmedCols = normalized["columns"].trim();
    if (trimmedCols.startsWith("[") && trimmedCols.endsWith("]")) {
      try {
        const parsedCols = JSON.parse(trimmedCols) as unknown;
        if (Array.isArray(parsedCols)) normalized["columns"] = parsedCols;
      } catch {
        // Leave as string to fall through below
      }
    }
    if (typeof normalized["columns"] === "string") {
      normalized["column"] ??= normalized["columns"];
      delete normalized["columns"];
    }
  }
  if (
    typeof normalized["column"] === "string" &&
    normalized["columns"] === undefined
  ) {
    const trimmedCol = normalized["column"].trim();
    if (trimmedCol.startsWith("[") && trimmedCol.endsWith("]")) {
      try {
        const parsedCols = JSON.parse(trimmedCol) as unknown;
        if (Array.isArray(parsedCols)) {
          normalized["columns"] = parsedCols;
          delete normalized["column"];
        }
      } catch {
        // Keep as literal string column
      }
    }
  }
  const hasExplicitTable =
    typeof normalized["table"] === "string" &&
    unquoteIdentifier(normalized["table"]).trim() !== "";
  if (!hasExplicitTable && normalized["table"] === undefined) {
    if (typeof normalized["column"] === "string") {
      const rawCol = normalized["column"].trim();
      const unqCol = unquoteIdentifier(rawCol);
      const split =
        splitDottedTableColumn(rawCol) ??
        (unqCol !== rawCol ? splitDottedTableColumn(unqCol) : null);
      if (split !== null) {
        normalized["table"] = split.table;
        normalized["column"] = split.column;
      }
    } else if (
      Array.isArray(normalized["columns"]) &&
      normalized["columns"].length > 0 &&
      typeof normalized["columns"][0] === "string"
    ) {
      const firstCol = normalized["columns"][0].trim();
      const unqFirst = unquoteIdentifier(firstCol);
      const split =
        splitDottedTableColumn(firstCol) ??
        (unqFirst !== firstCol ? splitDottedTableColumn(unqFirst) : null);
      if (split !== null) {
        normalized["table"] = split.table;
      }
    }
  }
  normalized["conditions"] ??= normalized["condition"] ?? normalized["filter"];
  normalized["whereClause"] ??=
    normalized["where"] ?? normalized["where_clause"];
  if (typeof normalized["conditions"] === "string") {
    try {
      const parsed = JSON.parse(normalized["conditions"]) as unknown;
      if (!Array.isArray(parsed) && !isRecord(parsed)) {
        normalized["whereClause"] ??= normalized["conditions"];
        delete normalized["conditions"];
      }
    } catch {
      normalized["whereClause"] ??= normalized["conditions"];
      delete normalized["conditions"];
    }
  } else if (normalized["whereClause"] !== undefined) {
    if (
      Array.isArray(normalized["whereClause"]) ||
      isRecord(normalized["whereClause"])
    ) {
      normalized["conditions"] ??= normalized["whereClause"];
      delete normalized["whereClause"];
    } else if (
      typeof normalized["whereClause"] === "string" &&
      normalized["conditions"] === undefined
    ) {
      const trimmedWhere = normalized["whereClause"].trim();
      if (
        (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
        (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))
      ) {
        try {
          const parsed = JSON.parse(trimmedWhere) as unknown;
          if (Array.isArray(parsed) || isRecord(parsed)) {
            normalized["conditions"] = parsed;
            delete normalized["whereClause"];
          }
        } catch {
          // Leave as SQL whereClause
        }
      }
    }
  }
  return normalized;
}

/**
 * Validate and resolve target columns and WHERE conditions for anomaly detection.
 */
export async function resolveAnomalyTargets(
  adapter: SqliteAdapter,
  rawTableInput: string,
  resolvedTableName: string,
  tableInfo: TableInfo,
  columnInput: string | undefined,
  columnsInput: string[] | undefined,
  conditionsInput: WhereCondition[] | undefined,
  resolvedSchema?: string | null,
): Promise<{
  columnsToAnalyze: string[];
  normalizedConditions: WhereCondition[] | undefined;
}> {
  const hasLiteralStarCol = (tableInfo.columns ?? []).some(
    (c) => c.name === "*",
  );
  const isWildcardCol = (colRef: string): boolean => {
    if (hasLiteralStarCol) return false;
    const trimmed = colRef.trim();
    if (trimmed === "*") return true;
    if (/["'`\]]\s*$/.test(trimmed)) return false;
    return (
      extractBareColumnName(
        trimmed,
        resolvedTableName,
        resolvedSchema ?? undefined,
      ) === "*"
    );
  };
  const appendTargetColumn = async (
    colRef: string,
    targetList: string[],
    seenLower: Set<string>,
  ): Promise<void> => {
    quoteTableColumn(colRef, resolvedTableName, resolvedSchema);
    if (isWildcardCol(colRef)) {
      for (const c of tableInfo.columns ?? []) {
        if (isNumericType((c.type ?? "").toLowerCase())) {
          const lower = c.name.toLowerCase();
          if (!seenLower.has(lower)) {
            seenLower.add(lower);
            targetList.push(c.name);
          }
        }
      }
      return;
    }
    const resolvedCol = await validateColumnExists(
      adapter,
      rawTableInput,
      colRef,
    );
    await validateNumericColumn(adapter, rawTableInput, colRef);
    const matched = (tableInfo.columns ?? []).find(
      (c) => c.name.toLowerCase() === resolvedCol.toLowerCase(),
    );
    const canonical = matched ? matched.name : resolvedCol;
    const lower = canonical.toLowerCase();
    if (!seenLower.has(lower)) {
      seenLower.add(lower);
      targetList.push(canonical);
    }
  };

  let columnsToAnalyze: string[];
  if (columnInput !== undefined) {
    const rawUnquotedCol = unquoteIdentifier(columnInput);
    const exactMatch = (tableInfo.columns ?? []).some(
      (c) =>
        c.name.toLowerCase() === rawUnquotedCol.toLowerCase() ||
        c.name.toLowerCase() === columnInput.trim().toLowerCase(),
    );
    const seenLower = new Set<string>();
    columnsToAnalyze = [];
    if (!exactMatch && columnInput.includes(",")) {
      const parts = splitTopLevelCsv(columnInput);
      if (parts.length > 1) {
        for (const col of parts) {
          await appendTargetColumn(col, columnsToAnalyze, seenLower);
        }
      } else {
        await appendTargetColumn(columnInput, columnsToAnalyze, seenLower);
      }
    } else {
      await appendTargetColumn(columnInput, columnsToAnalyze, seenLower);
    }
  } else if (columnsInput !== undefined) {
    if (columnsInput.length === 0) {
      throw new ValidationError(
        "columns: Array must contain at least 1 element(s)",
        "VALIDATION_ERROR",
      );
    }
    const seenLower = new Set<string>();
    columnsToAnalyze = [];
    for (const col of columnsInput) {
      await appendTargetColumn(col, columnsToAnalyze, seenLower);
    }
  } else {
    columnsToAnalyze = [];
    for (const c of tableInfo.columns ?? []) {
      if (isNumericType((c.type ?? "").toLowerCase())) {
        columnsToAnalyze.push(c.name);
      }
    }
  }

  let normalizedConditions = conditionsInput;
  if (conditionsInput && conditionsInput.length > 0) {
    const resolvedCondMap = new Map<string, string>();
    for (const cond of conditionsInput) {
      if (!cond.isExpression) {
        quoteTableColumn(cond.column, resolvedTableName, resolvedSchema);
        const resolvedCondCol = await validateColumnExists(
          adapter,
          rawTableInput,
          cond.column,
        );
        resolvedCondMap.set(cond.column, resolvedCondCol);
      }
    }
    normalizedConditions = normalizeConvenienceConditions(
      conditionsInput,
      resolvedTableName,
      resolvedCondMap,
      resolvedSchema,
    );
  }

  return { columnsToAnalyze, normalizedConditions };
}

/**
 * Determine the SQLite row identifier expression, avoiding shadowed rowid columns
 * and falling back to primary key columns on WITHOUT ROWID tables.
 */
export async function resolveRowidExpr(
  adapter: SqliteAdapter,
  qt: string,
  tableInfo: TableInfo,
): Promise<string> {
  const tCols = tableInfo.columns ?? [];
  const pkCols = tCols
    .filter((c) => c.primaryKey)
    .sort((a, b) => (a.pkIndex ?? 0) - (b.pkIndex ?? 0))
    .map((c) => c.name);
  const buildPkExpr = (): string => {
    if (pkCols.length === 1 && pkCols[0] !== undefined) {
      return quoteSingleIdentifier(pkCols[0]);
    }
    if (pkCols.length > 1) {
      return pkCols
        .map((c) => (c ? `CAST(${quoteSingleIdentifier(c)} AS TEXT)` : "NULL"))
        .join(" || '-' || ");
    }
    return "NULL";
  };

  const shadowedNames = new Set(
    tCols.filter((c) => !c.primaryKey).map((c) => c.name.toLowerCase()),
  );
  const rowidCandidate = ["rowid", "_rowid_", "oid"].find(
    (alias) => !shadowedNames.has(alias),
  );

  if (tableInfo.withoutRowid || !rowidCandidate) {
    return buildPkExpr();
  }
  try {
    await adapter.executeReadQuery(`SELECT ${rowidCandidate} FROM ${qt} LIMIT 0`);
    return rowidCandidate;
  } catch {
    return buildPkExpr();
  }
}
