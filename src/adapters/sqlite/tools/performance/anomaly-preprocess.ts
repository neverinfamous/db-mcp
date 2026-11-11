/**
 * SQLite Anomaly Detection Input Preprocessing & Rowid Resolution
 *
 * Numeric scaling, input alias normalization, and rowid expression resolution
 * for sqlite_detect_query_anomalies.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { TableInfo } from "../../../../types/index.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { splitDottedTableColumn } from "../stats/helpers.js";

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

export function splitTopLevelCsv(input: string): string[] {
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
  if (
    params !== null &&
    (params instanceof Map ||
      Object.prototype.toString.call(params) === "[object Map]")
  ) {
    params = Object.fromEntries(params as Iterable<[unknown, unknown]>);
  }
  if (
    params !== null &&
    (params instanceof Set ||
      Object.prototype.toString.call(params) === "[object Set]")
  ) {
    params = Array.from(params as Iterable<unknown>);
  }
  if (Array.isArray(params)) {
    const arr = params as unknown[];
    if (arr.length === 1) {
      const first = arr[0];
      if (
        isRecord(first) ||
        (first !== null &&
          (first instanceof Map ||
            Object.prototype.toString.call(first) === "[object Map]"))
      ) {
        return preprocessDetectAnomaliesInput(first);
      }
      if (typeof first === "string") {
        return preprocessDetectAnomaliesInput({ table: first });
      }
    } else if (
      arr.length >= 2 &&
      arr.every((item) => typeof item === "string")
    ) {
      return preprocessDetectAnomaliesInput({ columns: arr });
    }
  }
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
  if (
    normalized["schema"] instanceof Set ||
    Object.prototype.toString.call(normalized["schema"]) === "[object Set]"
  ) {
    normalized["schema"] = Array.from(
      normalized["schema"] as Iterable<unknown>,
    );
  }
  if (
    Array.isArray(normalized["schema"]) &&
    normalized["schema"].length === 1
  ) {
    normalized["schema"] = normalized["schema"][0];
  }
  if (
    normalized["table"] instanceof Set ||
    Object.prototype.toString.call(normalized["table"]) === "[object Set]"
  ) {
    normalized["table"] = Array.from(normalized["table"] as Iterable<unknown>);
  }
  if (Array.isArray(normalized["table"])) {
    const tblArr = normalized["table"] as unknown[];
    if (tblArr.length === 1) {
      normalized["table"] = tblArr[0];
    } else if (
      tblArr.length >= 2 &&
      tblArr.every((item): item is string => typeof item === "string")
    ) {
      const firstStr = tblArr[0] ?? "";
      const cleanFirst = unquoteIdentifier(firstStr).trim().toLowerCase();
      if (
        tblArr.length === 2 &&
        ["main", "temp"].includes(cleanFirst) &&
        normalized["schema"] === undefined
      ) {
        normalized["schema"] = firstStr;
        normalized["table"] = tblArr[1];
      } else if (
        normalized["column"] === undefined &&
        normalized["columns"] === undefined
      ) {
        const unqFirst = unquoteIdentifier(firstStr.trim());
        const splitFirst =
          splitDottedTableColumn(firstStr.trim()) ??
          (unqFirst !== firstStr.trim()
            ? splitDottedTableColumn(unqFirst)
            : null);
        if (splitFirst !== null) {
          normalized["columns"] = tblArr;
          Reflect.deleteProperty(normalized, "table");
        } else if (tblArr.length === 2) {
          normalized["table"] = firstStr;
          normalized["column"] = tblArr[1];
        } else {
          normalized["table"] = firstStr;
          normalized["columns"] = tblArr.slice(1);
        }
      }
    }
  }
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
    typeof normalized["columns"] === "string" &&
    unquoteIdentifier(normalized["columns"]).trim() === "" &&
    normalized["column"] !== undefined
  ) {
    Reflect.deleteProperty(normalized, "columns");
  }
  if (
    typeof normalized["column"] === "string" &&
    unquoteIdentifier(normalized["column"]).trim() === "" &&
    normalized["columns"] !== undefined
  ) {
    Reflect.deleteProperty(normalized, "column");
  }
  if (
    Array.isArray(normalized["column"]) &&
    normalized["columns"] === undefined
  ) {
    normalized["columns"] = normalized["column"];
    Reflect.deleteProperty(normalized, "column");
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
      Reflect.deleteProperty(normalized, "columns");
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
          Reflect.deleteProperty(normalized, "column");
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
      } else if (normalized["columns"].length === 1) {
        normalized["table"] = normalized["columns"][0];
        Reflect.deleteProperty(normalized, "columns");
      } else if (
        normalized["columns"].every((item) => typeof item === "string")
      ) {
        normalized["table"] = normalized["columns"][0];
        normalized["columns"] = normalized["columns"].slice(1);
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
        Reflect.deleteProperty(normalized, "conditions");
      }
    } catch {
      normalized["whereClause"] ??= normalized["conditions"];
      Reflect.deleteProperty(normalized, "conditions");
    }
  } else if (normalized["whereClause"] !== undefined) {
    if (
      Array.isArray(normalized["whereClause"]) ||
      isRecord(normalized["whereClause"])
    ) {
      normalized["conditions"] ??= normalized["whereClause"];
      Reflect.deleteProperty(normalized, "whereClause");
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
            Reflect.deleteProperty(normalized, "whereClause");
          }
        } catch {
          // Leave as SQL whereClause
        }
      }
    }
  }
  // [INVARIANT] Strip consumed internal/Code Mode alias keys after mapping so
  // DetectAnomaliesValidationSchema (.strict()) rejects genuinely unknown keys.
  for (const internalAlias of [
    "table_name",
    "column_name",
    "field",
    "cols",
    "columnNames",
    "column_names",
    "fields",
    "selectColumns",
    "select_columns",
    "zScore",
    "zscore",
    "z_score",
    "minZScore",
    "min_z_score",
    "maxResults",
    "max_results",
    "max",
    "topK",
    "top_k",
    "maxAnomalies",
    "max_anomalies",
    "where_clause",
  ]) {
    Reflect.deleteProperty(normalized, internalAlias);
  }
  return normalized;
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
    await adapter.executeReadQuery(
      `SELECT ${rowidCandidate} FROM ${qt} LIMIT 0`,
    );
    return rowidCandidate;
  } catch {
    return buildPkExpr();
  }
}
