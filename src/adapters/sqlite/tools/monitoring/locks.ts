import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { ActiveLocksSchema, ActiveLocksOutputSchema } from "../../schemas/monitoring.js";

/**
 * Check active database locks
 */
export function createActiveLocksTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_active_locks",
    description: "Check for active locks on the database using PRAGMA lock_status.",
    group: "monitoring",
    inputSchema: ActiveLocksSchema,
    outputSchema: ActiveLocksOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Active Locks"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        ActiveLocksSchema.parse(_params);
        let rows: Record<string, unknown>[] = [];
        try {
          const result = await adapter.executeReadQuery("PRAGMA lock_status");
          rows = result.rows ?? [];
        } catch (e: unknown) {
          const isDbReadOnly = typeof e === "object" && e !== null && 
            (
              ("code" in e && (e as any).code === "DB_READ_ONLY_VIOLATION") || 
              ("name" in e && (e as any).name === "ValidationError") ||
              ("code" in e && (e as any).code === "DB_QUERY_FAILED" && typeof (e as any).message === "string" && (e as any).message.includes("Statement does not return data"))
            );
          if (isDbReadOnly) {
            // better-sqlite3 sets stmt.reader to false for PRAGMA lock_status when SQLITE_DEBUG is off,
            // which causes executeReadQuery to throw a read-only violation or a DB_QUERY_FAILED.
            rows = [];
          } else {
            throw e;
          }
        }
        
        const n = rows.length;
        const locks: { database: string; status: string }[] = [];
        for (let i = 0; i < n; i++) {
          const r = rows[i];
          if (r !== null && r !== undefined) {
            locks.push({
              database: typeof r["database"] === "string" ? r["database"] : "unknown",
              status: typeof r["status"] === "string" ? r["status"] : "unknown",
            });
          }
        }

        let message: string | undefined = undefined;
        if (n === 0) {
          message = "PRAGMA lock_status returned no rows. This usually means SQLite was not compiled with the SQLITE_DEBUG flag, which is required for this PRAGMA to function.";
        }

        return {
          success: true,
          locks,
          message,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
