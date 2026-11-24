/**
 * ADD COLUMN definition validation
 *
 * `sqlite_alter_table` (`add_column`) accepts a `type` string that may carry
 * column constraints SQLite permits in `ALTER TABLE ... ADD COLUMN`:
 * `NOT NULL`, `NULL`, `CHECK (...)`, `COLLATE name`, `REFERENCES ...`,
 * `CONSTRAINT name`, and `[GENERATED ALWAYS] AS (...) [VIRTUAL]`.
 *
 * The string is tokenized (quote/paren aware) and walked against that small
 * grammar so stacked statements, comments, and dangerous expressions are
 * rejected while legitimate forms pass through verbatim.
 */

import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  unquoteIdentifier,
  validateColumnType,
} from "../../../../utils/index.js";
import { validateSafeExpression } from "../../../../utils/validate-json-path.js";
import { isEntirelyQuotedIdentifier } from "./system-filters.js";

type Token =
  | { kind: "word"; value: string; upper: string }
  | { kind: "ident"; value: string }
  | { kind: "group"; value: string; inner: string };

const TYPE_SUGGESTION =
  "Provide a column type such as TEXT, INTEGER, REAL, BLOB, NUMERIC, VARCHAR(255) or DECIMAL(10,2), optionally followed by NOT NULL, CHECK (...), COLLATE name, REFERENCES parent(col), or GENERATED ALWAYS AS (expr) VIRTUAL.";

const CONSTRAINT_START = new Set([
  "NOT",
  "NULL",
  "CHECK",
  "COLLATE",
  "REFERENCES",
  "GENERATED",
  "AS",
  "CONSTRAINT",
  "PRIMARY",
  "UNIQUE",
  "DEFAULT",
]);

function typeError(type: string, reason: string): ValidationError {
  const shown = type.length > 80 ? `${type.substring(0, 80)}...` : type;
  return new ValidationError(
    `Invalid column type '${shown}': ${reason}`,
    "INVALID_COLUMN_TYPE",
    { suggestion: TYPE_SUGGESTION },
  );
}

function limitation(message: string): ValidationError {
  return new ValidationError(message, "SQLITE_LIMITATION");
}

function readWordToken(
  type: string,
  start: number,
): { token: Token; nextIndex: number } {
  let j = start + 1;
  while (j < type.length && /[A-Za-z0-9_]/.test(type[j] ?? "")) j++;
  const value = type.slice(start, j);
  const upper = value.toUpperCase();
  if (upper === "DEFAULT") {
    throw typeError(
      type,
      "DEFAULT is not allowed inside 'type'; use the 'defaultValue' parameter instead",
    );
  }
  return { token: { kind: "word", value, upper }, nextIndex: j };
}

function readQuotedIdentToken(
  type: string,
  start: number,
  openChar: string,
): { token: Token; nextIndex: number } {
  const close = openChar === "[" ? "]" : openChar;
  let j = start + 1;
  while (j < type.length) {
    if (type[j] !== close) {
      j++;
      continue;
    }
    if (close !== "]" && type[j + 1] === close) {
      j += 2;
      continue;
    }
    break;
  }
  if (j >= type.length) throw typeError(type, "unclosed quoted identifier");
  return { token: { kind: "ident", value: type.slice(start, j + 1) }, nextIndex: j + 1 };
}

function readParenGroupToken(
  type: string,
  start: number,
): { token: Token; nextIndex: number } {
  let depth = 0;
  let quote: string | null = null;
  let j = start;
  for (; j < type.length; j++) {
    const c = type[j] ?? "";
    if (quote !== null) {
      if (c === quote && quote !== "]" && type[j + 1] === quote) {
        j++;
      } else if (c === quote) {
        quote = null;
      }
      continue;
    }
    if (c === "'" || c === '"' || c === "`") quote = c;
    else if (c === "[") quote = "]";
    else if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) break;
    } else if (c === ";") {
      throw typeError(type, "semicolons (stacked statements) are not allowed");
    }
  }
  if (j >= type.length) throw typeError(type, "unbalanced parentheses or unclosed quote");
  return {
    token: { kind: "group", value: type.slice(start, j + 1), inner: type.slice(start + 1, j) },
    nextIndex: j + 1,
  };
}

