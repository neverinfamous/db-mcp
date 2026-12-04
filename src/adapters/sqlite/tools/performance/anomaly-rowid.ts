/**
 * SQLite Anomaly Detection Numeric Scaling & Rowid Resolution
 *
 * Numeric scaling, CSV splitting, and rowid expression resolution
 * helpers for sqlite_detect_query_anomalies.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { TableInfo } from "../../../../types/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";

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
