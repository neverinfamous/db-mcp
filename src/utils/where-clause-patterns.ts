/**
 * db-mcp - WHERE Clause Security Patterns & Normalization
 */

import { ValidationError } from "./errors/classes.js";

/**
 * Error thrown when an unsafe WHERE clause is detected
 */
export class UnsafeWhereClauseError extends ValidationError {
  constructor(reason: string) {
    super(`Unsafe WHERE clause: ${reason}`, "UNSAFE_WHERE_CLAUSE", {
      suggestion:
        "Avoid statement terminators, subqueries, and conditional blind injection oracles.",
    });
    this.name = "UnsafeWhereClauseError";
  }
}

/**
 * Dangerous SQL patterns that should never appear in WHERE clauses.
 * These patterns indicate SQL injection attempts.
 */
export const DANGEROUS_PATTERNS: { pattern: RegExp; reason: string }[] = [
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
    pattern: /\bREGEXP\b/i,
    reason: "contains REGEXP (potential blind extraction oracle)",
  },
  {
    pattern: /\bMATCH\b/i,
    reason: "contains MATCH (potential blind extraction oracle)",
  },
  // Compound SELECT / DML-in-WHERE / tail-clause injection (data exfiltration)
  {
    pattern: /\b(?:UNION(?:\s+ALL)?|INTERSECT|EXCEPT)\s+(?:SELECT|VALUES)\b/i,
    reason: "contains compound SELECT/VALUES clause",
  },
  {
    pattern: /\bVALUES\s*\(/i,
    reason: "contains VALUES clause",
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

/**
 * Single combined pre-screen regex across all `DANGEROUS_PATTERNS`.
 * Valid WHERE clauses pay 1 scan instead of 39; matches still walk
 * `DANGEROUS_PATTERNS` to preserve the exact `UnsafeWhereClauseError` reason.
 */
export const COMBINED_DANGEROUS_PATTERN = new RegExp(
  DANGEROUS_PATTERNS.map((p) => `(?:${p.pattern.source})`).join("|"),
  "i",
);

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
const NON_ASCII_RE = /[\u0080-\uffff]/;

/**
 * Normalize a WHERE clause string for pattern matching.
 *
 * Applies two transformations:
 * 1. Unicode NFC normalization — collapses composed characters
 * 2. Full-width Latin → ASCII mapping — converts U+FF01..FF5E to U+0021..007E
 *
 * The original input is NOT modified; this returns a copy for blocklist matching.
 */
export function normalizeForPatternMatching(input: string): string {
  if (!NON_ASCII_RE.test(input)) {
    return input;
  }

  let normalized = input.normalize("NFC");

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

export function hasBalancedParentheses(input: string): boolean {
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
  return depth === 0 && inQuote === null;
}
