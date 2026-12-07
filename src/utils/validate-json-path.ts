/**
 * db-mcp — JSON Path and Aggregate Function Validation
 *
 * Validates JSON path expressions and SQL aggregate functions before
 * interpolation into SQL strings. Prevents SQL injection via:
 *
 * - JSON path parameters: Enforces strict `$.key[0].subkey` syntax
 * - Aggregate functions: Whitelists allowed functions (COUNT, SUM, etc.)
 *
 * Security: CWE-89 (SQL Injection) mitigation for parameters that
 * bypass `where-clause.ts` and `identifiers.ts` validation.
 */

import { ValidationError } from "./errors/index.js";
import { normalizeForPatternMatching } from "./where-clause-patterns.js";

// =============================================================================
// JSON Path Validation (C-1)
// =============================================================================

/**
 * Valid JSON path pattern for SQLite json_extract/json_set/json_remove/etc.
 *
 * Allows:
 * - `$`                    — root
 * - `$.key`                — object member access
 * - `$.key.subkey`         — nested object access
 * - `$[0]`                 — array index access
 * - `$[#]`                 — array append (used by json_insert)
 * - `$.key[0].subkey[#]`   — mixed access patterns
 * - `$."key"` or `$.'key'` — quoted member access
 *
 * Member names: letters, digits, underscores, hyphens, spaces
 * (covers common JSON property naming conventions).
 */
const VALID_JSON_PATH_PATTERN =
  /^\$(\.[\p{L}\p{N}_$@-][\p{L}\p{N}_ $@-]*|\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\[-?\d+\]|\[\*\]|\[#\]|\[#-\d+\])*$/u;


/**
 * Maximum JSON path length to prevent ReDoS on the regex.
 */
const MAX_JSON_PATH_LENGTH = 500;

/**
 * Validate a JSON path expression for safe interpolation into SQL.
 *
 * @param path  The JSON path to validate (must start with `$`)
 * @param param Human-readable parameter name for error messages
 * @throws {ValidationError} If the path is invalid or contains injection patterns
 *
 * @example
 * ```ts
 * validateJsonPath("$.name");        // OK
 * validateJsonPath("$[0].value");    // OK
 * validateJsonPath("$') UNION --");  // Throws ValidationError
 * ```
 */
export function validateJsonPath(path: string, param = "path"): void {
  if (path.includes("\x00")) {
    throw new ValidationError(
      `JSON ${param} cannot contain null bytes`,
      "INVALID_JSON_PATH",
      {
        suggestion: "Remove null bytes (\\x00) from the JSON path.",
      },
    );
  }

  if (!path.startsWith("$")) {
    throw new ValidationError(
      `JSON ${param} must start with $`,
      "INVALID_JSON_PATH",
      {
        suggestion:
          "Use a valid JSON path starting with $. For example: $.key or $[0]",
      },
    );
  }

  if (path.length > MAX_JSON_PATH_LENGTH) {
    throw new ValidationError(
      `JSON ${param} exceeds maximum length of ${MAX_JSON_PATH_LENGTH} characters`,
      "INVALID_JSON_PATH",
    );
  }

  if (!VALID_JSON_PATH_PATTERN.test(path)) {
    throw new ValidationError(
      `Invalid JSON ${param} syntax: ${path}`,
      "INVALID_JSON_PATH",
      {
        suggestion:
          "Use $.key, $[0], or $[*] patterns. " +
          "Member names must start with a letter or underscore.",
      },
    );
  }

  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      `Invalid JSON ${param} syntax: SQLite does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.`,
      "INVALID_JSON_PATH",
      {
        suggestion:
          "Use $[#-1] instead of $[-1] to reference elements from the end of an array in SQLite.",
      },
    );
  }
}

// =============================================================================
// Aggregate Function Validation (C-2)
// =============================================================================

/**
 * Allowed aggregate function names (case-insensitive).
 */
const ALLOWED_AGGREGATE_FUNCTIONS = new Set([
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "group_concat",
  "total",
]);

