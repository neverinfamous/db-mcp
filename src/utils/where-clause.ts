/**
 * db-mcp - WHERE Clause Validation
 *
 * Validates WHERE clause parameters to prevent SQL injection.
 * Uses a blocklist approach to reject dangerous patterns while
 * allowing legitimate complex conditions.
 *
 * Applies Unicode NFC normalization and full-width character
 * mapping before pattern matching to prevent homoglyph-based
 * blocklist bypasses (CWE-20).
 *
 * Adapted from postgres-mcp reference implementation for SQLite.
 */
import { ValidationError } from "./errors/classes.js";
import { quoteIdentifier } from "./identifiers.js";
import {
  UnsafeWhereClauseError,
  DANGEROUS_PATTERNS,
  normalizeForPatternMatching,
  hasBalancedParentheses,
} from "./where-clause-patterns.js";

export {
  UnsafeWhereClauseError,
  normalizeForPatternMatching,
} from "./where-clause-patterns.js";

export function sanitizeWhereClause(where: string): string {
  if (!where || typeof where !== "string") {
    throw new UnsafeWhereClauseError("WHERE clause must be a non-empty string");
  }

  if (where.includes("\x00")) {
    throw new UnsafeWhereClauseError("contains null byte");
  }

  const effectiveWhere = /^\s*where(?:\s+\S|\s*\()/i.test(where)
    ? where.replace(/^\s*where(?:\s+|(?=\())/i, "")
    : where;

  // Length guard: reject extreme-length strings to prevent regex evaluation
  // overhead from adversarial inputs (CWE-1333: ReDoS prevention)
  const MAX_WHERE_LENGTH = 10240; // 10KB
  if (effectiveWhere.length > MAX_WHERE_LENGTH) {
    throw new UnsafeWhereClauseError(
      `WHERE clause exceeds maximum length of ${String(MAX_WHERE_LENGTH)} characters`,
    );
  }

  // Unicode normalization: apply NFC + full-width→ASCII mapping to prevent
  // homoglyph-based blocklist bypasses (CWE-20). Example: "ＵＮＩＯＮ" → "UNION".
  // The original input is preserved (passed to SQLite unchanged); only the
  // normalized copy is used for pattern matching.
  const normalized = normalizeForPatternMatching(effectiveWhere);

  if (!hasBalancedParentheses(normalized)) {
    throw new UnsafeWhereClauseError("contains unbalanced parentheses");
  }

  for (const { pattern, reason } of DANGEROUS_PATTERNS) {
    if (pattern.test(normalized)) {
      throw new UnsafeWhereClauseError(reason);
    }
  }

  return effectiveWhere;
}

export interface WhereCondition {
  column: string;
  operator: string;
  value?: unknown;
  isExpression?: boolean | undefined;
}

/**
 * Extract an optional raw `whereClause` string from a parsed tool input.
 * Uses `in`-operator narrowing so tool schemas that omit the field are
 * handled without structural casts.
 */
export function getWhereClause(input: object): string | undefined {
  return "whereClause" in input && typeof input.whereClause === "string"
    ? input.whereClause
    : undefined;
}

export function buildWhereClause(
  conditions?: WhereCondition[],
  whereClause?: string,
): { sql: string; params: unknown[] } {
  let finalSql = "";
  const params: unknown[] = [];
  const clauses: string[] = [];

  if (
    conditions !== undefined &&
    conditions !== null &&
    conditions.length > 0
  ) {
    const allowedOperators = new Set([
      "=",
      "!=",
      ">",
      ">=",
      "<",
      "<=",
      "LIKE",
      "IN",
      "NOT IN",
      "IS",
      "IS NOT",
      "NOT LIKE",
    ]);

    const isDateInstance = (v: unknown): v is Date =>
      v instanceof Date || Object.prototype.toString.call(v) === "[object Date]";
    const isArrayBufferInstance = (v: unknown): v is ArrayBuffer =>
      v instanceof ArrayBuffer ||
      Object.prototype.toString.call(v) === "[object ArrayBuffer]";

    const serializeParam = (val: unknown): unknown => {
      if (val === null || val === undefined) return null;
      if (typeof val === "number" && !Number.isFinite(val)) {
        throw new ValidationError(
          `Invalid numeric value (${String(val)}): must be a finite number`,
        );
      }
      if (typeof val === "bigint") {
        if (val < -9223372036854775808n || val > 9223372036854775807n) {
          throw new ValidationError(
            `BigInt value (${val.toString()}) exceeds SQLite 64-bit signed integer range`,
          );
        }
        return val;
      }
      if (typeof val === "object") {
        if (isDateInstance(val)) {
          if (isNaN(val.getTime())) {
            throw new ValidationError(
              "Invalid Date object provided in conditions",
            );
          }
          return val.toISOString();
        }
        if (
          val instanceof Uint8Array ||
          (typeof Buffer !== "undefined" && Buffer.isBuffer(val))
        ) {
          return val;
        }
        if (ArrayBuffer.isView(val)) {
          return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
        }
        if ("buffer" in val && "byteLength" in val && "byteOffset" in val) {
          if (isArrayBufferInstance(val.buffer)) {
            return new Uint8Array(
              val.buffer,
              Number(val.byteOffset),
              Number(val.byteLength),
            );
          }
        }
        if (isArrayBufferInstance(val)) {
          return new Uint8Array(val);
        }
        // Handle JSON-serialized Buffers from MCP transport
        if ("type" in val && val.type === "Buffer" && "data" in val) {
          const data = val.data;
          if (Array.isArray(data)) {
            const isValid = data.every(
              (n) =>
                typeof n === "number" &&
                n >= 0 &&
                n <= 255 &&
                Number.isInteger(n),
            );
            if (!isValid)
              throw new ValidationError(
                "Malformed buffer object: 'data' array contains invalid integers (must be 0-255).",
              );
            try {
              return new Uint8Array(data);
            } catch {
              throw new ValidationError(
                "Malformed buffer data array provided.",
              );
            }
          } else {
            throw new ValidationError(
              "Malformed buffer object: 'data' must be an array of integers.",
            );
          }
        }
        try {
          return JSON.stringify(val);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new ValidationError(
            msg.toLowerCase().includes("circular")
              ? "Cannot stringify circular objects to JSON."
              : msg,
          );
        }
      }
      return val;
    };

    for (const cond of conditions) {
      if (!allowedOperators.has(cond.operator.toUpperCase())) {
        throw new ValidationError(`Invalid operator: ${cond.operator}`);
      }
      let col: string;
      if (cond.isExpression) {
        col = sanitizeWhereClause(cond.column);
      } else {
        col = quoteIdentifier(cond.column);
      }

      const op = cond.operator.toUpperCase();
      if (op === "IN" || op === "NOT IN") {
        const arrValue = Array.isArray(cond.value) ? cond.value : [cond.value];
        const placeholders = arrValue.map(() => "?").join(", ");
        clauses.push(`${col} ${op} (${placeholders})`);
        for (const v of arrValue) {
          params.push(serializeParam(v));
        }
      } else if (cond.value === null && (op === "=" || op === "!=")) {
        const nullOp = op === "=" ? "IS" : "IS NOT";
        clauses.push(`${col} ${nullOp} ?`);
        params.push(null);
      } else {
        clauses.push(`${col} ${cond.operator} ?`);
        params.push(serializeParam(cond.value));
      }
    }
    finalSql = clauses.join(" AND ");
  }

  if (whereClause && whereClause.trim() !== "") {
    const safeWhere = sanitizeWhereClause(whereClause);
    if (finalSql) {
      finalSql = `${finalSql} AND (${safeWhere})`;
    } else {
      finalSql = safeWhere;
    }
  }

  return { sql: finalSql, params };
}