/** Quote- and paren-aware tokenizer. Throws on anything outside the grammar alphabet. */
function tokenize(type: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < type.length) {
    const ch = type[i] ?? "";
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      const res = readWordToken(type, i);
      tokens.push(res.token);
      i = res.nextIndex;
      continue;
    }
    if (ch === '"' || ch === "`" || ch === "[") {
      const res = readQuotedIdentToken(type, i, ch);
      tokens.push(res.token);
      i = res.nextIndex;
      continue;
    }
    if (ch === "(") {
      const res = readParenGroupToken(type, i);
      tokens.push(res.token);
      i = res.nextIndex;
      continue;
    }
    if (ch === ";") throw typeError(type, "semicolons (stacked statements) are not allowed");
    if (ch === "-" && type[i + 1] === "-") throw typeError(type, "SQL comments are not allowed");
    if (ch === "/" && type[i + 1] === "*") throw typeError(type, "SQL comments are not allowed");
    throw typeError(type, `unexpected character '${ch}'`);
  }
  return tokens;
}

function isName(token: Token | undefined): boolean {
  return token !== undefined && (token.kind === "ident" || token.kind === "word");
}

function expectWord(tokens: Token[], idx: number, word: string): boolean {
  const t = tokens[idx];
  return t?.kind === "word" && t.upper === word;
}

/**
 * Parse the REFERENCES clause starting at `idx` (pointing just past REFERENCES).
 * Returns the index after the clause.
 */
function parseReferences(type: string, tokens: Token[], idx: number): number {
  if (!isName(tokens[idx])) throw typeError(type, "REFERENCES must be followed by a parent table name");
  idx++;
  const group = tokens[idx];
  if (group?.kind === "group") {
    const cols = group.inner.split(",").map((c) => c.trim());
    if (cols.some((c) => !/^([A-Za-z_][A-Za-z0-9_]*|"(?:[^"]|"")+"|\[[^\]]+\]|`(?:[^`]|``)+`)$/.test(c))) {
      throw typeError(type, "REFERENCES column list must contain only column names");
    }
    idx++;
  }
  for (;;) {
    if (expectWord(tokens, idx, "ON")) {
      const evt = tokens[idx + 1];
      if (evt?.kind !== "word" || (evt.upper !== "DELETE" && evt.upper !== "UPDATE")) {
        throw typeError(type, "ON must be followed by DELETE or UPDATE in a REFERENCES clause");
      }
      idx += 2;
      if (expectWord(tokens, idx, "SET") && (expectWord(tokens, idx + 1, "NULL") || expectWord(tokens, idx + 1, "DEFAULT"))) idx += 2;
      else if (expectWord(tokens, idx, "NO") && expectWord(tokens, idx + 1, "ACTION")) idx += 2;
      else if (expectWord(tokens, idx, "CASCADE") || expectWord(tokens, idx, "RESTRICT")) idx += 1;
      else throw typeError(type, "invalid ON DELETE/UPDATE action (use CASCADE, RESTRICT, SET NULL, SET DEFAULT, or NO ACTION)");
    } else if (expectWord(tokens, idx, "MATCH") && tokens[idx + 1]?.kind === "word") {
      idx += 2;
    } else if (expectWord(tokens, idx, "DEFERRABLE") || (expectWord(tokens, idx, "NOT") && expectWord(tokens, idx + 1, "DEFERRABLE"))) {
      idx += expectWord(tokens, idx, "NOT") ? 2 : 1;
      if (expectWord(tokens, idx, "INITIALLY") && (expectWord(tokens, idx + 1, "DEFERRED") || expectWord(tokens, idx + 1, "IMMEDIATE"))) idx += 2;
    } else {
      return idx;
    }
  }
}

export interface ParsedAddColumnDefinition {
  definition: string;
  hasInlineNotNull: boolean;
  isGenerated: boolean;
}

