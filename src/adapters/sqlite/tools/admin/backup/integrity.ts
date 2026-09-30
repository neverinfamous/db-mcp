import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../../utils/errors/index.js";
import { IntegrityCheckOutputSchema } from "../../../schemas/admin.js";
import { IntegrityCheckSchema } from "../../../schemas/admin.js";

import { parseTableReference } from "../../../../../utils/identifiers.js";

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



        let sql = `PRAGMA integrity_check(${input.maxErrors})`;
        if (input.tableName) {
          const { schema, table } = parseTableReference(input.tableName);
          if (schema) {
            sql = `PRAGMA "${schema.replace(/"/g, '""')}".integrity_check('${table.replace(/'/g, "''")}')`;
          } else {
            sql = `PRAGMA integrity_check('${table.replace(/'/g, "''")}')`;
          }
        }
        
        let result;
        let messages: string[] = [];
        try {
          result = await adapter.executeReadQuery(sql);
          const rows = result.rows ?? [];
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            if (r) messages.push(String(r["integrity_check"]));
          }
        } catch (e: unknown) {
          messages.push(e instanceof Error ? e.message : String(e));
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
