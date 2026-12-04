/**
 * SQL AST helpers
 *
 * Validates the untyped output of `sqlite-parser` at the I/O boundary so
 * callers can inspect the leading statement without structural casts.
 */

import { z } from "zod";
import sqliteParser from "sqlite-parser";
import { stripSqlComments } from "../../../sqlite-helpers.js";
import { extractMainStatementAfterWith } from "../../../query-validation-lexing.js";

const FAST_LEADING_KEYWORD_PATTERN =
  /^(SELECT|PRAGMA|VALUES|INSERT|UPDATE|DELETE|EXPLAIN|CREATE|ALTER|DROP|TRUNCATE|ATTACH|DETACH|VACUUM|REINDEX|ANALYZE)\b/i;

const LeadingStatementSchema = z.object({
  variant: z.string().optional(),
  action: z.unknown().optional(),
});

const SqlAstSchema = z.object({
  statement: z.array(z.unknown()).optional(),
});

export type LeadingStatement = z.infer<typeof LeadingStatementSchema>;

/**
 * Parse `sql` and return the first statement's `variant`/`action`, or
 * `undefined` when the AST has no recognizable statement.
 *
 * Uses O(n) comment/CTE stripping and leading-keyword classification for
 * standard SQLite statements, falling back to `sqlite-parser` when needed.
 */
export function parseLeadingStatement(sql: string): LeadingStatement | undefined {
  const cleaned = stripSqlComments(sql).replace(/^[;\s]+/, "").trim();
  if (cleaned === "") {
    return undefined;
  }

  let target: string;
  if (/^WITH\b/i.test(cleaned)) {
    const afterWith = extractMainStatementAfterWith(cleaned);
    if (afterWith === null) {
      return undefined;
    }
    target = afterWith;
  } else {
    target = cleaned;
  }

  if (/^(?:REPLACE|INSERT\s+OR\s+REPLACE)\b/i.test(target)) {
    return { variant: "insert", action: "replace" };
  }

  const kwMatch = FAST_LEADING_KEYWORD_PATTERN.exec(target);
  if (kwMatch?.[1] !== undefined) {
    return { variant: kwMatch[1].toLowerCase() };
  }

  if (sql.length > 2048) return undefined;

  const ast = SqlAstSchema.safeParse(sqliteParser(sql));
  if (!ast.success) return undefined;
  const first = LeadingStatementSchema.safeParse(ast.data.statement?.[0]);
  return first.success ? first.data : undefined;
}
