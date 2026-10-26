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
/**
 * Error thrown when an unsafe WHERE clause is detected
 */
export class UnsafeWhereClauseError extends ValidationError {
  constructor(reason: string) {
    super(`Unsafe WHERE clause: ${reason}`, "UNSAFE_WHERE_CLAUSE", { 
      suggestion: "Avoid statement terminators, subqueries, and conditional blind injection oracles." 
    });
    this.name = "UnsafeWhereClauseError";
  }
}

/**
 * Dangerous SQL patterns that should never appear in WHERE clauses.
 * These patterns indicate SQL injection attempts.
 */
const DANGEROUS_PATTERNS: { pattern: RegExp; reason: string }[] = [
  // Statement terminators and new statements
  // Comprehensive keyword list including statements missed in earlier versions:
  // REPLACE, VACUUM, ANALYZE, BEGIN, COMMIT, ROLLBACK, SAVEPOINT, RELEASE
  {
    pattern:
      /;\s*(DROP|DELETE|TRUNCATE|INSERT|UPDATE|CREATE|ALTER|ATTACH|DETACH|SELECT|REPLACE|VACUUM|ANALYZE|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|REINDEX|EXPLAIN)\b/i,
    reason: "contains statement terminator followed by SQL keyword",
  },
  // Trailing semicolons (potential statement injection)
  {
    pattern: /;\s*$/,
    reason: "contains trailing semicolon",
  },
  // SQL comments (can be used to comment out security checks)
  {
    pattern: /--/,
    reason: "contains SQL line comment",
  },
  {
    pattern: /\/\*/,
    reason: "contains SQL block comment",
  },
  // REGEXP and MATCH injection (blind extraction oracles)
  {
    pattern: /\bREGEXP\s+/i,
    reason: "contains REGEXP (potential blind extraction oracle)",
  },
  {
    pattern: /\bMATCH\s+/i,
    reason: "contains MATCH (potential blind extraction oracle)",
  },
  // UNION injection (data exfiltration)
  {
    pattern: /\bUNION\s+(ALL\s+)?SELECT\b/i,
    reason: "contains UNION SELECT",
  },
  // SQLite-specific: Extension loading (code execution)
  {
    pattern: /\bload_extension\s*\(/i,
    reason: "contains load_extension (code execution)",
  },
  // SQLite-specific: ATTACH database (file system access)
  {
    pattern: /\bATTACH\s+(DATABASE\s+)?['"`]/i,
    reason: "contains ATTACH DATABASE (file system access)",
  },
  // SQLite-specific: Pragma manipulation
  {
    pattern: /\bPRAGMA\s+/i,
    reason: "contains PRAGMA statement",
  },
  // SQLite-specific: writefile/readfile (if using fileio extension)
  {
    pattern: /\b(writefile|readfile)\s*\(/i,
    reason: "contains file I/O function",
  },
  // SQLite-specific: fts3_tokenizer (potential code execution)
  {
    pattern: /\bfts3_tokenizer\s*\(/i,
    reason: "contains FTS tokenizer function",
  },
  // Subquery injection (data exfiltration via boolean-based blind)
  {
    pattern: /\(\s*SELECT\b/i,
    reason: "contains subquery (potential data exfiltration)",
  },
  // Generic: Hexadecimal string injection
  {
    pattern: /\bX'[0-9A-Fa-f]+'/,
    reason: "contains hex string literal (potential binary injection)",
  },
  // CASE WHEN (potential blind injection without subqueries)
  {
    pattern: /\bCASE\s+WHEN\b/i,
    reason: "contains CASE WHEN (potential blind injection)",
  },
  // IIF() — conditional bypass alternative to CASE WHEN
  {
    pattern: /\bIIF\s*\(/i,
    reason: "contains IIF() (potential blind injection)",
  },
  // GROUP_CONCAT() — data aggregation for exfiltration
  {
    pattern: /\bGROUP_CONCAT\s*\(/i,
    reason: "contains GROUP_CONCAT() (potential data exfiltration)",
  },

  // GLOB — case-sensitive wildcard operator usable for character extraction oracles
  {
    pattern: /\bGLOB\b/i,
    reason: "contains GLOB (potential case-sensitive oracle)",
  },
  // Conditional functions — blind injection oracles (bypass for CASE WHEN / IIF)
  {
    pattern: /\bCOALESCE\s*\(/i,
    reason: "contains COALESCE() (potential blind injection oracle)",
  },
  {
    pattern: /\bNULLIF\s*\(/i,
    reason: "contains NULLIF() (potential blind injection oracle)",
  },
  {
    pattern: /\bTYPEOF\s*\(/i,
    reason: "contains TYPEOF() (potential blind injection oracle)",
  },
  {
    pattern: /\bIFNULL\s*\(/i,
    reason: "contains IFNULL() (potential blind injection oracle)",
  },
  // Memory allocation DoS — RANDOMBLOB(N) / ZEROBLOB(N) can allocate large blocks (CWE-400)
  {
    pattern: /\bRANDOMBLOB\s*\(/i,
    reason: "contains RANDOMBLOB() (potential memory allocation DoS)",
  },
  {
    pattern: /\bZEROBLOB\s*\(/i,
    reason: "contains ZEROBLOB() (potential memory allocation DoS)",
  },
  // Blind extraction oracle functions — can be composed for character-by-character
  // data extraction without subqueries or CASE WHEN (CWE-89, H-1 audit finding).
  // Example: INSTR('abc...', SUBSTR(sqlite_version(), 1, 1)) = N
  {
    pattern: /\bINSTR\s*\(/i,
    reason: "contains INSTR() (potential blind extraction oracle)",
  },
  {
    pattern: /\bSUBSTR\s*\(/i,
    reason: "contains SUBSTR() (potential blind extraction oracle)",
  },
  {
    pattern: /\bSUBSTRING\s*\(/i,
    reason: "contains SUBSTRING() (potential blind extraction oracle)",
  },
  {
    pattern: /\bLENGTH\s*\(/i,
    reason: "contains LENGTH() (potential blind extraction oracle)",
  },
  // TRIM functions — blind extraction oracle (bypass for LIKE / SUBSTR)
  {
    pattern: /\b(?:L|R)?TRIM\s*\(/i,
    reason: "contains TRIM() (potential blind extraction oracle)",
  },
  {
    pattern: /\bUNICODE\s*\(/i,
    reason: "contains UNICODE() (potential blind extraction oracle)",
  },
  {
    pattern: /\bCHAR\s*\(/i,
    reason: "contains CHAR() (potential blind extraction oracle)",
  },
  {
    pattern: /\bREPLACE\s*\(/i,
    reason: "contains REPLACE() (potential blind extraction oracle)",
  },
  // ABS() — can be combined with subtraction to create numeric oracles (CWE-89)
  {
    pattern: /\bABS\s*\(/i,
    reason: "contains ABS() (potential blind extraction oracle)",
  },
  // HEX() — encodes values for character-by-character extraction (CWE-89)
  {
    pattern: /\bHEX\s*\(/i,
    reason: "contains HEX() (potential blind extraction oracle)",
  },
  // QUOTE() — returns SQL-literal representation, can leak type/value info (CWE-89)
  {
    pattern: /\bQUOTE\s*\(/i,
    reason: "contains QUOTE() (potential blind extraction oracle)",
  },
  // PRINTF() — format-string based extraction of internal values (CWE-89)
  {
    pattern: /\bPRINTF\s*\(/i,
    reason: "contains PRINTF() (potential blind extraction oracle)",
  },
  // FORMAT() — SQLite 3.38.0+ alias for printf() (CWE-89)
  {
    pattern: /\bFORMAT\s*\(/i,
    reason: "contains FORMAT() (potential blind extraction oracle)",
  },
  // CAST() — can be used to convert text to numeric oracles (CWE-89)
  {
    pattern: /\bCAST\s*\(/i,
    reason: "contains CAST() (potential blind extraction oracle)",
  },
];

// =============================================================================
// Unicode Normalization
// =============================================================================

/**
 * Full-width Latin character range (U+FF01 – U+FF5E).
 * These are visually similar to ASCII but occupy different codepoints.
 * Example: Ｕ (U+FF35) looks like U, Ｎ (U+FF2E) looks like N.
 */
const FULLWIDTH_START = 0xff01;
const FULLWIDTH_END = 0xff5e;
const FULLWIDTH_ASCII_OFFSET = 0xfee0; // fullwidth - offset = ASCII equivalent

/**
 * Normalize a WHERE clause string for pattern matching.
 *
 * Applies two transformations:
 * 1. Unicode NFC normalization — collapses composed characters
 * 2. Full-width Latin → ASCII mapping — converts U+FF01..FF5E to U+0021..007E
 *
 * The original input is NOT modified; this returns a copy for blocklist matching.
 * This prevents attackers from using visually-similar Unicode characters
 * (e.g., "ＵＮＩＯＮ ＳＥＬＥＣＴ") to bypass ASCII-only regex patterns.
 */
export function normalizeForPatternMatching(input: string): string {
  // Step 1: NFC normalization (built-in, zero-dependency)
  let normalized = input.normalize("NFC");

  // Step 2: Map full-width Latin characters to ASCII equivalents
  // Only process if the string contains characters outside basic ASCII,
  // avoiding unnecessary work for the common case.
  let hasFullwidth = false;
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    if (code >= FULLWIDTH_START && code <= FULLWIDTH_END) {
      hasFullwidth = true;
      break;
    }
  }

  if (hasFullwidth) {
    const chars: string[] = [];
    for (let i = 0; i < normalized.length; i++) {
      const code = normalized.charCodeAt(i);
      if (code >= FULLWIDTH_START && code <= FULLWIDTH_END) {
        chars.push(String.fromCharCode(code - FULLWIDTH_ASCII_OFFSET));
      } else {
        chars.push(normalized.charAt(i));
      }
    }
    normalized = chars.join("");
  }

  return normalized;
}

function hasBalancedParentheses(input: string): boolean {
  let depth = 0;
  let inQuote: string | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuote !== null) {
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (i + 1 < input.length && input[i + 1] === inQuote) {
          i++;
        } else {
          inQuote = null;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      inQuote = ch;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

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
            throw new ValidationError("Invalid Date object provided in conditions");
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