/**
 * Pattern matching allowed aggregate function syntax:
 *
 * - `COUNT(*)`
 * - `COUNT(column_name)`
 * - `SUM(column_name)`
 * - `AVG("quoted_column")`
 * - `GROUP_CONCAT(column, ', ')`
 *
 * Column names: alphanumeric + underscores, optionally double-quoted.
 * Rejects arbitrary SQL expressions, subqueries, and nested function calls.
 */
const AGGREGATE_IDENT_PART = `(?:[a-zA-Z_][a-zA-Z0-9_]*|"(?:[^"\\x00]|"")+")`;
const AGGREGATE_COL_REF = `${AGGREGATE_IDENT_PART}(?:\\.${AGGREGATE_IDENT_PART})*`;
const AGGREGATE_JSON_EXTRACT = `json_extract\\(\\s*(${AGGREGATE_COL_REF})\\s*,\\s*'((?:[^'\\x00]|'')*)'\\s*\\)`;
const AGGREGATE_FUNCTION_PATTERN = new RegExp(
  `^([A-Za-z_]+)\\(\\s*(\\*|(?:(DISTINCT)\\s+)?(?:${AGGREGATE_JSON_EXTRACT}|(${AGGREGATE_COL_REF})))(\\s*,\\s*'(?:[^'\\x00]|'')*')?\\s*\\)$`,
  "i",
);

/**
 * Validate an aggregate function expression for safe interpolation into SQL.
 *
 * @param fn The aggregate function string (e.g., "COUNT(*)", "SUM(amount)")
 * @throws {ValidationError} If the function is not in the allowed whitelist or has invalid syntax
 *
 * @example
 * ```ts
 * validateAggregateFunction("COUNT(*)");           // OK
 * validateAggregateFunction("SUM(amount)");        // OK
 * validateAggregateFunction("GROUP_CONCAT(name, ', ')"); // OK
 * validateAggregateFunction("(SELECT password FROM users LIMIT 1)"); // Throws
 * ```
 */
const MAX_AGGREGATE_FN_LENGTH = 500;

export function validateAggregateFunction(fn: string): void {
  if (fn.length > MAX_AGGREGATE_FN_LENGTH || fn.includes("\x00")) {
    throw new ValidationError(
      `Invalid aggregate function syntax`,
      "INVALID_AGGREGATE_FUNCTION",
    );
  }
  const match = AGGREGATE_FUNCTION_PATTERN.exec(fn.trim());

  if (!match) {
    throw new ValidationError(
      `Invalid aggregate function syntax: ${fn}`,
      "INVALID_AGGREGATE_FUNCTION",
      {
        suggestion:
          "Use a standard aggregate function like COUNT(*), SUM(column), AVG(column), " +
          "MIN(column), MAX(column), GROUP_CONCAT(column), or TOTAL(column).",
      },
    );
  }

  const funcName = match[1]?.toLowerCase();
  if (!funcName || !ALLOWED_AGGREGATE_FUNCTIONS.has(funcName)) {
    throw new ValidationError(
      `Disallowed aggregate function: ${match[1]}. ` +
        `Allowed: ${[...ALLOWED_AGGREGATE_FUNCTIONS].join(", ").toUpperCase()}`,
      "INVALID_AGGREGATE_FUNCTION",
    );
  }

  if (match[2] === "*" && funcName !== "count") {
    throw new ValidationError(
      `Invalid aggregate function syntax: ${fn}`,
      "INVALID_AGGREGATE_FUNCTION",
      {
        suggestion: "Only COUNT(*) supports the '*' wildcard argument.",
      },
    );
  }

  if (match[7] !== undefined && funcName !== "group_concat") {
    throw new ValidationError(
      `Invalid aggregate function syntax: ${fn}`,
      "INVALID_AGGREGATE_FUNCTION",
      {
        suggestion:
          "Only GROUP_CONCAT supports a second separator argument.",
      },
    );
  }

  if (match[7] !== undefined && match[3] !== undefined) {
    throw new ValidationError(
      `Invalid aggregate function syntax: ${fn}`,
      "INVALID_AGGREGATE_FUNCTION",
      {
        suggestion:
          "SQLite does not support a separator argument in GROUP_CONCAT when DISTINCT is used.",
      },
    );
  }

  if (match[5] !== undefined) {
    validateJsonPath(match[5].replace(/''/g, "'"), "aggregateFunction path");
  }
}

