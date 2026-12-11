/**
 * Fuzzy & Phonetic Search Helpers
 *
 * Cell normalization, token-level Levenshtein scoring, phonetic row
 * sanitization, and empty-match WHERE validation for `search.ts`.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { setSafeOwnProp } from "../../../sqlite-helpers.js";
import { stringifyWithBigInt } from "../../../../utils/json-stringify.js";
import { levenshtein } from "./formatting.js";
import {
  buildRegexSelectSql,
  extractRowId,
  sanitizeCleanRow,
  truncateSurrogateSafe,
} from "./helpers.js";

export interface FuzzyMatchEntry {
  rowid?: number | string;
  value: string;
  matchedToken?: string;
  tokenDistance?: number;
  distance: number;
}

export interface PhoneticMatchEntry {
  rowid?: number | string;
  value: string;
  phoneticCode: string;
  row?: Record<string, unknown>;
}

export const UTF8_DECODER = new TextDecoder();

function normalizeSearchCellValue(rawValue: unknown): string {
  let value = "";
  if (typeof rawValue === "string") {
    value = rawValue;
  } else if (
    typeof rawValue === "number" ||
    typeof rawValue === "boolean" ||
    typeof rawValue === "bigint"
  ) {
    value = String(rawValue);
  } else if (rawValue !== null && rawValue !== undefined) {
    if (
      (typeof Buffer !== "undefined" && Buffer.isBuffer(rawValue)) ||
      rawValue instanceof Uint8Array
    ) {
      try {
        const slice =
          rawValue.length > 300000 ? rawValue.subarray(0, 300000) : rawValue;
        value = UTF8_DECODER.decode(slice);
      } catch {
        value = "";
      }
    } else if (typeof rawValue === "object") {
      try {
        value = stringifyWithBigInt(rawValue, 2);
      } catch {
        value = "";
      }
    }
  }
  return value.length > 32768 ? truncateSurrogateSafe(value, 32768) : value;
}

export async function validateZeroMatchWhereClause(
  adapter: SqliteAdapter,
  table: string,
  tableCheck: { schema: string; table: string },
  extraWhereSql: string,
  whereParams: unknown[],
): Promise<void> {
  if (extraWhereSql === "") return;
  const validateWhereSelect = await buildRegexSelectSql(
    adapter,
    table,
    tableCheck,
    "1 AS __ok__",
  );
  await adapter.executeReadQuery(
    `${validateWhereSelect} WHERE ${extraWhereSql} LIMIT 1`,
    whereParams,
  );
}

function scoreTokenizedFuzzyRow(
  rowid: number | string,
  value: string,
  searchQuery: string,
  searchTokens: string[],
  maxDistance: number,
): FuzzyMatchEntry | undefined {
  const valueTokens = value
    .split(/[\s\p{P}]+/u)
    .filter((t) => t.length > 0)
    .slice(0, 200);
  if (valueTokens.length === 0) return undefined;

  let bestDistance =
    searchTokens.length > 1
      ? levenshtein(searchQuery, value, maxDistance)
      : maxDistance + 1;
  let bestToken = "";

  for (const sToken of searchTokens) {
    for (const vToken of valueTokens) {
      const dist = levenshtein(sToken, vToken, maxDistance);
      if (dist < bestDistance || (dist === bestDistance && bestToken === "")) {
        bestDistance = dist;
        bestToken = vToken;
      }
      if (bestDistance === 0 && bestToken !== "") break;
    }
    if (bestDistance === 0 && bestToken !== "") break;
  }

  if (bestDistance > maxDistance) return undefined;

  const displayValue =
    value.length > 255 ? truncateSurrogateSafe(value, 252, "...") : value;
  const entry: FuzzyMatchEntry = {
    rowid,
    value: displayValue,
    tokenDistance: bestDistance,
    distance: bestDistance,
  };
  if (bestToken) {
    entry.matchedToken =
      bestToken.length > 255
        ? truncateSurrogateSafe(bestToken, 252, "...")
        : bestToken;
  }
  return entry;
}

export function collectFuzzyMatches(
  rows: Record<string, unknown>[],
  fuzzyValAlias: string,
  colName: string,
  searchQuery: string,
  searchTokens: string[],
  tokenize: boolean,
  maxDistance: number,
): FuzzyMatchEntry[] {
  const matches: FuzzyMatchEntry[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const rawValue = row[fuzzyValAlias] ?? row[colName];
    const rowid = extractRowId(row, i + 1);
    const value = normalizeSearchCellValue(rawValue);

    if (tokenize) {
      const matchObj = scoreTokenizedFuzzyRow(
        rowid,
        value,
        searchQuery,
        searchTokens,
        maxDistance,
      );
      if (matchObj !== undefined) matches.push(matchObj);
      continue;
    }

    const distance = levenshtein(searchQuery, value, maxDistance);
    if (distance <= maxDistance) {
      matches.push({
        rowid,
        value:
          value.length > 255 ? truncateSurrogateSafe(value, 252, "...") : value,
        distance,
      });
    }
  }
  return matches;
}

function sanitizePhoneticMatchRow(
  row: Record<string, unknown>,
  existingColumns: ReadonlySet<string>,
  phoneticValAlias: string,
): Record<string, unknown> {
  const cleanRow: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (
      (k === "__mcp_rowid__" && !existingColumns.has("__mcp_rowid__")) ||
      k === "__mcp_internal_rowid_99__" ||
      k === phoneticValAlias
    ) {
      continue;
    }
    setSafeOwnProp(cleanRow, k, typeof v === "bigint" ? v.toString() : v);
  }
  sanitizeCleanRow(cleanRow);
  return cleanRow;
}

export function collectPhoneticMatches(
  rows: Record<string, unknown>[],
  phoneticValAlias: string,
  colName: string,
  searchCodes: string[],
  computeCode: (word: string) => string,
  includeRowData: boolean,
  existingColumns: ReadonlySet<string>,
): PhoneticMatchEntry[] {
  const matches: PhoneticMatchEntry[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row) continue;
    const rawValue = row[phoneticValAlias] ?? row[colName];
    const rowid = extractRowId(row, i + 1);
    const value = normalizeSearchCellValue(rawValue);
    const words = value
      .split(/[\s\p{P}]+/u)
      .filter((w) => w.length > 0)
      .slice(0, 500);

    for (const word of words) {
      const code = computeCode(word);
      if (!searchCodes.includes(code)) continue;
      const match: PhoneticMatchEntry = {
        rowid,
        value:
          value.length > 255 ? truncateSurrogateSafe(value, 252, "...") : value,
        phoneticCode: code,
      };
      if (includeRowData) {
        match.row = sanitizePhoneticMatchRow(
          row,
          existingColumns,
          phoneticValAlias,
        );
      }
      matches.push(match);
      break;
    }
  }
  return matches;
}
