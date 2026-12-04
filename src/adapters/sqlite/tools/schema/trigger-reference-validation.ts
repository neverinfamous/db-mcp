/**
 * Trigger NEW/OLD Reference Validation
 *
 * SQLite resolves `NEW.<col>` / `OLD.<col>` references lazily — a trigger that
 * references a non-existent column, `OLD` inside an INSERT trigger, or `NEW`
 * inside a DELETE trigger is accepted by `CREATE TRIGGER` but then makes every
 * subsequent matching DML statement on the table fail. These helpers detect
 * such references up-front so the tool can reject them with a structured error.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import { ResourceNotFoundError, ValidationError } from "../../../../utils/errors/index.js";

type PseudoRow = "NEW" | "OLD";

interface PseudoRowReference {
  pseudo: PseudoRow;
  column: string;
  isWildcard?: boolean;
}

/** Implicit rowid aliases are always addressable on rowid tables. */
const ROWID_ALIASES = new Set(["rowid", "oid", "_rowid_"]);

function consumeLineComment(sql: string, start: number): { text: string; next: number } {
  let i = start;
  let out = "";
  while (i < sql.length && sql[i] !== "\n") {
    out += " ";
    i++;
  }
  return { text: out, next: i };
}

function consumeBlockComment(sql: string, start: number): { text: string; next: number } {
  let i = start + 2;
  let out = "  ";
  while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) {
    out += " ";
    i++;
  }
  if (i < sql.length) {
    out += "  ";
    i += 2;
  }
  return { text: out, next: i };
}

function consumeSingleQuotedLiteral(sql: string, start: number): { text: string; next: number } {
  let i = start + 1;
  let out = "'";
  while (i < sql.length) {
    if (sql[i] !== "'") {
      out += " ";
      i++;
      continue;
    }
    if (sql[i + 1] === "'") {
      out += "  ";
      i += 2;
      continue;
    }
    break;
  }
  if (i < sql.length) {
    out += "'";
    i++;
  }
  return { text: out, next: i };
}

function consumeQuotedIdentifier(
  sql: string,
  start: number,
  openChar: string,
): { text: string; next: number } {
  const close = openChar === "[" ? "]" : openChar;
  let i = start + 1;
  let out = openChar;
  while (i < sql.length) {
    const ch = sql[i] ?? "";
    if (ch !== close) {
      out += ch;
      i++;
      continue;
    }
    if (close !== "]" && sql[i + 1] === close) {
      out += ch + ch;
      i += 2;
      continue;
    }
    break;
  }
  if (i < sql.length) {
    out += close;
    i++;
  }
  return { text: out, next: i };
}

/**
 * Replace string-literal contents and comments with spaces so that pattern
 * matching only sees SQL tokens. Quoted identifiers are preserved.
 */
