/**
 * Pragma Validation Helpers
 *
 * Allowlists, value extraction, and write value validation for SQLite PRAGMAs.
 */

import { ValidationError } from "../../../../utils/errors/index.js";

export const ALLOWED_WRITE_PRAGMAS = new Set([
  "journal_mode",
  "synchronous",
  "temp_store",
  "mmap_size",
  "page_size",
  "busy_timeout",
  "cache_size",
  "wal_autocheckpoint",
  "foreign_keys",
]);

export const SENSITIVE_PRAGMAS = new Set([
  "key",
  "cipher_key",
  "hexkey",
  "rekey",
]);

export const ALLOWED_EMPTY_PRAGMAS = new Set([
  "foreign_key_check",
  "foreign_key_list",
  "index_list",
  "index_info",
  "index_xinfo",
  "table_info",
  "table_xinfo",
  "table_list",
  "incremental_vacuum",
]);

const VALID_JOURNAL_MODES = new Set([
  "delete",
  "truncate",
  "persist",
  "memory",
  "wal",
  "off",
]);

const VALID_SYNCHRONOUS_MODES = new Set([
  "0",
  "1",
  "2",
  "3",
  "off",
  "normal",
  "full",
  "extra",
]);

const VALID_TEMP_STORES = new Set([
  "0",
  "1",
  "2",
  "default",
  "file",
  "memory",
]);

const VALID_FOREIGN_KEYS = new Set([
  "0",
  "1",
  "true",
  "false",
  "on",
  "off",
  "yes",
  "no",
]);

const VALID_PAGE_SIZES = new Set([
  512, 1024, 2048, 4096, 8192, 16384, 32768, 65536,
]);

/**
 * Extract scalar, array, or rows from PRAGMA query result.
 */
export function getPragmaValue(
  rows: Record<string, unknown>[] | undefined,
  pragmaName: string,
): unknown {
  if (!rows || rows.length === 0 || !rows[0]) return undefined;

  const keys = Object.keys(rows[0]);
  const firstKey = keys[0];

  if (keys.length === 1 && firstKey !== undefined) {
    if (rows.length === 1) {
      return rows[0][firstKey];
    }
    return rows.map((r) => r[firstKey]);
  }

  const target = pragmaName.toLowerCase();

  let targetKey: string | undefined;
  for (const k of keys) {
    if (k.toLowerCase() === target) {
      targetKey = k;
      break;
    }
  }

  if (targetKey !== undefined) {
    const key = targetKey;
    if (rows.length === 1) {
      return rows[0][key];
    }
    return rows.map((r) => r[key]);
  }

  if (target === "function_list") {
    const hasBuiltinFlag = rows.some((r) => r["builtin"] === 1);
    const filtered = hasBuiltinFlag
      ? rows.filter((r) => r["builtin"] === 1)
      : rows;
    const seen = new Set<string>();
    const deduped: Record<string, unknown>[] = [];
    for (const r of filtered) {
      const fnName =
        typeof r["name"] === "string" ? r["name"].toLowerCase() : "";
      if (fnName === "" || !seen.has(fnName)) {
        if (fnName !== "") seen.add(fnName);
        deduped.push(r);
      }
    }
    return deduped;
  }

  return rows;
}

const MAX_INT32 = 2147483647;
const MIN_INT32 = -2147483648;

/**
 * Validate and format a PRAGMA write value for SQL execution.
 */
