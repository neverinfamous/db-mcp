import { z } from "zod";
import type { AuditEntry } from "./types.js";

/** Shape of a row in the `audit_logs` SystemDb table */
const AuditLogRowSchema = z.object({
  timestamp: z.string(),
  requestId: z.string(),
  tool: z.string(),
  category: z.enum(["read", "write", "admin", "auth", "error"]),
  scope: z.string(),
  user: z.string().nullable(),
  scopesJson: z.string().nullable(),
  durationMs: z.number(),
  success: z.number(),
  tokenEstimate: z.number().nullable(),
  error: z.string().nullable(),
  argsJson: z.string().nullable(),
  backupPath: z.string().nullable(),
});

type AuditLogRow = z.infer<typeof AuditLogRowSchema>;

const ScopesJsonSchema = z.array(z.string());
const ArgsJsonSchema = z.record(z.string(), z.unknown());

/**
 * Parse and validate a JSON TEXT column. Returns undefined for NULL/empty,
 * malformed JSON, or JSON that does not match the expected shape.
 */
function parseJsonColumn<T>(
  json: string | null,
  schema: z.ZodType<T>,
): T | undefined {
  if (json === null || json === "") return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Map a validated `audit_logs` row to an {@link AuditEntry}. */
function rowToAuditEntry(row: AuditLogRow): AuditEntry {
  return {
    timestamp: row.timestamp,
    requestId: row.requestId,
    tool: row.tool,
    category: row.category,
    scope: row.scope,
    user: row.user,
    scopes: parseJsonColumn(row.scopesJson, ScopesJsonSchema) ?? [],
    durationMs: row.durationMs,
    success: row.success === 1,
    tokenEstimate: row.tokenEstimate ?? undefined,
    error: row.error ?? undefined,
    args: parseJsonColumn(row.argsJson, ArgsJsonSchema),
    backup: row.backupPath ?? undefined,
  };
}

/**
 * Validate raw SystemDb rows, silently skipping any malformed rows so a single
 * corrupt entry cannot hide the rest of the audit trail, and map to {@link AuditEntry}.
 */
export function parseAuditEntries(rawRows: unknown[]): AuditEntry[] {
  const entries: AuditEntry[] = [];
  for (const raw of rawRows) {
    const parsed = AuditLogRowSchema.safeParse(raw);
    if (parsed.success) {
      entries.push(rowToAuditEntry(parsed.data));
    }
  }
  return entries;
}
