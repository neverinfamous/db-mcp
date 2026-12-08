/**
 * db-mcp — Safe SQL Expression Validation
 *
 * [INTENT] Extracted from validate-json-path.ts to keep both modules <= 450 lines
 * and derive forbidden-function checks from UNSAFE_FUNCTIONS + MUTATING_SPATIALITE_FN_PATTERN.
 * Security: CWE-89 (SQL Injection) mitigation for allowExpressions=true in JSON aggregations.
 */

import {
  MUTATING_SPATIALITE_FN_PATTERN,
  UNSAFE_FUNCTIONS,
  UNSAFE_PREFIX_PATTERN,
} from "../adapters/query-validation-constants.js";
import { ValidationError } from "./errors/index.js";
import { normalizeForPatternMatching } from "./where-clause-patterns.js";

const FORBIDDEN_UNSAFE_FN_CALL_RE = new RegExp(
  `(?:\\b|["\`\\[])(${Array.from(UNSAFE_FUNCTIONS).join("|")})["\`\\]]?\\s*\\(`,
  "i",
);

const FORBIDDEN_SQL_KEYWORD_RE =
  /\b(select|insert|update|delete|drop|alter|create|union|intersect|except|values|join|where|from|limit|offset|into|table|pragma|attach|detach|begin|commit|rollback|savepoint|release|vacuum|analyze|reindex|replace|explain|over|filter|window|order|group|having|with)\b/i;

const AGGREGATE_FN_RE =
  /\b(count|sum|avg|min|max|group_concat|total|json_group_array|json_group_object)\s*\(/i;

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
  if (
    quote !== null &&
    ch === quote &&
    i + 1 < expr.length &&
    expr[i + 1] === quote
  ) {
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

function hasForbiddenExpressionFunction(text: string): boolean {
  return (
    FORBIDDEN_UNSAFE_FN_CALL_RE.test(text) ||
    MUTATING_SPATIALITE_FN_PATTERN.test(text) ||
    UNSAFE_PREFIX_PATTERN.test(text)
  );
}

/**
 * Validate a SQL expression for safe interpolation into SQL.
 * Used when allowExpressions=true in JSON aggregations.
 *
 * @param expr The SQL expression string (e.g., "json_extract(data, '$.name')")
 * @param param Human-readable parameter name for error messages
 * @throws {ValidationError} If the expression contains forbidden SQL keywords or injection patterns
 */
export function validateSafeExpression(
  expr: string,
  param = "expression",
): void {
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

  if (FORBIDDEN_SQL_KEYWORD_RE.test(strippedExpr)) {
    throw new ValidationError(
      `Invalid ${param}: contains forbidden SQL keywords`,
      "INVALID_EXPRESSION",
      {
        suggestion:
          "Expressions must only use safe functions like json_extract without subqueries or structural SQL commands.",
      },
    );
  }

  if (
    hasForbiddenExpressionFunction(strippedExpr) ||
    hasForbiddenExpressionFunction(identUnquotedExpr)
  ) {
    throw new ValidationError(
      `Invalid ${param}: contains forbidden SQLite function`,
      "INVALID_EXPRESSION",
    );
  }

  if (
    AGGREGATE_FN_RE.test(strippedExpr) ||
    AGGREGATE_FN_RE.test(identUnquotedExpr)
  ) {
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
