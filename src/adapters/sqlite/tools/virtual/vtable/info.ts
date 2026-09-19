import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteIdentifier, quoteSingleIdentifier } from "../../../../../utils/index.js";
import { formatHandlerError, ResourceNotFoundError, ValidationError } from "../../../../../utils/errors/index.js";
import { VirtualTableInfoSchema } from "../../../schemas/virtual.js";
import { VirtualTableInfoOutputSchema } from "../../../schemas/virtual.js";

export function createVirtualTableInfoTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_virtual_table_info",
    description: "Get metadata about a specific virtual table.",
    group: "admin",
    inputSchema: VirtualTableInfoSchema,
    outputSchema: VirtualTableInfoOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Virtual Table Info"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VirtualTableInfoSchema.parse(params);

        quoteIdentifier(input.tableName);

        let schemaName = "";
        let schemaPart = "";
        let actualTableName = input.tableName;
        const parts = input.tableName.split(".");
        if (parts.length === 2 && parts[0] && parts[1]) {
          schemaPart = parts[0];
          schemaName = schemaPart + ".";
          actualTableName = parts[1];
        } else if (parts.length > 2) {
          throw new ValidationError(
            `Invalid table identifier: ${input.tableName}`,
            "VALIDATION_ERROR",
            { suggestion: "Table name must be in the format 'table' or 'schema.table'" }
          );
        }

        const safeSchemaPrefix = schemaPart ? quoteIdentifier(schemaPart) + "." : "";

        const sqlResult = await adapter.executeReadQuery(
          `SELECT name, sql FROM ${safeSchemaPrefix}sqlite_master WHERE type = 'table' AND name COLLATE NOCASE = ?`,
          [actualTableName],
        );

        if (!sqlResult.rows || sqlResult.rows.length === 0) {
          throw new ResourceNotFoundError(
            `Virtual table '${input.tableName}' not found`,
            "TABLE_NOT_FOUND",
            { resourceType: "table", resourceName: input.tableName }
          );
        }

        const matchedRow = sqlResult.rows[0];
        const actualName =
          typeof matchedRow?.["name"] === "string"
            ? schemaName + matchedRow["name"]
            : input.tableName;
        const sqlStr =
          typeof matchedRow?.["sql"] === "string"
            ? matchedRow["sql"]
            : "";
            
        if (!/^CREATE\s+(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*VIRTUAL\s+(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*TABLE/i.test(sqlStr.trim())) {
          throw new ValidationError(
            `'${input.tableName}' is a regular table, not a virtual table.`,
            "VALIDATION_ERROR",
            { suggestion: "Use sqlite.core.describeTable for regular tables" }
          );
        }

        const cleanedSql = sqlStr.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--.*$/gm, ' ');
        let moduleName = "unknown";
        const usingMatch = /USING\s+("[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\]|[^\s(;]+)/i.exec(cleanedSql);
        if (usingMatch?.[1]) {
          moduleName = usingMatch[1].replace(/^["'`[]|["'`\]]$/g, "");
        }

        try {
          const baseTableName = typeof matchedRow?.["name"] === "string" ? matchedRow["name"] : actualTableName;
          const safeBaseName = quoteSingleIdentifier(baseTableName);
          const colResult = await adapter.executeReadQuery(
            `PRAGMA ${safeSchemaPrefix}table_info(${safeBaseName})`,
          );

          const columns = (colResult.rows ?? []).map((row) => ({
            name: typeof row["name"] === "string" ? row["name"] : "",
            type: typeof row["type"] === "string" ? row["type"] : "TEXT",
          }));

          return {
            success: true,
            name: actualName,
            module: moduleName,
            moduleAvailable: true,
            columns,
            sql: sqlStr,
          };
        } catch (error: unknown) {
          const errMsg = error instanceof Error ? error.message : String(error);
          const isModuleError =
            errMsg.includes("no such module") ||
            errMsg.includes("unknown module");

          if (isModuleError) {
            return {
              success: true,
              name: actualName,
              module: moduleName,
              moduleAvailable: false,
              sql: sqlStr,
              note: `Module '${moduleName}' not available in this environment. Column info cannot be retrieved.`,
            };
          }
          throw error;
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
