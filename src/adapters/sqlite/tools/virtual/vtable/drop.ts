import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { destructive } from "../../../../../utils/annotations.js";
import { sanitizeIdentifier } from "../../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../../utils/errors/index.js";
import { DropVirtualTableSchema } from "../../../schemas/virtual.js";
import { DropVirtualTableOutputSchema } from "../../../schemas/virtual.js";

export function createDropVirtualTableTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_drop_virtual_table",
    description: "Drop a virtual table.",
    group: "admin",
    inputSchema: DropVirtualTableSchema,
    outputSchema: DropVirtualTableOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Drop Virtual Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = DropVirtualTableSchema.parse(params);

        const tableName = sanitizeIdentifier(input.tableName);

        const existsResult = await adapter.executeReadQuery(
          `SELECT name, sql FROM sqlite_master WHERE type='table' AND name=?`,
          [input.tableName],
        );
        const tableExists =
          existsResult.rows !== undefined && existsResult.rows.length > 0;
        const sqlValue = existsResult.rows?.[0]?.["sql"];
        const isVirtualTable =
          tableExists &&
          typeof sqlValue === "string" &&
          /CREATE\s+VIRTUAL\s+TABLE/i.test(sqlValue);

        if (!tableExists && !input.ifExists) {
          throw new ResourceNotFoundError(
            `Virtual table '${input.tableName}' not found`,
            "TABLE_NOT_FOUND",
            { resourceType: "table", resourceName: input.tableName }
          );
        }

        if (tableExists && !isVirtualTable) {
          throw new ValidationError(
            `'${input.tableName}' is a regular table, not a virtual table. Use sqlite_drop_table instead.`,
            "VALIDATION_ERROR",
            { suggestion: "Use sqlite_drop_table for regular tables" }
          );
        }

        if (tableExists) {
          const sql = `DROP TABLE ${tableName}`;
          await adapter.executeWriteQuery(sql);

          // Clean up potential FTS5 sync triggers if they exist
          const aiTrigger = sanitizeIdentifier(`${input.tableName}_ai`);
          const adTrigger = sanitizeIdentifier(`${input.tableName}_ad`);
          const auTrigger = sanitizeIdentifier(`${input.tableName}_au`);
          await adapter.executeWriteQuery(`DROP TRIGGER IF EXISTS ${aiTrigger}`);
          await adapter.executeWriteQuery(`DROP TRIGGER IF EXISTS ${adTrigger}`);
          await adapter.executeWriteQuery(`DROP TRIGGER IF EXISTS ${auTrigger}`);

          return {
            success: true,
            message: `Dropped virtual table '${input.tableName}'`,
          };
        } else {
          return {
            success: true,
            message: `Virtual table '${input.tableName}' did not exist (no action taken)`,
          };
        }

      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
