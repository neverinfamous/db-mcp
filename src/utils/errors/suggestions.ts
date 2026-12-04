/**
 * Error Suggestions
 *
 * Pattern-based suggestions for common errors. Maps error message patterns
 * to actionable user-facing suggestions.
 */

import type { ErrorCategory } from "./categories.js";
import {
  VALIDATION_RESOURCE_SUGGESTIONS,
  type ErrorSuggestionRule,
} from "./suggestions-validation-resource.js";
import { QUERY_RUNTIME_SUGGESTIONS } from "./suggestions-query-runtime.js";

/**
 * Pattern-based suggestions for common errors
 */
const ERROR_SUGGESTIONS: ErrorSuggestionRule[] = [
  ...VALIDATION_RESOURCE_SUGGESTIONS,
  ...QUERY_RUNTIME_SUGGESTIONS,
];

const suggestionCache = new Map<string, ReturnType<typeof findSuggestion>>();
const MAX_CACHE_SIZE = 1000;

const MAX_SUGGESTION_SCAN_LEN = 1024;
const SUGGESTION_HEAD_TAIL_LEN = 512;

/**
 * Find a suggestion for an error message
 */
export function findSuggestion(message: string): {
  suggestion: string;
  category?: ErrorCategory | undefined;
  code?: string | undefined;
  match?: RegExpExecArray | null;
} | null {
  const scanMsg =
    message.length > MAX_SUGGESTION_SCAN_LEN
      ? `${message.slice(0, SUGGESTION_HEAD_TAIL_LEN)} ... ${message.slice(-SUGGESTION_HEAD_TAIL_LEN)}`
      : message;
  const cached = suggestionCache.get(scanMsg);
  if (cached !== undefined) {
    // Refresh LRU
    suggestionCache.delete(scanMsg);
    suggestionCache.set(scanMsg, cached);
    return cached;
  }

  const scanLower = scanMsg.toLowerCase();
  let result: ReturnType<typeof findSuggestion> = null;

  for (const entry of ERROR_SUGGESTIONS) {
    if (
      entry.requiredKeyword !== undefined &&
      !scanLower.includes(entry.requiredKeyword)
    ) {
      continue;
    }
    const match = entry.pattern.exec(scanMsg);
    if (match) {
      result = {
        suggestion: entry.suggestion,
        category: entry.category,
        code: entry.code,
        match,
      };
      break;
    }
  }

  if (suggestionCache.size >= MAX_CACHE_SIZE) {
    const firstKey = suggestionCache.keys().next().value;
    if (firstKey) suggestionCache.delete(firstKey);
  }

  suggestionCache.set(scanMsg, result);
  return result;
}

/**
 * Fuzzy-match a table name against existing tables.
 */
export function suggestTableName(
  input: string,
  existingTables: string[],
): string {
  if (existingTables.length === 0) {
    return "Table not found. Run sqlite_list_tables to see available tables.";
  }
  const match = fuzzyMatch(input, existingTables);
  if (match?.toLowerCase() === input.toLowerCase()) {
    return `'${input}' exists but might not be a table (e.g., it might be a view).`;
  }
  if (match) return `Table '${input}' not found. Did you mean '${match}'?`;
  return "Table not found. Run sqlite_list_tables to see available tables.";
}

/**
 * Fuzzy-match a column name against existing columns.
 */
export function suggestColumnName(
  input: string,
  existingColumns: string[],
): string {
  if (existingColumns.length === 0) {
    return "Column not found. Use sqlite_describe_table to see available columns.";
  }
  const match = fuzzyMatch(input, existingColumns);
  if (match) return `Column '${input}' not found. Did you mean '${match}'?`;
  return "Column not found. Use sqlite_describe_table to see available columns.";
}

/**
 * Fuzzy-match a tool name against available tools.
 */
export function suggestToolName(
  input: string,
  existingTools: string[],
): string {
  if (existingTools.length === 0) {
    return "Tool not found.";
  }
  const match = fuzzyMatch(input, existingTools);
  if (match) return `Tool '${input}' not found. Did you mean '${match}'?`;
  return "Tool not found.";
}

function fuzzyMatch(input: string, candidates: string[]): string | null {
  const target = input.toLowerCase();

  // Exact match (case insensitive)
  const exact = candidates.find((c) => c.toLowerCase() === target);
  if (exact) return exact;

  // Starts with
  const startsWith = candidates.find((c) => c.toLowerCase().startsWith(target));
  if (startsWith) return startsWith;

  // Includes
  const includes = candidates.find(
    (c) =>
      c.toLowerCase().includes(target) || target.includes(c.toLowerCase()),
  );
  if (includes) return includes;

  // Levenshtein edit distance (handles insertions/deletions, e.g. 'test_prodcts' -> 'test_products')
  let bestMatch: string | null = null;
  let minDistance = 3; // Max allowed distance

  for (const candidate of candidates) {
    const c = candidate.toLowerCase();
    if (Math.abs(c.length - target.length) > 2) continue;

    const distance = levenshteinDistance(target, c);

    if (distance < minDistance) {
      minDistance = distance;
      bestMatch = candidate;
    }
  }

  return bestMatch;
}

/**
 * Classic two-row Levenshtein edit distance (insert/delete/substitute = 1).
 */
function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev: number[] = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        (prev[j] ?? 0) + 1,
        (curr[j - 1] ?? 0) + 1,
        (prev[j - 1] ?? 0) + cost,
      );
    }
    prev = curr;
  }
  return prev[b.length] ?? 0;
}