export function validateAndFormatPragmaValue(
  pragmaInput: string,
  basePragmaName: string,
  value: string | number | boolean,
): string | number {
  const rawTrimmed = typeof value === "string" ? value.trim() : "";
  const isBalancedQuoted =
    rawTrimmed.length >= 2 &&
    ((rawTrimmed.startsWith("'") &&
      rawTrimmed.endsWith("'") &&
      !rawTrimmed.slice(1, -1).includes("'")) ||
      (rawTrimmed.startsWith('"') &&
        rawTrimmed.endsWith('"') &&
        !rawTrimmed.slice(1, -1).includes('"')));
  const strTrimmed = isBalancedQuoted
    ? rawTrimmed.slice(1, -1).trim()
    : rawTrimmed;
  const strLower = strTrimmed.toLowerCase();

  switch (basePragmaName) {
    case "journal_mode": {
      if (typeof value !== "string" || !VALID_JOURNAL_MODES.has(strLower)) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be one of: DELETE, TRUNCATE, PERSIST, MEMORY, WAL, OFF`,
          "VALIDATION_ERROR",
          {
            suggestion:
              "Provide a valid journal_mode (e.g., 'WAL' or 'DELETE')",
          },
        );
      }
      return `'${strTrimmed}'`;
    }
    case "synchronous": {
      const isValidNum =
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 3;
      const isValidStr =
        typeof value === "string" && VALID_SYNCHRONOUS_MODES.has(strLower);
      if (!isValidNum && !isValidStr) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be 0-3 or one of: OFF, NORMAL, FULL, EXTRA`,
          "VALIDATION_ERROR",
          {
            suggestion:
              "Provide a valid synchronous mode (e.g., 'NORMAL', 'FULL', or 1)",
          },
        );
      }
      return typeof value === "number" ? value : `'${strTrimmed}'`;
    }
    case "temp_store": {
      const isValidNum =
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 2;
      const isValidStr =
        typeof value === "string" && VALID_TEMP_STORES.has(strLower);
      if (!isValidNum && !isValidStr) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be 0-2 or one of: DEFAULT, FILE, MEMORY`,
          "VALIDATION_ERROR",
          {
            suggestion:
              "Provide a valid temp_store mode (e.g., 'DEFAULT', 'FILE', or 'MEMORY')",
          },
        );
      }
      return typeof value === "number" ? value : `'${strTrimmed}'`;
    }
    case "foreign_keys": {
      if (typeof value === "boolean") {
        return value ? 1 : 0;
      }
      const isValidNum =
        typeof value === "number" && (value === 0 || value === 1);
      const isValidStr =
        typeof value === "string" && VALID_FOREIGN_KEYS.has(strLower);
      if (!isValidNum && !isValidStr) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be a boolean, 0, 1, 'ON', or 'OFF'`,
          "VALIDATION_ERROR",
          { suggestion: "Provide a boolean (true/false), 1/0, or 'ON'/'OFF'" },
        );
      }
      return typeof value === "number" ? value : `'${strTrimmed}'`;
    }
    case "page_size": {
      const numVal =
        typeof value === "number"
          ? value
          : typeof value === "string" && /^\d+$/.test(strTrimmed)
            ? Number(strTrimmed)
            : NaN;
      if (!Number.isSafeInteger(numVal) || !VALID_PAGE_SIZES.has(numVal)) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be a power of 2 between 512 and 65536`,
          "VALIDATION_ERROR",
          {
            suggestion:
              "Provide a valid page size (512, 1024, 2048, 4096, 8192, 16384, 32768, or 65536)",
          },
        );
      }
      return numVal;
    }
    case "mmap_size": {
      const numVal =
        typeof value === "number"
          ? value
          : typeof value === "string" && /^\d+$/.test(strTrimmed)
            ? Number(strTrimmed)
            : NaN;
      if (!Number.isSafeInteger(numVal) || numVal < 0) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be a non-negative integer`,
          "VALIDATION_ERROR",
          { suggestion: "Provide a non-negative integer value" },
        );
      }
      return numVal;
    }
    case "busy_timeout":
    case "wal_autocheckpoint": {
      const numVal =
        typeof value === "number"
          ? value
          : typeof value === "string" && /^\d+$/.test(strTrimmed)
            ? Number(strTrimmed)
            : NaN;
      if (!Number.isSafeInteger(numVal) || numVal < 0) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be a non-negative integer`,
          "VALIDATION_ERROR",
          { suggestion: "Provide a non-negative integer value" },
        );
      }
      if (numVal > MAX_INT32) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Exceeds maximum 32-bit signed integer (${MAX_INT32})`,
          "VALIDATION_ERROR",
          {
            suggestion: `Provide an integer between 0 and ${MAX_INT32}`,
          },
        );
      }
      return numVal;
    }
    case "cache_size":
    default: {
      const numVal =
        typeof value === "number"
          ? value
          : typeof value === "string" && /^-?\d+$/.test(strTrimmed)
            ? Number(strTrimmed)
            : NaN;
      if (!Number.isSafeInteger(numVal)) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be an integer`,
          "VALIDATION_ERROR",
          { suggestion: "Provide an integer value" },
        );
      }
      if (numVal < MIN_INT32 || numVal > MAX_INT32) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be a 32-bit signed integer (${MIN_INT32} to ${MAX_INT32})`,
          "VALIDATION_ERROR",
          {
            suggestion: `Provide an integer between ${MIN_INT32} and ${MAX_INT32}`,
          },
        );
      }
      return Object.is(numVal, -0) ? 0 : numVal;
    }
  }
}
