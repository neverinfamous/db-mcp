import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteIdentifier, quoteSingleIdentifier, parseTableReference } from "../../../../../utils/index.js";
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

        const parsed = parseTableReference(input.tableName);
        let schemaPart = "";
        if (parsed.schema) {
          schemaPart = parsed.schema;
        }
        const actualTableName = parsed.table;

        let schemaName = schemaPart ? schemaPart + "." : "";
        let safeSchemaPrefix = schemaPart ? quoteSingleIdentifier(schemaPart) + "." : "";

        let sqlResult = await adapter.executeReadQuery(
          `SELECT name, sql, type FROM ${safeSchemaPrefix}sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
          [actualTableName],
        );

        if ((!sqlResult.rows || sqlResult.rows.length === 0) && !schemaPart) {
          sqlResult = await adapter.executeReadQuery(
            `SELECT name, sql, type FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
            [actualTableName],
          );
          if (sqlResult.rows && sqlResult.rows.length > 0) {
            schemaPart = "temp";
            safeSchemaPrefix = '"temp".';
            schemaName = "temp.";
          }
        }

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
        const tableType = matchedRow?.["type"];
            
        if (tableType === "view") {
          throw new ValidationError(
            `'${input.tableName}' is a view, not a virtual table.`,
            "VALIDATION_ERROR",
            { suggestion: "Use sqlite_list_views or other view tools for views" }
          );
        }

        if (!/^CREATE\s+(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*VIRTUAL\s+(?:(?:--[^\n]*\n|\/\*[\s\S]*?\*\/)\s*)*TABLE/i.test(sqlStr.trim())) {
          throw new ValidationError(
            `'${input.tableName}' is a regular table, not a virtual table.`,
            "VALIDATION_ERROR",
            { suggestion: "Use sqlite.core.describeTable for regular tables" }
          );
        }

        const cleanedSql = sqlStr.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--.*$/gm, ' ');
        let moduleName = "unknown";
        const ident = '(?:[a-zA-Z0-9_]+|"(?:[^"]|"")+"|\'(?:[^\']|\'\')+\'|`(?:[^`]|``)+`|\\[[^\\]]+\\])';
        const tableRef = `(?:${ident}\\.)?${ident}`;
        const regex = new RegExp(`CREATE\\s+VIRTUAL\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${tableRef}\\s+USING\\s+(${ident}|[^\\s(;]+)`, 'i');
        const usingMatch = regex.exec(cleanedSql);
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