function parseBaseColumnType(type: string, tokens: Token[]): number {
  let idx = 0;
  const baseParts: string[] = [];
  while (idx < tokens.length) {
    const t = tokens[idx];
    if (t?.kind !== "word" || CONSTRAINT_START.has(t.upper)) break;
    baseParts.push(t.value);
    idx++;
  }
  const maybeBounds = tokens[idx];
  if (baseParts.length > 0 && maybeBounds?.kind === "group") {
    baseParts.push(maybeBounds.value);
    idx++;
  }
  if (baseParts.length > 0) {
    try {
      validateColumnType(baseParts.join(" ").replace(/ \(/, "("));
    } catch {
      throw typeError(
        type,
        `'${baseParts.join(" ")}' is not a valid column type name (letters, digits, spaces and optional numeric bounds like (10) or (10, 2))`,
      );
    }
  }
  return idx;
}

function applyColumnConstraintToken(
  type: string,
  tokens: Token[],
  idx: number,
  state: { hasInlineNotNull: boolean; isGenerated: boolean },
): number {
  const t = tokens[idx];
  if (t?.kind !== "word") throw typeError(type, `unexpected token '${t?.value ?? ""}' after column type`);
  switch (t.upper) {
    case "CONSTRAINT":
      if (!isName(tokens[idx + 1])) throw typeError(type, "CONSTRAINT must be followed by a name");
      return idx + 2;
    case "NOT":
      if (!expectWord(tokens, idx + 1, "NULL")) throw typeError(type, "NOT must be followed by NULL");
      state.hasInlineNotNull = true;
      return idx + 2;
    case "NULL":
      return idx + 1;
    case "PRIMARY":
      throw limitation("Cannot add a column with PRIMARY KEY constraint via ALTER TABLE. Create a new table instead.");
    case "UNIQUE":
      throw limitation("Cannot add a column with UNIQUE constraint via ALTER TABLE. Add the column first, then create a unique index.");
    case "DEFAULT":
      throw typeError(type, "DEFAULT is not allowed inside 'type'; use the 'defaultValue' parameter instead");
    case "CHECK": {
      const g = tokens[idx + 1];
      if (g?.kind !== "group") throw typeError(type, "CHECK must be followed by a parenthesized expression");
      validateSafeExpression(g.inner, "CHECK expression");
      return idx + 2;
    }
    case "COLLATE":
      if (!isName(tokens[idx + 1])) throw typeError(type, "COLLATE must be followed by a collation name");
      return idx + 2;
    case "REFERENCES":
      return parseReferences(type, tokens, idx + 1);
    case "GENERATED":
    case "AS": {
      let cur = idx;
      if (t.upper === "GENERATED") {
        if (!expectWord(tokens, cur + 1, "ALWAYS") || !expectWord(tokens, cur + 2, "AS")) {
          throw typeError(type, "GENERATED must be written as GENERATED ALWAYS AS (expr)");
        }
        cur += 2;
      }
      const g = tokens[cur + 1];
      if (g?.kind !== "group") throw typeError(type, "AS must be followed by a parenthesized expression");
      validateSafeExpression(g.inner, "generated column expression");
      state.isGenerated = true;
      cur += 2;
      if (expectWord(tokens, cur, "STORED")) {
        throw limitation("Cannot add a STORED generated column via ALTER TABLE (SQLite only allows VIRTUAL generated columns in ADD COLUMN). Use VIRTUAL or recreate the table.");
      }
      if (expectWord(tokens, cur, "VIRTUAL")) cur++;
      return cur;
    }
    default:
      throw typeError(type, `unexpected keyword '${t.value}' after column type`);
  }
}

/**
 * Validate and inspect an `add_column` type string (type name plus optional column constraints).
 *
 * @returns the trimmed, validated definition along with top-level `NOT NULL` and `GENERATED` flags
 * @throws ValidationError (`INVALID_COLUMN_TYPE` / `INVALID_EXPRESSION` / `SQLITE_LIMITATION`)
 */
export function parseAddColumnDefinition(
  rawType: string,
): ParsedAddColumnDefinition {
  const type = rawType.trim();
  if (type === "") throw typeError(rawType, "type cannot be empty");
  if (type.includes("\x00")) throw typeError(type, "null bytes are not allowed");

  const tokens = tokenize(type);
  let idx = parseBaseColumnType(type, tokens);
  const state = { hasInlineNotNull: false, isGenerated: false };

  while (idx < tokens.length) {
    idx = applyColumnConstraintToken(type, tokens, idx, state);
  }

  return {
    definition: type,
    hasInlineNotNull: state.hasInlineNotNull,
    isGenerated: state.isGenerated,
  };
}

/**
 * Validate an `add_column` type string (type name plus optional column constraints).
 *
 * @returns the trimmed, validated definition to splice after the column name
 * @throws ValidationError (`INVALID_COLUMN_TYPE` / `INVALID_EXPRESSION` / `SQLITE_LIMITATION`)
 */
export function validateAddColumnDefinition(rawType: string): string {
  return parseAddColumnDefinition(rawType).definition;
}

/**
 * Matches SQLite schema re-validation errors raised during ALTER TABLE, e.g.
 * `error in trigger trg after drop column: no such column: NEW.col` or
 * `error in index "my idx" after drop column: no such column: "col"`.
 * Groups: 1 = object type, 2 = object name, 3 = " after drop column" marker, 4 = reason.
 */
const DEPENDENT_OBJECT_ERROR_RE =
  /error in (trigger|view|index) (.+?)( after drop column)?: (.*)/i;

function extractOriginalErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return "";
  if ("cause" in error && error.cause instanceof Error) {
    return error.cause.message;
  }
  return error.message;
}