function maskLiteralsAndComments(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const c = sql[i] ?? "";
    const next = sql[i + 1] ?? "";
    if (c === "-" && next === "-") {
      const res = consumeLineComment(sql, i);
      out += res.text;
      i = res.next;
      continue;
    }
    if (c === "/" && next === "*") {
      const res = consumeBlockComment(sql, i);
      out += res.text;
      i = res.next;
      continue;
    }
    if (c === "'") {
      const res = consumeSingleQuotedLiteral(sql, i);
      out += res.text;
      i = res.next;
      continue;
    }
    if (c === '"' || c === "`" || c === "[") {
      const res = consumeQuotedIdentifier(sql, i, c);
      out += res.text;
      i = res.next;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

interface SqlPseudoToken {
  kind: "word" | "quoted" | "punct" | "other";
  text: string;
  upper: string;
  start: number;
}

const PSEUDO_LOOKBEHIND_RE = /[\p{L}\p{N}_$."'`\]]/u;
const PSEUDO_COL_WORD_RE = /^[\p{L}_][\p{L}\p{N}_$]*$/u;

function isPseudoWordChar(ch: string): boolean {
  const c = ch.charCodeAt(0);
  if (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 ||
    c === 36
  ) {
    return true;
  }
  return c >= 128 && /[\p{L}\p{N}]/u.test(ch);
}

function findClosedPseudoDelim(
  sql: string,
  startIdx: number,
  delim: string,
  doubled: boolean,
): number {
  let j = startIdx;
  while (j < sql.length) {
    const idx = sql.indexOf(delim, j);
    if (idx === -1) return -1;
    if (doubled && sql[idx + 1] === delim) {
      j = idx + 2;
      continue;
    }
    return idx;
  }
  return -1;
}

function tokenizeMaskedPseudoSql(masked: string): SqlPseudoToken[] {
  const tokens: SqlPseudoToken[] = [];
  let i = 0;
  let noDouble = false;
  let noBacktick = false;
  let noBracket = false;
  while (i < masked.length) {
    const ch = masked[i] ?? "";
    const cc = masked.charCodeAt(i);
    if (cc === 32 || (cc >= 9 && cc <= 13) || cc === 160) {
      i++;
      continue;
    }
    if ((ch === '"' && !noDouble) || (ch === "`" && !noBacktick) || (ch === "[" && !noBracket)) {
      const close = findClosedPseudoDelim(masked, i + 1, ch === "[" ? "]" : ch, ch !== "[");
      if (close !== -1) {
        const text = masked.slice(i, close + 1);
        tokens.push({ kind: "quoted", text, upper: text.toUpperCase(), start: i });
        i = close + 1;
        continue;
      }
      if (ch === '"') noDouble = true;
      else if (ch === "`") noBacktick = true;
      else noBracket = true;
      tokens.push({ kind: "other", text: ch, upper: ch, start: i });
      i++;
      continue;
    }
    if (ch === "." || ch === "(" || ch === ")" || ch === "," || ch === "*") {
      tokens.push({ kind: "punct", text: ch, upper: ch, start: i });
      i++;
      continue;
    }
    if (isPseudoWordChar(ch)) {
      let end = i + 1;
      while (end < masked.length && isPseudoWordChar(masked[end] ?? "")) end++;
      const text = masked.slice(i, end);
      tokens.push({ kind: "word", text, upper: text.toUpperCase(), start: i });
      i = end;
      continue;
    }
    tokens.push({ kind: "other", text: ch, upper: ch, start: i });
    i++;
  }
  return tokens;
}

function skipNonWsIdentRun(tokens: SqlPseudoToken[], startIdx: number): number {
  const first = tokens[startIdx];
  if (first === undefined) return startIdx;
  if (first.kind === "quoted") return startIdx + 1;
  if (first.text === "," || first.text === "(" || first.text === ")" || first.text === ".") {
    return startIdx;
  }
  let p = startIdx + 1;
  while (p < tokens.length) {
    const prev = tokens[p - 1];
    const curr = tokens[p];
    if (prev === undefined || curr === undefined) break;
    const prevEnd = prev.start + prev.text.length;
    if (curr.start !== prevEnd) break;
    if (curr.text === "," || curr.text === "(" || curr.text === ")" || curr.text === ".") break;
    p++;
  }
  return p;
}

function findNextCloseParenIdx(
  tokens: SqlPseudoToken[],
  fromIdx: number,
  cursor: { nextClose: number },
): number {
  if (cursor.nextClose === -1) return -1;
  if (cursor.nextClose >= fromIdx) return cursor.nextClose;
  for (let j = fromIdx; j < tokens.length; j++) {
    if (tokens[j]?.text === ")") {
      cursor.nextClose = j;
      return j;
    }
  }
  cursor.nextClose = -1;
  return -1;
}

function collectShadowedPseudoRows(tokens: SqlPseudoToken[]): Set<string> {
  const shadowed = new Set<string>();
  const parenCursor = { nextClose: -2 };
  for (let k = 0; k < tokens.length; k++) {
    const tok = tokens[k];
    if (tok === undefined) continue;
    if (tok.kind === "word" && (tok.upper === "FROM" || tok.upper === "JOIN")) {
      let p = skipNonWsIdentRun(tokens, k + 1);
      if (p === k + 1) continue;
      if (tokens[p]?.text === ".") {
        const p2 = skipNonWsIdentRun(tokens, p + 1);
        if (p2 === p + 1) continue;
        p = p2;
      }
      if (tokens[p]?.kind === "word" && tokens[p]?.upper === "AS") p++;
      const aliasTok = tokens[p];
      if (aliasTok?.kind === "word" && (aliasTok.upper === "NEW" || aliasTok.upper === "OLD")) {
        shadowed.add(aliasTok.upper);
      }
      continue;
    }
    if (tok.text === ")") {
      let p = k + 1;
      if (tokens[p]?.kind === "word" && tokens[p]?.upper === "AS") p++;
      const aliasTok = tokens[p];
      if (aliasTok?.kind === "word" && (aliasTok.upper === "NEW" || aliasTok.upper === "OLD")) {
        shadowed.add(aliasTok.upper);
      }
      continue;
    }
    if (tok.kind === "word" && (tok.upper === "NEW" || tok.upper === "OLD")) {
      let p = k + 1;
      if (tokens[p]?.text === "(") {
        const closeIdx = findNextCloseParenIdx(tokens, p + 1, parenCursor);
        if (closeIdx === -1) continue;
        p = closeIdx + 1;
      }
      if (tokens[p]?.kind !== "word" || tokens[p]?.upper !== "AS") continue;
      p++;
      if (tokens[p]?.kind === "word" && tokens[p]?.upper === "NOT") p++;
      if (tokens[p]?.kind === "word" && tokens[p]?.upper === "MATERIALIZED") p++;
      if (tokens[p]?.text === "(") shadowed.add(tok.upper);
    }
  }
  return shadowed;
}

/**
 * Extract `NEW.<col>` / `OLD.<col>` references from trigger SQL, ignoring
 * string literals, comments, and pseudo-rows shadowed by table aliases.
 */
export function extractPseudoRowReferences(sql: string): PseudoRowReference[] {
  const masked = maskLiteralsAndComments(sql);
  const tokens = tokenizeMaskedPseudoSql(masked);
  const shadowed = collectShadowedPseudoRows(tokens);
  const refs: PseudoRowReference[] = [];
  for (let k = 0; k + 2 < tokens.length; k++) {
    const t0 = tokens[k];
    const t1 = tokens[k + 1];
    const t2 = tokens[k + 2];
    if (t0 === undefined || t1 === undefined || t2 === undefined) continue;
    if (t0.kind !== "word" || (t0.upper !== "NEW" && t0.upper !== "OLD")) continue;
    if (t0.start > 0 && PSEUDO_LOOKBEHIND_RE.test(masked[t0.start - 1] ?? "")) continue;
    if (t1.text !== ".") continue;
    const pseudo: PseudoRow = t0.upper === "NEW" ? "NEW" : "OLD";
    if (shadowed.has(pseudo)) continue;
    if (t2.text === "*") {
      refs.push({ pseudo, column: "*", isWildcard: true });
    } else if (t2.kind === "quoted" || (t2.kind === "word" && PSEUDO_COL_WORD_RE.test(t2.text))) {
      refs.push({ pseudo, column: unquoteIdentifier(t2.text) });
    }
  }
  return refs;
}

const UPDATE_OF_CLAUSE_REGEX =
  /\bUPDATE\s+OF\s+([\s\S]+?)\s+ON\s+(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[\p{L}_][\p{L}\p{N}_$]*)(?:\s*\.\s*(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[\p{L}_][\p{L}\p{N}_$]*))?\s*(?:\bFOR\b|\bWHEN\b|\bBEGIN\b)/iu;

const IDENT_TOKEN_REGEX =
  /"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[^,\s]+/g;

/**
 * Extract column names from a trigger's `UPDATE OF <col1, col2, ...> ON <target>` header.
 */
export function extractTriggerUpdateOfColumns(sql: string): string[] {
  const masked = maskLiteralsAndComments(sql);
  const match = UPDATE_OF_CLAUSE_REGEX.exec(masked);
  const colListRaw = match?.[1];
  if (colListRaw === undefined) return [];
  const cols: string[] = [];
  for (const m of colListRaw.matchAll(IDENT_TOKEN_REGEX)) {
    const token = m[0].trim();
    if (token !== "") {
      cols.push(unquoteIdentifier(token));
    }
  }
  return cols;
}

/**
 * Validate NEW/OLD references in a trigger's WHEN clause and body against the
 * trigger event and the target table's columns. Throws a ValidationError for
 * event-incompatible pseudo-rows and a ResourceNotFoundError (COLUMN_NOT_FOUND)
 * for unknown columns. Fails open (skips column checks) if columns cannot be read.
 */
export async function validateTriggerPseudoRowReferences(
  adapter: SqliteAdapter,
  options: {
    event: "INSERT" | "UPDATE" | "DELETE";
    table: string;
    schema: string;
    displayTable: string;
    allowImplicitRowid?: boolean;
    sources: { label: string; sql: string | undefined }[];
  },
): Promise<void> {
  const collected: { label: string; ref: PseudoRowReference }[] = [];
  for (const source of options.sources) {
    if (source.sql === undefined || source.sql.trim() === "") continue;
    for (const ref of extractPseudoRowReferences(source.sql)) {
      collected.push({ label: source.label, ref });
    }
  }
  if (collected.length === 0) return;

  for (const { label, ref } of collected) {
    if (ref.pseudo === "OLD" && options.event === "INSERT") {
      throw new ValidationError(
        `Invalid ${label}: OLD.${ref.column} cannot be referenced in an INSERT trigger (no OLD row exists)`,
        "INVALID_TRIGGER_REFERENCE",
        { suggestion: "Use NEW.<column> in INSERT triggers; OLD is only available in UPDATE and DELETE triggers." },
      );
    }
    if (ref.pseudo === "NEW" && options.event === "DELETE") {
      throw new ValidationError(
        `Invalid ${label}: NEW.${ref.column} cannot be referenced in a DELETE trigger (no NEW row exists)`,
        "INVALID_TRIGGER_REFERENCE",
        { suggestion: "Use OLD.<column> in DELETE triggers; NEW is only available in INSERT and UPDATE triggers." },
      );
    }
    if (ref.isWildcard === true) {
      throw new ValidationError(
        `Invalid ${label}: ${ref.pseudo}.* wildcard is not supported in SQLite triggers (specify explicit columns like ${ref.pseudo}.<column>)`,
        "INVALID_TRIGGER_REFERENCE",
        {
          suggestion: `Replace ${ref.pseudo}.* with explicit column references (e.g., ${ref.pseudo}.id).`,
        },
      );
    }
  }

  const pragmaSql =
    options.schema !== ""
      ? `SELECT name FROM pragma_table_xinfo(?, ?)`
      : `SELECT name FROM pragma_table_xinfo(?)`;
  const params = options.schema !== "" ? [options.table, options.schema] : [options.table];
  let columns: Set<string>;
  try {
    const result = await adapter.executeReadQuery(pragmaSql, params);
    columns = new Set(
      (result.rows ?? [])
        .map((r) => r["name"])
        .filter((n): n is string => typeof n === "string")
        .map((n) => n.toLowerCase()),
    );
  } catch {
    return;
  }
  if (columns.size === 0) return;

  const allowImplicitRowid = options.allowImplicitRowid ?? true;
  for (const { label, ref } of collected) {
    const lower = ref.column.toLowerCase();
    if (columns.has(lower) || (allowImplicitRowid && ROWID_ALIASES.has(lower))) continue;
    throw new ResourceNotFoundError(
      `Invalid ${label}: column '${ref.column}' (referenced as ${ref.pseudo}.${ref.column}) does not exist on table '${options.displayTable}'`,
      "COLUMN_NOT_FOUND",
      {
        suggestion: "Column not found. Use sqlite_describe_table to see available columns.",
        resourceType: "column",
        resourceName: ref.column,
      },
    );
  }
}
