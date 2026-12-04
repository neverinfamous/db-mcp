import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
  type ErrorResponse,
} from "../../../../../utils/errors/index.js";
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import {
  VirtualTableInfoCodeModeValidationSchema,
  VirtualTableInfoOutputSchema,
  VirtualTableInfoSchema,
  VirtualTableInfoValidationSchema,
} from "../../../schemas/virtual.js";
import { extractVirtualTableModule, lookupVirtualTable } from "../helpers.js";

async function fetchVirtualTableColumnsResponse(
  adapter: SqliteAdapter,
  actualName: string,
  moduleName: string,
  sqlStr: string,
  safeSchemaPrefix: string,
  baseTableName: string,
): Promise<Record<string, unknown>> {
  try {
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
      errMsg.includes("no such module") || errMsg.includes("unknown module");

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
}

async function handleVirtualTableInfo(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  try {
    // [INVARIANT] Gate Code Mode container/snake_case/blank-override/swapping/
    // outer-quoted splitting heuristics behind context.isCodeMode === true.
    const input = isCodeMode
      ? VirtualTableInfoCodeModeValidationSchema.parse(params)
      : VirtualTableInfoValidationSchema.parse(params);

    const {
      displayTable,
      safeSchemaPrefix,
      schemaName,
      actualTableName,
      schemaNotFound,
      matchedRow,
    } = await lookupVirtualTable(adapter, input, isCodeMode);

    if (schemaNotFound || !matchedRow) {
      throw new ResourceNotFoundError(
        `Virtual table '${displayTable}' not found`,
        "TABLE_NOT_FOUND",
        { resourceType: "table", resourceName: displayTable },
      );
    }

    const matchedName = matchedRow["name"];
    const matchedSql = matchedRow["sql"];
    const actualName =
      typeof matchedName === "string"
        ? schemaName + matchedName
        : displayTable;
    const sqlStr = typeof matchedSql === "string" ? matchedSql : "";

    if (matchedRow["type"] === "view") {
      throw new ValidationError(
        `'${displayTable}' is a view, not a virtual table.`,
        "VALIDATION_ERROR",
        { suggestion: "Use sqlite_list_views or other view tools for views" },
      );
    }

    const cleanedSql = stripSqlComments(sqlStr).trim();
    if (!/^CREATE\s+VIRTUAL\s+TABLE/i.test(cleanedSql)) {
      throw new ValidationError(
        `'${displayTable}' is a regular table, not a virtual table.`,
        "VALIDATION_ERROR",
        { suggestion: "Use sqlite_describe_table for regular tables" },
      );
    }

    const moduleName = extractVirtualTableModule(cleanedSql);
    const baseTableName =
      typeof matchedName === "string" ? matchedName : actualTableName;

    return await fetchVirtualTableColumnsResponse(
      adapter,
      actualName,
      moduleName,
      sqlStr,
      safeSchemaPrefix,
      baseTableName,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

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
    handler: (params: unknown, context: RequestContext) =>
      handleVirtualTableInfo(adapter, params, context),
  };
}
