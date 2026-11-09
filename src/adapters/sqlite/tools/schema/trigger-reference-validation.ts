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
      while (i < sql.length && sql[i] !== "\n") {
        out += " ";
        i++;
      }
      continue;
    }
    if (c === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) {
        out += " ";
        i++;
      }
      if (i < sql.length) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    if (c === "'") {
      out += "'";
      i++;
      while (i < sql.length) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            out += "  ";
            i += 2;
            continue;
          }
          break;
        }
        out += " ";
        i++;
      }
      if (i < sql.length) {
        out += "'";
        i++;
      }
      continue;
    }
    if (c === '"' || c === "`" || c === "[") {
      const close = c === "[" ? "]" : c;
      out += c;
      i++;
      while (i < sql.length) {
        const ch = sql[i] ?? "";
        if (ch === close) {
          if (close !== "]" && sql[i + 1] === close) {
            out += ch + ch;
            i += 2;
            continue;
          }
          break;
        }
        out += ch;
        i++;
      }
      if (i < sql.length) {
        out += close;
        i++;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

const PSEUDO_REF_REGEX =
  /(?<![\p{L}\p{N}_$."'`\]])(NEW|OLD)\s*\.\s*(\*|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[\p{L}_][\p{L}\p{N}_$]*)/giu;

/**
 * Table/CTE aliases named NEW/OLD (e.g. `FROM t AS new`, `JOIN t old`,
 * `FROM (SELECT 1) AS new`, or `WITH new AS (...)`) shadow the pseudo-row.
 * Plain `AS new` is NOT matched on its own so column aliases (`SELECT x AS new`)
 * and `CAST(x AS new)` cannot disable pseudo-row validation.
 */
const PSEUDO_ALIAS_REGEX =
  /(?:\b(?:FROM|JOIN)\s+(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[^\s,()]+)(?:\s*\.\s*(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[^\s,()]+))?\s+(?:AS\s+)?|\)\s*(?:AS\s+)?)(NEW|OLD)\b|\b(NEW|OLD)(?:\s*\([^)]*\))?\s+AS\s+(?:(?:NOT\s+)?MATERIALIZED\s+)?\(/giu;

/**
 * Extract `NEW.<col>` / `OLD.<col>` references from trigger SQL, ignoring
 * string literals, comments, and pseudo-rows shadowed by table aliases.
 */
export function extractPseudoRowReferences(sql: string): PseudoRowReference[] {
  const masked = maskLiteralsAndComments(sql);
  const shadowed = new Set<string>();
  for (const m of masked.matchAll(PSEUDO_ALIAS_REGEX)) {
    const alias = m[1] ?? m[2];
    if (alias !== undefined) shadowed.add(alias.toUpperCase());
  }
  const refs: PseudoRowReference[] = [];
  for (const m of masked.matchAll(PSEUDO_REF_REGEX)) {
    const pseudoRaw = m[1];
    const colRaw = m[2];
    if (pseudoRaw === undefined || colRaw === undefined) continue;
    const pseudo: PseudoRow = pseudoRaw.toUpperCase() === "NEW" ? "NEW" : "OLD";
    if (shadowed.has(pseudo)) continue;
    if (colRaw === "*") {
      refs.push({ pseudo, column: "*", isWildcard: true });
    } else {
      refs.push({ pseudo, column: unquoteIdentifier(colRaw) });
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
