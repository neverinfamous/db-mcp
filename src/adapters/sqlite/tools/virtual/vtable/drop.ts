import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { destructive } from "../../../../../utils/annotations.js";
import { quoteIdentifier, quoteSingleIdentifier } from "../../../../../utils/index.js";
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

        quoteIdentifier(input.tableName);

        let schemaPart = "";
        let actualTableName = input.tableName;
        const parts = input.tableName.split(".");
        if (parts.length === 2 && parts[0] && parts[1]) {
          schemaPart = parts[0];
          actualTableName = parts[1];
        } else if (parts.length > 2) {
          throw new ValidationError(
            `Invalid table identifier: ${input.tableName}`,
            "VALIDATION_ERROR",
            { suggestion: "Table name must be in the format 'table' or 'schema.table'" }
          );
        }

        const safeSchemaPrefix = schemaPart ? quoteIdentifier(schemaPart) + "." : "";

        const existsResult = await adapter.executeReadQuery(
          `SELECT name, sql FROM ${safeSchemaPrefix}sqlite_master WHERE type='table' AND name COLLATE NOCASE = ?`,
          [actualTableName],
        );
        const tableExists =
          existsResult.rows !== undefined && existsResult.rows.length > 0;
        const matchedRow = existsResult.rows?.[0];
        const sqlValue = matchedRow?.["sql"];
        const isVirtualTable =
          tableExists &&
          typeof sqlValue === "string" &&
          /^CREATE\s+(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*VIRTUAL\s+(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*TABLE/i.test(sqlValue.trim());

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
          const resolvedTableName = typeof matchedRow?.["name"] === "string" ? matchedRow["name"] : actualTableName;
          const safeActualName = schemaPart
            ? `${quoteIdentifier(schemaPart)}.${quoteSingleIdentifier(resolvedTableName)}`
            : quoteSingleIdentifier(resolvedTableName);
          const sql = `DROP TABLE ${safeActualName}`;
          await adapter.executeWriteQuery(sql);

          // Clean up potential FTS5 sync triggers if they exist
          try {
            const baseTableName =
              typeof matchedRow?.["name"] === "string"
                ? matchedRow["name"]
                : actualTableName;

            const triggerNamesToSearch = [
              `${baseTableName}_ai`,
              `${baseTableName}_ad`,
              `${baseTableName}_au`,
            ];

            const triggersResult = await adapter.executeReadQuery(
              `SELECT name FROM ${safeSchemaPrefix}sqlite_master WHERE type='trigger' AND (name COLLATE NOCASE = ? OR name COLLATE NOCASE = ? OR name COLLATE NOCASE = ?)`,
              [...triggerNamesToSearch],
            );

            if (triggersResult.rows && triggersResult.rows.length > 0) {
              for (const row of triggersResult.rows) {
                const triggerName = row["name"];
                if (typeof triggerName === "string" && triggerName.length <= 255) {
                  try {
                    const safeTriggerName = schemaPart
                      ? `${quoteIdentifier(schemaPart)}.${quoteSingleIdentifier(triggerName)}`
                      : quoteSingleIdentifier(triggerName);
                    await adapter.executeWriteQuery(
                      `DROP TRIGGER IF EXISTS ${safeTriggerName}`,
                    );
                  } catch {
                    // Non-fatal if single trigger cannot be dropped
                  }
                }
              }
            }
          } catch {
            // Non-fatal if trigger query or cleanup fails
          }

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
