/**
 * Pragma and Settings Tools
 *
 * SQLite pragma queries, settings management, and data insights.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin, readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { createReadonlyViolationResponse } from "../../../../codemode/readonly-context.js";
import { getAuthContext } from "../../../../auth/auth-context.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";

import {
  PragmaDatabaseListOutputSchema,
  PragmaOptimizeCodeModeValidationSchema,
  PragmaOptimizeOutputSchema,
  PragmaTableInfoCodeModeValidationSchema,
  PragmaTableInfoOutputSchema,
  PragmaDatabaseListSchema,
  PragmaDatabaseListValidationSchema,
  PragmaOptimizeSchema,
  PragmaOptimizeValidationSchema,
  PragmaTableInfoSchema,
  PragmaTableInfoValidationSchema,
} from "../../schemas/admin.js";
import {
  resolveAdminTarget,
  validateAdminSchemaIdentifier,
  getAttachedDatabaseNames,
  enrichAdminResourceError,
} from "./helpers.js";

export {
  stripBalancedPragmaQuotes,
  createPragmaSettingsTool,
  resolvePragmaSettingsIntent,
  MUTATING_READLESS_PRAGMAS,
} from "./pragma-settings.js";
export {
  createAttachDatabaseTool,
  createDetachDatabaseTool,
} from "./attach-detach.js";

function buildRedactedDatabaseListPayload(
  adapter: SqliteAdapter,
  rows: Record<string, unknown>[],
  shouldRedactPaths: boolean,
): Record<string, unknown> {
  const databases = rows.map((r) => {
    const rawFile = typeof r["file"] === "string" ? r["file"] : "";
    const exposedFile =
      shouldRedactPaths && rawFile !== "" && rawFile !== ":memory:"
        ? "<redacted>"
        : rawFile;
    return {
      seq: rowNumber(r, "seq", 0),
      name: rowString(r, "name"),
      file: exposedFile,
    };
  });

  const rawConfiguredPath = adapter.getConfiguredPath();
  const exposedConfiguredPath =
    shouldRedactPaths &&
    rawConfiguredPath !== undefined &&
    rawConfiguredPath !== "" &&
    rawConfiguredPath !== ":memory:"
      ? "<redacted>"
      : rawConfiguredPath;

  const normalize = (p: string): string => p.replace(/\\/g, "/").toLowerCase();
  const isNative =
    typeof adapter.isNativeBackend === "function" && adapter.isNativeBackend();
  const mainDbRow = rows.find((r) => r["name"] === "main");
  const isMemory =
    rawConfiguredPath === ":memory:" && mainDbRow?.["file"] === "";
  const internalPathDiffers =
    !shouldRedactPaths &&
    !isNative &&
    !isMemory &&
    rawConfiguredPath !== undefined &&
    mainDbRow !== undefined &&
    typeof mainDbRow["file"] === "string" &&
    normalize(mainDbRow["file"]) !== normalize(rawConfiguredPath);

  return {
    success: true,
    databases,
    configuredPath: exposedConfiguredPath,
    note: internalPathDiffers
      ? "Internal file paths shown above are WASM virtual filesystem paths. The actual database is located elsewhere."
      : undefined,
  };
}

/**
 * List attached databases
 */
export function createPragmaDatabaseListTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_pragma_database_list",
    description: "List all attached databases.",
    group: "admin",
    inputSchema: PragmaDatabaseListSchema,
    outputSchema: PragmaDatabaseListOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Database List"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        PragmaDatabaseListValidationSchema.parse(_params);
        const authCtx = getAuthContext();
        const shouldRedactPaths =
          authCtx?.authenticated === true &&
          !authCtx.scopes.includes("admin") &&
          !authCtx.scopes.includes("full");

        // Use executeQuery (writer connection) instead of executeReadQuery (reader connection)
        // because attached databases are connection-scoped and ATTACH uses the writer.
        const result = await adapter.executeQuery("PRAGMA database_list");
        return buildRedactedDatabaseListPayload(
          adapter,
          result.rows ?? [],
          shouldRedactPaths,
        );
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        enrichAdminResourceError(response, _params);
        return response;
      }
    },
  };
}

