import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import { IntegrityCheckOutputSchema } from "../../../schemas/admin.js";
import { IntegrityCheckSchema } from "../../../schemas/admin.js";
import { validateTableExists } from "../../column-validation.js";

/**
 * Check database integrity
 */
export function createIntegrityCheckTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_integrity_check",
    description: "Check database integrity for corruption or errors.",
    group: "admin",
    inputSchema: IntegrityCheckSchema,
    outputSchema: IntegrityCheckOutputSchema,
    requiredScopes: ["admin"],
    annotations: readOnly("Integrity Check"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = IntegrityCheckSchema.parse(params);

        if (input.tableName) {
          await validateTableExists(adapter, input.tableName);
        }

        let sql = `PRAGMA integrity_check(${input.maxErrors})`;
        if (input.tableName) {
          const parts = input.tableName.split(".");
          if (parts.length === 2 && parts[0] && parts[1]) {
            const schema = parts[0].replace(/"/g, '""');
            const table = parts[1].replace(/'/g, "''");
            sql = `PRAGMA "${schema}".integrity_check('${table}')`;
          } else {
            sql = `PRAGMA integrity_check('${input.tableName.replace(/'/g, "''")}')`;
          }
        }
        
        const result = await adapter.executeReadQuery(sql);

        const rows = result.rows ?? [];
        const n = rows.length;
        const messages: string[] = [];
        for (let i = 0; i < n; i++) {
          const r = rows[i];
          if (r) messages.push(String(r["integrity_check"]));
        }
        const isOk = messages.length === 1 && messages[0] === "ok";

        if (!isOk && input.tableName && messages.length > input.maxErrors) {
          messages.length = input.maxErrors;
        }

        return {
          success: true,
          integrity: isOk ? "ok" : "errors_found",
          errorCount: isOk ? 0 : messages.length,
          messages: isOk ? undefined : messages,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
