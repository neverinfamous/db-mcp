import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { IntegrityCheckOutputSchema } from "../../schemas/admin.js";
import { IntegrityCheckSchema } from "../../schemas/admin.js";

import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";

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
        const targetTable = input.tableName ?? input.table;

        let sql = `PRAGMA integrity_check(${input.maxErrors})`;
        if (targetTable) {
          let parsed = parseTableReference(targetTable);
          if (
            parsed.schema &&
            parsed.schema.toLowerCase() !== "main" &&
            parsed.schema.toLowerCase() !== "temp"
          ) {
            try {
              const unquoted = unquoteIdentifier(targetTable);
              const mainCheck = await adapter.executeReadQuery(
                "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'index', 'view') AND name = ? COLLATE NOCASE",
                [unquoted],
              );
              if ((mainCheck.rows?.length ?? 0) > 0) {
                parsed = { table: unquoted };
              }
            } catch {
              // ignore
            }
          }
          const { schema, table } = parsed;
          // Validate identifier safety (e.g. reject null bytes) before interpolation
          quoteSingleIdentifier(table);
          if (schema) {
            const quotedSchema = quoteSingleIdentifier(schema);
            sql = `PRAGMA ${quotedSchema}.integrity_check('${table.replace(/'/g, "''")}')`;
          } else {
            sql = `PRAGMA integrity_check('${table.replace(/'/g, "''")}')`;
          }
        }
        
        const messages: string[] = [];
        const result = await adapter.executeQuery(sql);
        const rows = result.rows ?? [];
        for (const r of rows) {
          if (r !== null && r !== undefined) messages.push(String(r["integrity_check"]));
        }

        const isOk = messages.length === 1 && messages[0] === "ok";
        const trueErrorCount = isOk ? 0 : messages.length;

        if (!isOk && targetTable && messages.length > input.maxErrors) {
          messages.length = input.maxErrors;
        }

        return {
          success: true,
          integrity: isOk ? "ok" : "errors_found",
          errorCount: trueErrorCount,
          messages: isOk ? undefined : messages,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        const target =
          typeof params === "object" && params !== null
            ? "tableName" in params && typeof params.tableName === "string"
              ? params.tableName
              : "table" in params && typeof params.table === "string"
                ? params.table
                : undefined
            : undefined;

        if (response.category === "resource" && target !== undefined) {
          response.details = {
            ...response.details,
            resourceName: target,
          };
        }
        return response;
      }
    },
  };
}
