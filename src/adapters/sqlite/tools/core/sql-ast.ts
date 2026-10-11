/**
 * SQL AST helpers
 *
 * Validates the untyped output of `sqlite-parser` at the I/O boundary so
 * callers can inspect the leading statement without structural casts.
 */

import { z } from "zod";
import sqliteParser from "sqlite-parser";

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
 * Throws when `sqlite-parser` cannot parse the SQL; callers rely on this to
 * fall back to string heuristics.
 */
export function parseLeadingStatement(sql: string): LeadingStatement | undefined {
  const ast = SqlAstSchema.safeParse(sqliteParser(sql));
  if (!ast.success) return undefined;
  const first = LeadingStatementSchema.safeParse(ast.data.statement?.[0]);
  return first.success ? first.data : undefined;
}