async function handlePragmaOptimize(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  try {
    // [INVARIANT] Gate Code Mode container/string/BigInt/blank-canonical coercions
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    const isCodeMode = context.isCodeMode === true;
    const input = isCodeMode
      ? PragmaOptimizeCodeModeValidationSchema.parse(params)
      : PragmaOptimizeValidationSchema.parse(params);
    const start = Date.now();

    const cleanSchema =
      input.schema !== undefined
        ? validateAdminSchemaIdentifier(input.schema)
        : undefined;

    if (
      cleanSchema !== undefined &&
      cleanSchema.toLowerCase() !== "main" &&
      cleanSchema.toLowerCase() !== "temp"
    ) {
      const dbNames = await getAttachedDatabaseNames(adapter);
      if (
        !dbNames.some((n) => n.toLowerCase() === cleanSchema.toLowerCase())
      ) {
        throw new ResourceNotFoundError(
          `Database '${cleanSchema}' not found`,
          "DATABASE_NOT_FOUND",
          {
            resourceType: "database",
            resourceName: cleanSchema,
            suggestion:
              "Specify 'main', 'temp', or an attached database alias from sqlite_pragma_database_list.",
          },
        );
      }
    }

    const prefix =
      cleanSchema !== undefined ? `${quoteSingleIdentifier(cleanSchema)}.` : "";
    const isAnalysis =
      input.mask !== undefined && (Math.trunc(input.mask) & 0x01) !== 0;

    if (context.readonly === true && !isAnalysis) {
      return createReadonlyViolationResponse(
        "pragmaOptimize",
        "Remove readonly: true, set readonly: false, or pass a dry-run analysis mask with bit 0x01 set (e.g., mask: 1).",
      );
    }

    const sql =
      input.mask !== undefined
        ? `PRAGMA ${prefix}optimize(${Math.trunc(input.mask)})`
        : `PRAGMA ${prefix}optimize`;
    const result = await adapter.executeQuery(sql);
    const duration = Date.now() - start;

    return {
      success: true,
      message: isAnalysis
        ? "Optimization analysis complete"
        : "Database optimized",
      durationMs: duration,
      queries: isAnalysis
        ? (result.rows ?? []).map((r) => String(Object.values(r)[0]))
        : undefined,
    };
  } catch (error: unknown) {
    const response = formatHandlerError(error);
    enrichAdminResourceError(response, params);
    return response;
  }
}

/**
 * Run PRAGMA optimize
 */
export function createPragmaOptimizeTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_pragma_optimize",
    description: "Run PRAGMA optimize to update query planner statistics",
    group: "admin",
    inputSchema: PragmaOptimizeSchema,
    outputSchema: PragmaOptimizeOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("PRAGMA Optimize"),
    handler: (params: unknown, context: RequestContext): Promise<unknown> =>
      handlePragmaOptimize(adapter, params, context),
  };
}

async function queryTableColumnsInfo(
  adapter: SqliteAdapter,
  schemaClause: string,
  tableExpr: string,
): Promise<Record<string, unknown>[]> {
  try {
    const xinfoResult = await adapter.executeQuery(
      `PRAGMA ${schemaClause}table_xinfo(${tableExpr})`,
    );
    if (xinfoResult.rows !== undefined && xinfoResult.rows.length > 0) {
      return xinfoResult.rows.filter((r) => rowNumber(r, "hidden", 0) !== 1);
    }
  } catch {
    /* fallback to table_info */
  }
  try {
    const infoResult = await adapter.executeQuery(
      `PRAGMA ${schemaClause}table_info(${tableExpr})`,
    );
    return infoResult.rows ?? [];
  } catch {
    return [];
  }
}