// =============================================================================
// Safe Expression Validation (C-3)
// =============================================================================

function unescapeDoubledQuote(text: string, quote: string): string {
  return quote === "[" ? text : text.replaceAll(quote + quote, quote);
}

interface ExprScanState {
  inQuote: string | null;
  quoteStart: number;
  parenDepth: number;
  strippedExpr: string;
  topLevelExpr: string;
  identUnquotedExpr: string;
}

function stepQuotedExprChar(
  expr: string,
  i: number,
  state: ExprScanState,
): number {
  const ch = expr[i];
  const quote = state.inQuote;
  if (quote === "[") {
    if (ch === "]") {
      state.inQuote = null;
      state.strippedExpr += " ";
      if (state.parenDepth === 0) state.topLevelExpr += " ";
      state.identUnquotedExpr += ` ${expr.slice(state.quoteStart + 1, i)} `;
    }
    return i;
  }
  if (quote !== null && ch === quote && i + 1 < expr.length && expr[i + 1] === quote) {
    return i + 1; // escaped quote
  }
  if (quote !== null && ch === quote) {
    state.inQuote = null;
    state.strippedExpr += " ";
    if (state.parenDepth === 0) state.topLevelExpr += " ";
    state.identUnquotedExpr +=
      quote === "'"
        ? " "
        : ` ${unescapeDoubledQuote(expr.slice(state.quoteStart + 1, i), quote)} `;
  }
  return i;
}

function stripAndValidateExpressionSyntax(
  expr: string,
  param: string,
): { strippedExpr: string; topLevelExpr: string; identUnquotedExpr: string } {
  const state: ExprScanState = {
    inQuote: null,
    quoteStart: -1,
    parenDepth: 0,
    strippedExpr: "",
    topLevelExpr: "",
    identUnquotedExpr: "",
  };

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (state.inQuote !== null) {
      i = stepQuotedExprChar(expr, i, state);
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      state.inQuote = ch;
      state.quoteStart = i;
      continue;
    }
    if (ch === "(") {
      state.parenDepth++;
    } else if (ch === ")") {
      state.parenDepth--;
      if (state.parenDepth < 0) {
        throw new ValidationError(
          `Invalid ${param}: unbalanced parentheses in expression`,
          "INVALID_EXPRESSION",
        );
      }
    } else if (ch === "," && state.parenDepth === 0) {
      throw new ValidationError(
        `Invalid ${param}: multiple expressions or top-level commas are not allowed`,
        "INVALID_EXPRESSION",
      );
    }
    state.strippedExpr += ch ?? "";
    state.identUnquotedExpr += ch ?? "";
    if (state.parenDepth === 0 && ch !== "(" && ch !== ")") {
      state.topLevelExpr += ch ?? "";
    }
  }

  if (state.inQuote !== null) {
    throw new ValidationError(
      `Invalid ${param}: unclosed quote in expression`,
      "INVALID_EXPRESSION",
    );
  }
  if (state.parenDepth !== 0) {
    throw new ValidationError(
      `Invalid ${param}: unbalanced parentheses in expression`,
      "INVALID_EXPRESSION",
    );
  }

  return {
    strippedExpr: state.strippedExpr,
    topLevelExpr: state.topLevelExpr,
    identUnquotedExpr: state.identUnquotedExpr,
  };
}

/**
 * Validate a SQL expression for safe interpolation into SQL.
 * Used when allowExpressions=true in JSON aggregations.
 *
 * @param expr The SQL expression string (e.g., "json_extract(data, '$.name')")
 * @param param Human-readable parameter name for error messages
 * @throws {ValidationError} If the expression contains forbidden SQL keywords or injection patterns
 */
