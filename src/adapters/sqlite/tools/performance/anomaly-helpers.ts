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
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import type { WhereCondition } from "../../schemas/where.js";
import {
  validateColumnExists,
  isNumericType,
  validateNumericColumn,
} from "../stats/helpers.js";
import {
  quoteTableColumn,
  normalizeConvenienceConditions,
} from "../core/convenience.js";

export const round4 = (n: number): number => {
  if (!Number.isFinite(n)) return 0;
  if (Math.abs(n) >= 1e12) return n;
  return Math.round(n * 10000) / 10000;
};

/**
 * Normalize parameter aliases and polymorphism for detectQueryAnomalies before Zod parsing.
 */
export function preprocessDetectAnomaliesInput(params: unknown): unknown {
  if (!isRecord(params)) return params;
  const normalized: Record<string, unknown> = { ...params };
  if (normalized["table"] === undefined) {
    if (normalized["tableName"] !== undefined) {
      normalized["table"] = normalized["tableName"];
    } else if (normalized["name"] !== undefined) {
      normalized["table"] = normalized["name"];
    }
  }
  if (normalized["column"] === undefined) {
    if (normalized["columnName"] !== undefined) {
      normalized["column"] = normalized["columnName"];
    } else if (normalized["col"] !== undefined) {
      normalized["column"] = normalized["col"];
    }
  }
  if (Array.isArray(normalized["column"]) && normalized["columns"] === undefined) {
    normalized["columns"] = normalized["column"];
    delete normalized["column"];
  } else if (typeof normalized["columns"] === "string") {
    if (normalized["column"] === undefined) {
      normalized["column"] = normalized["columns"];
    }
    delete normalized["columns"];
  }
  if (normalized["conditions"] === undefined) {
    if (normalized["condition"] !== undefined) {
      normalized["conditions"] = normalized["condition"];
    } else if (normalized["filter"] !== undefined) {
      normalized["conditions"] = normalized["filter"];
    }
  }
  if (normalized["whereClause"] === undefined && normalized["where"] !== undefined) {
    normalized["whereClause"] = normalized["where"];
  }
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
  } else if (
    normalized["whereClause"] !== undefined &&
    (Array.isArray(normalized["whereClause"]) || isRecord(normalized["whereClause"]))
  ) {
    normalized["conditions"] ??= normalized["whereClause"];
    delete normalized["whereClause"];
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
): Promise<{
  columnsToAnalyze: string[];
  normalizedConditions: WhereCondition[] | undefined;
}> {
  const resolveCanonicalColumn = async (colRef: string): Promise<string> => {
    quoteTableColumn(colRef, resolvedTableName);
    await validateColumnExists(adapter, rawTableInput, colRef);
    await validateNumericColumn(adapter, rawTableInput, colRef);
    const unquotedCol = unquoteIdentifier(colRef);
    const colParsed = parseTableReference(colRef);
    const candidateName =
      colParsed.schema !== undefined &&
      colParsed.schema !== "" &&
      colParsed.schema.toLowerCase() === resolvedTableName.toLowerCase()
        ? colParsed.table
        : unquotedCol;
    const matched = (tableInfo.columns ?? []).find(
      (c) =>
        c.name.toLowerCase() === candidateName.toLowerCase() ||
        c.name.toLowerCase() === unquotedCol.toLowerCase() ||
        c.name.toLowerCase() === colRef.toLowerCase(),
    );
    return matched ? matched.name : candidateName;
  };

  let columnsToAnalyze: string[];
  if (columnInput !== undefined) {
    columnsToAnalyze = [await resolveCanonicalColumn(columnInput)];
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
      const canonical = await resolveCanonicalColumn(col);
      const lower = canonical.toLowerCase();
      if (!seenLower.has(lower)) {
        seenLower.add(lower);
        columnsToAnalyze.push(canonical);
      }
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
    for (const cond of conditionsInput) {
      if (!cond.isExpression) {
        quoteTableColumn(cond.column, resolvedTableName);
        const unquotedCondCol = unquoteIdentifier(cond.column).toLowerCase();
        if (!["rowid", "_rowid_", "oid"].includes(unquotedCondCol)) {
          await validateColumnExists(adapter, rawTableInput, cond.column);
        }
      }
    }
    normalizedConditions = normalizeConvenienceConditions(
      conditionsInput,
      resolvedTableName,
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
