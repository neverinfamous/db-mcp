/**
 * Text Tool Helpers
 *
 * Shared schemas and validation functions for text tools.
 */

/**
 * Valid enum values for handler-side validation.
 * These are validated inside the handler's try/catch to produce structured
 * errors instead of raw MCP -32602 frames from Zod enum rejection.
 */
export const VALID_TEXT_CASE_MODES = ["upper", "lower"] as const;
export const VALID_NORMALIZE_MODES = [
  "nfc",
  "nfd",
  "nfkc",
  "nfkd",
  "strip_accents",
  "accents",
] as const;
export const VALID_VALIDATE_PATTERNS = [
  "email",
  "phone",
  "url",
  "uuid",
  "ipv4",
  "custom",
] as const;
export const VALID_PHONETIC_ALGORITHMS = ["soundex", "metaphone"] as const;
export const VALID_TRIM_MODES = ["both", "left", "right"] as const;
export const VALID_SEARCH_TECHNIQUES = ["exact", "fuzzy", "phonetic"] as const;

// Re-export validateColumnExists/validateColumnsExist from shared utility
export {
  validateTableExists,
  validateColumnExists,
  validateColumnsExist,
} from "../column-validation.js";

/**
 * Coerce string-typed numbers to actual numbers.
 * Returns undefined for non-numeric strings so the schema default kicks in.
 */

/**
 * Sanitizes an FTS5 search query by:
 * 1. Stripping unbalanced double quotes or balancing them.
 * 2. Normalizing whitespace.
 * 3. Removing stray/invalid operators (AND, OR, NOT) that would crash FTS5.
 * 4. Escaping single quotes to prevent SQL injection.
 * Allows balanced double quotes for exact phrase matching.
 */
export function sanitizeFtsQuery(query: string, validColumns?: string[]): string {
  if (!query) return "";

  // 1. Normalize whitespace
  let clean = query.replace(/\s+/g, " ").trim();

  // 2. Balance double quotes for exact phrase matching
  const quoteCount = (clean.match(/"/g) ?? []).length;
  if (quoteCount % 2 !== 0) {
    // Unbalanced: either strip all or add one at the end. Stripping is safer for search.
    clean = clean.replace(/"/g, "");
  }

  // 2.5 Balance parentheses
  let depth = 0;
  let balanced = true;
  for (const char of clean) {
    if (char === '(') depth++;
    else if (char === ')') depth--;
    if (depth < 0) { balanced = false; break; }
  }
  if (depth !== 0) balanced = false;
  if (!balanced) {
    clean = clean.replace(/[()]/g, "").trim();
  }
  // also strip empty parentheses
  while (/\(\s*\)/.test(clean)) {
    clean = clean.replace(/\(\s*\)/g, "").trim();
  }

  // 3. Strip dangling colons and leading colons to prevent FTS syntax errors
  clean = clean.replace(/(^|\s):+(?=\s|$)/g, " ").trim();
  clean = clean.replace(/(^|[^a-zA-Z0-9_]):+/g, "$1").trim();
  clean = clean.replace(/:+(?=\s|$)/g, "").trim();

  // 4. Remove invalid asterisks (FTS5 only supports * at the end of a token for prefix search)
  // Remove * at the beginning of a string or after a space
  clean = clean.replace(/(^|\s)\*+/g, "$1");
  // Remove * that is not at the end of a word token
  clean = clean.replace(/\*(?=[^\s])/g, "");

  // 5. Remove stray or invalid operators (AND, OR, NOT)
  // Normalize "AND NOT" to "NOT" (in FTS5, NOT is a binary operator: "A NOT B" means A and not B)
  clean = clean.replace(/\bAND\s+NOT\b/gi, "NOT");
  // Remove if they appear at the start or end
  clean = clean.replace(/^(?:\s*(?:AND|OR|NOT))+(?=\s|$)/i, "");
  clean = clean.replace(/(?:^|\s)(?:AND|OR|NOT)(?:\s+(?:AND|OR|NOT))*\s*$/i, "");
  // Replace 2 or more consecutive operators with a single AND
  clean = clean.replace(/(?:\s+(?:AND|OR|NOT)){2,}\s+/gi, " AND ");
  
  // Re-run the end trim in case the previous replacement left a trailing AND/OR/NOT
  clean = clean.replace(/(?:^|\s)(?:AND|OR|NOT)(?:\s+(?:AND|OR|NOT))*\s*$/i, "");

  // 6. Prevent invalid column filters (e.g. http://...)
  if (validColumns && validColumns.length > 0) {
    const colFilterRegex = /(^|\s|AND |OR |NOT |\()([a-zA-Z0-9_]+):([^"\s][^\s]*|"[^"]+")/gi;
    clean = clean.replace(colFilterRegex, (match: string, prefix: string, col: string, val: string) => {
      if (!validColumns.includes(col)) {
        // Not a valid column, so it's not a column filter. Escape the colon by wrapping the whole thing in quotes
        // e.g. http: //... -> "http://..."
        return `${prefix}"${col}:${val.replace(/"/g, "")}"`;
      }
      return match;
    });
  }

  // 7. Prevent FTS5 syntax errors from bare commas.
  // A comma is only valid syntax when used as the distance parameter in NEAR(..., N).
  clean = clean.replace(/,(?!\s*\d+\s*\))/g, " ");

  // 8. Wrap words containing special chars in double quotes if not already quoted.
  // This prevents FTS5 syntax errors (e.g. from dangling single quotes).
  // Also wrap reserved operators (AND/OR/NOT) if used as search terms (e.g. title:AND or AND*)
  clean = clean.replace(/(^|\s|:)(?!")([^\s":]+?)(?!")(\*?)(?=\s|$)/g, (match: string, prefix: string, word: string, ast: string) => {
    const isOperator = /^(AND|OR|NOT)$/i.test(word);
    
    // If it's a bare operator (not a column filter, no asterisk), leave it as an operator
    if (isOperator && prefix !== ":" && ast === "") {
      return match;
    }
    
    // Wrap if it contains non-alphanumerics (excluding FTS syntax chars like (),) OR if it's an operator used as a search term
    if (/[^a-zA-Z0-9_(),]/.test(word) || isOperator) {
      return `${prefix}"${word}"${ast}`;
    }
    
    return match;
  });

  return clean.trim();
}