export function validateSafeExpression(expr: string, param = "expression"): void {
  if (!expr || typeof expr !== "string" || expr.trim() === "") {
    throw new ValidationError(
      `Invalid ${param}: expression cannot be empty`,
      "INVALID_EXPRESSION",
    );
  }
  if (expr.length > 2048) {
    throw new ValidationError(
      `Invalid ${param}: expression exceeds maximum length of 2048 characters`,
      "INVALID_EXPRESSION",
    );
  }
  if (expr.includes("\x00")) {
    throw new ValidationError(
      `Invalid ${param}: expression cannot contain null bytes`,
      "INVALID_EXPRESSION",
    );
  }

  const normalizedExpr = normalizeForPatternMatching(expr);
  const { strippedExpr, topLevelExpr, identUnquotedExpr } =
    stripAndValidateExpressionSyntax(normalizedExpr, param);
  if (/\bas\b/i.test(topLevelExpr)) {
    throw new ValidationError(
      `Invalid ${param}: column aliases (AS) are not allowed in ${param}`,
      "INVALID_EXPRESSION",
    );
  }

  if (
    /\b(select|insert|update|delete|drop|alter|create|union|intersect|except|values|join|where|from|limit|offset|into|table|pragma|attach|detach|begin|commit|rollback|savepoint|release|vacuum|analyze|reindex|replace|explain|over|filter|window|order|group|having|with)\b/i.test(
      strippedExpr,
    )
  ) {
    throw new ValidationError(
      `Invalid ${param}: contains forbidden SQL keywords`,
      "INVALID_EXPRESSION",
      {
        suggestion:
          "Expressions must only use safe functions like json_extract without subqueries or structural SQL commands.",
      },
    );
  }

  const forbiddenFnRe =
    /\b(load_extension|randomblob|zeroblob|fts3_tokenizer|writefile|readfile|sqlite_exec)\s*\(/i;
  if (forbiddenFnRe.test(strippedExpr) || forbiddenFnRe.test(identUnquotedExpr)) {
    throw new ValidationError(
      `Invalid ${param}: contains forbidden SQLite function`,
      "INVALID_EXPRESSION",
    );
  }

  const aggregateFnRe =
    /\b(count|sum|avg|min|max|group_concat|total|json_group_array|json_group_object)\s*\(/i;
  if (aggregateFnRe.test(strippedExpr) || aggregateFnRe.test(identUnquotedExpr)) {
    throw new ValidationError(
      `Invalid ${param}: aggregate functions are not allowed in ${param}`,
      "INVALID_EXPRESSION",
      {
        suggestion:
          "allowExpressions is for scalar column extraction (e.g., json_extract) only, not aggregate functions. For aggregate values, use sqlite_json_group_object with the aggregateFunction parameter.",
      },
    );
  }

  if (/[;]|(--)|(\/\*)|(\*\/)/.test(strippedExpr)) {
    throw new ValidationError(
      `Invalid ${param}: contains forbidden characters (;, --, /*)`,
      "INVALID_EXPRESSION",
    );
  }
}

/**
 * Split a comma-separated list of JSON paths (or expressions) at top-level commas,
 * preserving commas inside single- or double-quoted key segments.
 */
export function splitTopLevelCommaPaths(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuote: '"' | "'" | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuote !== null) {
      if (ch === "\\" && i + 1 < input.length) {
        current += ch + (input[i + 1] ?? "");
        i++;
        continue;
      }
      if (ch === inQuote) {
        inQuote = null;
      }
      current += ch ?? "";
    } else {
      if (ch === '"' || ch === "'") {
        inQuote = ch;
        current += ch;
      } else if (ch === ",") {
        parts.push(current.trim());
        current = "";
      } else {
        current += ch ?? "";
      }
    }
  }
  parts.push(current.trim());
  return parts;
}
