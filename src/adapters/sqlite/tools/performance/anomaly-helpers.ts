/**
 * SQLite Anomaly Detection Helper Utilities
 *
 * Shared input normalization, column/condition validation, and rowid resolution
 * helpers for sqlite_detect_query_anomalies.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { TableInfo } from "../../../../types/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import type { ErrorResponse } from "../../../../utils/errors/index.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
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
import { splitTopLevelCsv } from "./anomaly-rowid.js";

export { preprocessDetectAnomaliesInput } from "./anomaly-preprocess.js";
export {
  round4,
  computePowerOf2Scale,
  splitTopLevelCsv,
  resolveRowidExpr,
} from "./anomaly-rowid.js";

/**
 * Validate and resolve the target table for detectQueryAnomalies, including
 * attached-DB (schema, table) positional fallback.
 */
export async function resolveAnomalyTargetInput(
  adapter: SqliteAdapter,
  tableInput: string,
  columnInput: string | undefined,
  schemaInput?: string,
  isCodeMode = false,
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
        isCodeMode,
      );
      validatedSchema = res.validatedSchema;
      matchedTable = res.matchedTable;
    } catch (err: unknown) {
      if (!isCodeMode) {
        throw err;
      }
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
            isCodeMode,
          );
          validatedSchema = splitRes.validatedSchema;
          matchedTable = splitRes.matchedTable;
          effectiveTable = split.table;
          effectiveColumn =
            effectiveColumn !== undefined
              ? `${split.column},${effectiveColumn}`
              : split.column;
        } catch {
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
  if (rawTableUnquoted.trim() === "") quoteSingleIdentifier("");
  let tableValidationErr = await validateConvenienceTableExists(
    adapter,
    effectiveTable,
    isCodeMode,
  );
  if (isCodeMode && tableValidationErr !== null && effectiveColumn !== undefined) {
    const dbNames = await getAttachedDatabaseNames(adapter);
    const matchedDb = !effectiveTable.trim().includes(".")
      ? dbNames.find(
          (name) => name.toLowerCase() === rawTableUnquoted.trim().toLowerCase(),
        )
      : undefined;
    if (matchedDb !== undefined) {
      const candidateTable = `${quoteSingleIdentifier(matchedDb)}.${quoteSingleIdentifier(unquoteIdentifier(effectiveColumn))}`;
      if ((await validateConvenienceTableExists(adapter, candidateTable)) === null) {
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
        if ((await validateConvenienceTableExists(adapter, candidateTable)) === null) {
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
    isCodeMode &&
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
    if ((await validateConvenienceTableExists(adapter, rawTableUnquoted)) === null) {
      effectiveTable = rawTableUnquoted;
      tableValidationErr = null;
    }
  }
  if (isCodeMode && tableValidationErr !== null) {
    const split =
      splitDottedTableColumn(effectiveTable) ??
      (rawTableUnquoted !== effectiveTable.trim()
        ? splitDottedTableColumn(rawTableUnquoted)
        : null);
    if (
      split !== null &&
      (await validateConvenienceTableExists(adapter, split.table, true)) === null
    ) {
      effectiveTable = split.table;
      effectiveColumn =
        effectiveColumn !== undefined
          ? `${split.column},${effectiveColumn}`
          : split.column;
      tableValidationErr = null;
    } else if (
      effectiveColumn !== undefined &&
      !effectiveTable.trim().includes(".") &&
      rawTableUnquoted.trim() !== ""
    ) {
      const rawColUnq = unquoteIdentifier(effectiveColumn);
      const splitCol =
        splitDottedTableColumn(effectiveColumn) ??
        (rawColUnq !== effectiveColumn.trim()
          ? splitDottedTableColumn(rawColUnq)
          : null);
      const candTbl = splitCol !== null ? splitCol.table : effectiveColumn;
      if ((await validateConvenienceTableExists(adapter, candTbl, true)) === null) {
        await resolveValidatedSchemaAndTable(adapter, effectiveTable, candTbl, true);
      }
    }
  }
  if (tableValidationErr !== null) {
    return { error: tableValidationErr, effectiveTable, effectiveColumn };
  }
  const resolvedTarget = await resolveConvenienceTableTarget(
    adapter,
    effectiveTable,
    isCodeMode,
  );
  return { effectiveTable, effectiveColumn, resolvedTarget };
}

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
  const filterAutoNumericCols = async (): Promise<string[]> => {
    const candidates = (tableInfo.columns ?? []).filter((c) => isNumericType((c.type ?? "").toLowerCase()));
    const dynCols = candidates.filter((c) => ["", "any"].includes((c.type ?? "").trim().toLowerCase()));
    if (dynCols.length === 0) return candidates.map((c) => c.name);
    const excludedLower = new Set<string>();
    try {
      const exprs = dynCols
        .map((c, i) => {
          const qc = quoteSingleIdentifier(c.name);
          return `SUM(CASE WHEN typeof(${qc}) IN ('integer', 'real') THEN 1 ELSE 0 END) as n_${String(i)}, SUM(CASE WHEN ${qc} IS NOT NULL AND typeof(${qc}) NOT IN ('integer', 'real') THEN 1 ELSE 0 END) as t_${String(i)}`;
        })
        .join(", ");
      const row = (await adapter.executeReadQuery(`SELECT ${exprs} FROM ${safeTargetTable}`)).rows?.[0] ?? {};
      for (const [i, c] of dynCols.entries()) {
        const numCnt = Number(row[`n_${String(i)}`] ?? 0);
        const txtCnt = Number(row[`t_${String(i)}`] ?? 0);
        if (numCnt === 0 && (txtCnt > 0 || Boolean(tableInfo.isFtsTable && (c.type ?? "").trim() === ""))) {
          excludedLower.add(c.name.toLowerCase());
        }
      }
    } catch {
      if (tableInfo.isFtsTable) dynCols.forEach((c) => excludedLower.add(c.name.toLowerCase()));
    }
    return candidates.filter((c) => !excludedLower.has(c.name.toLowerCase())).map((c) => c.name);
  };
  const hasLiteralStarCol = (tableInfo.columns ?? []).some((c) => c.name === "*");
  const isWildcardCol = (colRef: string): boolean => {
    if (hasLiteralStarCol) return false;
    const trimmed = colRef.trim();
    if (trimmed === "*") return true;
    if (/["'`\]]\s*$/.test(trimmed)) return false;
    return extractBareColumnName(trimmed, resolvedTableName, resolvedSchema ?? undefined) === "*";
  };
  const appendTargetColumn = async (
    colRef: string,
    targetList: string[],
    seenLower: Set<string>,
  ): Promise<void> => {
    quoteTableColumn(colRef, resolvedTableName, resolvedSchema);
    if (isWildcardCol(colRef)) {
      for (const name of await filterAutoNumericCols()) {
        const lower = name.toLowerCase();
        if (!seenLower.has(lower)) {
          seenLower.add(lower);
          targetList.push(name);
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
    if (tableInfo.isFtsTable && (matched?.type ?? "").trim() === "") {
      const ftsNum = await adapter.executeReadQuery(
        `SELECT 1 FROM ${safeTargetTable} WHERE typeof(${quoteSingleIdentifier(canonical)}) IN ('integer', 'real') LIMIT 1`,
      );
      if ((ftsNum.rows ?? []).length === 0) {
        throw new ValidationError(
          `Column '${colRef}' in table '${rawTableInput}' is not numeric (type: text). This operation requires a numeric column.`,
          "VALIDATION_ERROR",
          {
            suggestion: "Use numeric columns (INTEGER, REAL, FLOAT, etc.) for statistical analysis.",
            details: { resourceType: "column", resourceName: colRef, tableName: rawTableInput },
          },
        );
      }
    }
    const lower = canonical.toLowerCase();
    if (!seenLower.has(lower)) {
      seenLower.add(lower);
      targetList.push(canonical);
    }
  };

  let columnsToAnalyze: string[];
  if (columnInput !== undefined || columnsInput !== undefined) {
    if (columnsInput?.length === 0 && columnInput === undefined) {
      throw new ValidationError(
        "columns: Array must contain at least 1 element(s)",
        "VALIDATION_ERROR",
      );
    }
    const seenLower = new Set<string>();
    columnsToAnalyze = [];
    if (columnInput !== undefined) {
      const rawUnquotedCol = unquoteIdentifier(columnInput);
      const exactMatch = (tableInfo.columns ?? []).some(
        (c) =>
          c.name.toLowerCase() === rawUnquotedCol.toLowerCase() ||
          c.name.toLowerCase() === columnInput.trim().toLowerCase(),
      );
      if (!exactMatch && isCodeMode && columnInput.includes(",")) {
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
    }
    if (columnsInput !== undefined) {
      for (const col of columnsInput) {
        await appendTargetColumn(col, columnsToAnalyze, seenLower);
      }
    }
  } else {
    columnsToAnalyze = await filterAutoNumericCols();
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