async function fetchPragmaTableColumns(
  adapter: SqliteAdapter,
  targetSchema: string | undefined,
  actualTarget: string,
  inputTable: string,
  inputSchema: string | undefined,
  displayTarget: string,
): Promise<{
  cid: number;
  name: string;
  type: string;
  notNull: boolean;
  defaultValue: unknown;
  pk: number;
}[]> {
  const quotedTable = `'${actualTarget.replace(/'/g, "''")}'`;
  let rows =
    targetSchema !== undefined
      ? await queryTableColumnsInfo(adapter, `${quoteSingleIdentifier(targetSchema)}.`, quotedTable)
      : [];

  if (rows.length === 0 && inputSchema === undefined) {
    const rawUnquotedTable = unquoteIdentifier(inputTable);
    rows = await queryTableColumnsInfo(adapter, "", `'${rawUnquotedTable.replace(/'/g, "''")}'`);
  }

  const columns = rows.map((r) => ({
    cid: rowNumber(r, "cid", 0),
    name: rowString(r, "name"),
    type: rowString(r, "type"),
    notNull: rowNumber(r, "notnull", 0) === 1,
    defaultValue: r["dflt_value"],
    pk: rowNumber(r, "pk", 0),
  }));

  if (columns.length === 0) {
    throw new ResourceNotFoundError(
      `Table '${displayTarget}' not found or has no columns`,
      "TABLE_NOT_FOUND",
      {
        suggestion: "Run sqlite_list_tables to see available tables",
        resourceType: "table",
        resourceName: displayTarget,
      },
    );
  }
  return columns;
}

async function handlePragmaTableInfo(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let resolvedTargetInput: string | undefined;
  try {
    // [INVARIANT] Gate Code Mode container/snake_case/blank-canonical/swapping/
    // outer-quoted splitting heuristics behind context.isCodeMode === true.
    const input = isCodeMode
      ? PragmaTableInfoCodeModeValidationSchema.parse(params)
      : PragmaTableInfoValidationSchema.parse(params);

    const {
      targetSchema,
      actualTarget,
      displayTarget,
      resolvedTargetInput: resolvedInput,
      dbNames,
    } = await resolveAdminTarget(adapter, input.table, input.schema, isCodeMode);
    resolvedTargetInput = resolvedInput;

    if (
      targetSchema !== undefined &&
      !dbNames.some((n) => n.toLowerCase() === targetSchema.toLowerCase())
    ) {
      throw new ResourceNotFoundError(
        `Unknown database "${targetSchema}"`,
        "DATABASE_NOT_FOUND",
        {
          resourceType: "database",
          resourceName: targetSchema,
          suggestion:
            "Specify 'main', 'temp', or an attached database alias from sqlite_pragma_database_list.",
        },
      );
    }

    const columns = await fetchPragmaTableColumns(
      adapter,
      targetSchema,
      actualTarget,
      input.table,
      input.schema,
      displayTarget,
    );

    const targetSchemaLower = targetSchema?.toLowerCase();
    const resolvedTableOut =
      input.schema !== undefined &&
      targetSchemaLower !== undefined &&
      targetSchemaLower === unquoteIdentifier(input.table).trim().toLowerCase() &&
      targetSchemaLower !== unquoteIdentifier(input.schema).trim().toLowerCase()
        ? actualTarget
        : input.table;

    return { success: true, table: resolvedTableOut, columns };
  } catch (error: unknown) {
    const response = formatHandlerError(error);
    enrichAdminResourceError(response, params, resolvedTargetInput);
    return response;
  }
}

/**
 * Get table column information
 */
export function createPragmaTableInfoTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_pragma_table_info",
    description: "Get detailed column information for a table.",
    group: "admin",
    inputSchema: PragmaTableInfoSchema,
    outputSchema: PragmaTableInfoOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Table Info"),
    handler: (params: unknown, context: RequestContext): Promise<unknown> =>
      handlePragmaTableInfo(adapter, params, context),
  };
}
