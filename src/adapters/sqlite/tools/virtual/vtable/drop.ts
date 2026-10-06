import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { destructive } from "../../../../../utils/annotations.js";
import { quoteIdentifier, quoteSingleIdentifier, parseTableReference } from "../../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../../utils/errors/index.js";
import { stripSqlComments } from "../../../../sqlite-helpers.js";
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

        const parsed = parseTableReference(input.tableName);
        let schemaPart = "";
        if (parsed.schema) {
          schemaPart = parsed.schema;
        }
        const actualTableName = parsed.table;
        let safeSchemaPrefix = schemaPart ? quoteSingleIdentifier(schemaPart) + "." : "";
        const dbsResult = await adapter.executeReadQuery("PRAGMA database_list");
        const dbNames = dbsResult.rows ? dbsResult.rows.map((row: { name?: unknown }) => row.name as string) : [];

        const targetSchemas: string[] = [];
        if (schemaPart) {
          const lowerSchema = schemaPart.toLowerCase();
          const matchedDbName = dbNames.find(n => n.toLowerCase() === lowerSchema);
          if (!matchedDbName) {
            if (input.ifExists) {
              return {
                success: true,
                message: `Virtual table '${input.tableName}' did not exist (no action taken)`,
              };
            }
            throw new ResourceNotFoundError(
              `Virtual table '${input.tableName}' not found`,
              "TABLE_NOT_FOUND",
              { resourceType: "table", resourceName: input.tableName }
            );
          }
          targetSchemas.push(matchedDbName);
        } else {
          if (dbNames.includes("temp")) targetSchemas.push("temp");
          if (dbNames.includes("main")) targetSchemas.push("main");
          for (const name of dbNames) {
            if (name !== "temp" && name !== "main") {
              targetSchemas.push(name);
            }
          }
        }

        let existsResult: { rows?: Record<string, unknown>[] } = { rows: [] };
        let foundSchema = "";

        for (const schema of targetSchemas) {
          const prefix = quoteSingleIdentifier(schema) + ".";
          const tableNameForMaster = schema === "temp" ? "sqlite_temp_master" : "sqlite_master";
          existsResult = await adapter.executeReadQuery(
            `SELECT name, sql, type FROM ${prefix}${tableNameForMaster} WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
            [actualTableName],
          );
          if (existsResult.rows && existsResult.rows.length > 0) {
            foundSchema = schema;
            break;
          }
        }

        if (!schemaPart && foundSchema) {
          schemaPart = foundSchema;
          safeSchemaPrefix = quoteSingleIdentifier(foundSchema) + ".";
        }

        const tableExists =
          existsResult.rows !== undefined && existsResult.rows.length > 0;
        const matchedRow = existsResult.rows?.[0] as { name?: unknown; sql?: unknown; type?: unknown; } | undefined;
        const sqlValue = matchedRow?.sql;
        const tableType = matchedRow?.type;
        const isVirtualTable =
          tableExists &&
          tableType === "table" &&
          typeof sqlValue === "string" &&
          /^CREATE\s+VIRTUAL\s+TABLE/i.test(stripSqlComments(sqlValue).trim());

        if (!tableExists && !input.ifExists) {
          throw new ResourceNotFoundError(
            `Virtual table '${input.tableName}' not found`,
            "TABLE_NOT_FOUND",
            { resourceType: "table", resourceName: input.tableName }
          );
        }

        if (tableExists && tableType === "view") {
          throw new ValidationError(
            `'${input.tableName}' is a view, not a virtual table. Use sqlite_drop_view instead.`,
            "VALIDATION_ERROR",
            { suggestion: "Use sqlite_drop_view for views" }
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
          const resolvedTableName = typeof matchedRow?.name === "string" ? matchedRow.name : actualTableName;
          const safeActualName = schemaPart
            ? `${quoteSingleIdentifier(schemaPart)}.${quoteSingleIdentifier(resolvedTableName)}`
            : quoteSingleIdentifier(resolvedTableName);
          const sql = `DROP TABLE ${safeActualName}`;
          await adapter.executeWriteQuery(sql);

          // Clean up potential FTS5 sync triggers if they exist
          try {
            const baseTableName =
              typeof matchedRow?.name === "string"
                ? matchedRow.name
                : actualTableName;

            const triggerNamesToSearch = [
              `${baseTableName}_ai`,
              `${baseTableName}_ad`,
              `${baseTableName}_au`,
              `${baseTableName}_bi`,
              `${baseTableName}_bd`,
              `${baseTableName}_bu`,
            ];

            const placeholders = triggerNamesToSearch.map(() => 'name COLLATE NOCASE = ?').join(' OR ');
            const triggersResult = await adapter.executeReadQuery(
              `SELECT name FROM ${safeSchemaPrefix}sqlite_master WHERE type='trigger' AND (${placeholders})`,
              [...triggerNamesToSearch],
            );

            if (triggersResult.rows && triggersResult.rows.length > 0) {
              for (const row of triggersResult.rows) {
                const triggerName = row["name"];
                if (typeof triggerName === "string" && triggerName.length <= 255) {
                  try {
                    const safeTriggerName = schemaPart
                      ? `${quoteSingleIdentifier(schemaPart)}.${quoteSingleIdentifier(triggerName)}`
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