function extractMissingColumnFromReason(
  reason: string,
  droppedColTarget: string,
): string | undefined {
  const rawColRef =
    /no such column:\s*(.+?)(?:\s+-\s+should this be\b|$)/i
      .exec(reason)?.[1]
      ?.trim();
  if (rawColRef === undefined) return undefined;

  let cur = rawColRef;
  while (!isEntirelyQuotedIdentifier(cur)) {
    if (
      droppedColTarget !== "" &&
      unquoteIdentifier(cur).toLowerCase() === droppedColTarget.toLowerCase()
    ) {
      break;
    }
    const parsedCol = parseTableReference(cur);
    if (parsedCol.schema === undefined) break;
    cur = parsedCol.table.trim();
  }
  return unquoteIdentifier(cur);
}

function applyDependentObjectErrorDetails(
  formatted: ReturnType<typeof formatHandlerError>,
  match: RegExpExecArray,
  droppedColTarget: string,
): void {
  const type = match[1]?.toLowerCase();
  const name = match[2];
  const isAfterDrop = match[3] !== undefined;
  const reason = match[4] ?? "";
  const missingCol = extractMissingColumnFromReason(reason, droppedColTarget);

  if (
    isAfterDrop &&
    droppedColTarget !== "" &&
    missingCol?.toLowerCase() === droppedColTarget.toLowerCase()
  ) {
    formatted.error = `Cannot drop column '${droppedColTarget}' because ${type} '${name}' depends on it. Drop or update the ${type} first.`;
    formatted.code = "DROP_COLUMN_FAILED";
    formatted.suggestion = `Drop or recreate the dependent ${type} '${name}' before dropping column '${droppedColTarget}'.`;
    return;
  }
  if (type !== "index" || !isAfterDrop) {
    const extraHint =
      type === "index"
        ? " If a temporary table shares the same name, drop it or drop/recreate the index."
        : "";
    formatted.error = `ALTER TABLE failed due to broken database schema. SQLite requires all views, triggers, and indexes to be valid before altering tables, but it found a broken ${type} '${name}'. Please drop or fix the broken ${type}.${extraHint}`;
    formatted.code = "SCHEMA_CORRUPTION";
    formatted.suggestion = undefined;
  }
}

/**
 * Format and enrich an error thrown during `sqlite_alter_table`, translating
 * dependent trigger/view/index errors into `DROP_COLUMN_FAILED` or `SCHEMA_CORRUPTION`.
 */
export function enrichAlterTableError(
  error: unknown,
  sql: string,
  actualTableName: string,
  droppedColTarget: string,
): ReturnType<typeof formatHandlerError> & { sql: string } {
  const formatted = formatHandlerError(error);
  if (sql === "") return { ...formatted, sql: "" };

  const originalMsg = extractOriginalErrorMessage(error);

  if (
    formatted.code === "TABLE_NOT_FOUND" &&
    typeof formatted.details?.["resourceName"] === "string"
  ) {
    const missingTable = formatted.details["resourceName"].replace(/^main\./, "");
    if (missingTable.toLowerCase() !== actualTableName.toLowerCase()) {
      formatted.error = `ALTER TABLE failed due to broken database schema. SQLite requires all views and triggers to be valid before altering tables, but it found a reference to missing table '${missingTable}'. Please drop or fix the broken view/trigger.`;
      formatted.code = "SCHEMA_CORRUPTION";
      formatted.suggestion = undefined;
    }
    return { ...formatted, sql: "" };
  }

  const match =
    DEPENDENT_OBJECT_ERROR_RE.exec(originalMsg) ??
    DEPENDENT_OBJECT_ERROR_RE.exec(formatted.error);
  if (match) {
    applyDependentObjectErrorDetails(formatted, match, droppedColTarget);
  }
  return { ...formatted, sql: "" };
}
