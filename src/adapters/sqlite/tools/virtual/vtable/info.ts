import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteIdentifier, quoteSingleIdentifier, parseTableReference } from "../../../../../utils/index.js";
import { formatHandlerError, ResourceNotFoundError, ValidationError } from "../../../../../utils/errors/index.js";
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import { VirtualTableInfoSchema } from "../../../schemas/virtual.js";
import { VirtualTableInfoOutputSchema } from "../../../schemas/virtual.js";
import { rowString } from "../../../../../utils/row-accessors.js";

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

        const dbsResult = await adapter.executeReadQuery("PRAGMA database_list");
        const dbNames = dbsResult.rows ? dbsResult.rows.map((row: Record<string, unknown>) => rowString(row, "name")) : [];

        const targetSchemas: string[] = [];
        if (schemaPart) {
          const lowerSchema = schemaPart.toLowerCase();
          const matchedDbName = dbNames.find(n => n.toLowerCase() === lowerSchema);
          if (!matchedDbName) {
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

        let sqlResult: { rows?: Record<string, unknown>[] } = { rows: [] };
        let foundSchema = "";

        for (const schema of targetSchemas) {
          const prefix = quoteSingleIdentifier(schema) + ".";
          // In temp schema, the table is usually sqlite_temp_master in older SQLite, but schema.sqlite_master always works for any attached db including temp in modern SQLite.
          // Wait, actually `temp.sqlite_master` is valid in all supported versions.
          const tableNameForMaster = schema === "temp" ? "sqlite_temp_master" : "sqlite_master";
          sqlResult = await adapter.executeReadQuery(
            `SELECT name, sql, type FROM ${prefix}${tableNameForMaster} WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
            [actualTableName],
          );
          if (sqlResult.rows && sqlResult.rows.length > 0) {
            foundSchema = schema;
            break;
          }
        }

        if (!schemaPart && foundSchema) {
          schemaPart = foundSchema;
          safeSchemaPrefix = quoteSingleIdentifier(foundSchema) + ".";
          schemaName = foundSchema + ".";
        }

        if (!sqlResult.rows || sqlResult.rows.length === 0) {
          throw new ResourceNotFoundError(
            `Virtual table '${input.tableName}' not found`,
            "TABLE_NOT_FOUND",
            { resourceType: "table", resourceName: input.tableName }
          );
        }

        const matchedRow = sqlResult.rows[0];
        const matchedName = matchedRow?.["name"];
        const matchedSql = matchedRow?.["sql"];
        const actualName =
          typeof matchedName === "string"
            ? schemaName + matchedName
            : input.tableName;
        const sqlStr =
          typeof matchedSql === "string"
            ? matchedSql
            : "";
        const tableType = matchedRow?.["type"];
            
        if (tableType === "view") {
          throw new ValidationError(
            `'${input.tableName}' is a view, not a virtual table.`,
            "VALIDATION_ERROR",
            { suggestion: "Use sqlite_list_views or other view tools for views" }
          );
        }

        const cleanedSql = stripSqlComments(sqlStr).trim();

        if (!/^CREATE\s+VIRTUAL\s+TABLE/i.test(cleanedSql)) {
          throw new ValidationError(
            `'${input.tableName}' is a regular table, not a virtual table.`,
            "VALIDATION_ERROR",
            { suggestion: "Use sqlite_describe_table for regular tables" }
          );
        }

        let moduleName = "unknown";
        const ident = '(?:[a-zA-Z0-9_]+|"(?:[^"]|"")+"|\'(?:[^\']|\'\')+\'|`(?:[^`]|``)+`|\\[[^\\]]+\\])';
        const tableRef = `(?:${ident}\\.)?${ident}`;
        const regex = new RegExp(`CREATE\\s+VIRTUAL\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${tableRef}\\s*USING\\s*(${ident}|[^\\s(;]+)`, 'i');
        const usingMatch = regex.exec(cleanedSql);
        if (usingMatch?.[1]) {
          moduleName = usingMatch[1].replace(/^["'`[]|["'`\]]$/g, "");
        }

        try {
          const baseTableName = typeof matchedName === "string" ? matchedName : actualTableName;
          const safeBaseName = quoteSingleIdentifier(baseTableName);
          const colResult = await adapter.executeReadQuery(
            `PRAGMA ${safeSchemaPrefix}table_info(${safeBaseName})`,
          );

          const columns = (colResult.rows ?? []).map((row) => {
            const colName = row["name"];
            const colType = row["type"];
            return {
              name: typeof colName === "string" ? colName : "",
              type: typeof colType === "string" ? colType : "TEXT",
            };
          });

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
