import {
  DropTableSchema,
  DropTableValidationSchema,
  DropTableCodeModeValidationSchema,
  DropTableOutputSchema,
} from "../../schemas/schema.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { destructive } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  collectShadowTablesInSchema,
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
  parseAndValidateTableRef,
} from "./system-filters.js";
import {
  buildDropTableMissingSuggestion,
  cleanupOrphanedFtsTriggers,
  resolveDropTableTarget,
  type DropTableInputShape,
} from "./tables-drop-helpers.js";

function validateDropTargetProtection(
  tableDisplay: string,
  baseTableName: string,
  objectType: "table" | "view" | null,
): ReturnType<typeof formatHandlerError> | undefined {
  if (
    isSpatialiteSystemTable(baseTableName) ||
    isSpatialiteSystemView(baseTableName) ||
    baseTableName.toLowerCase().startsWith("sqlite_")
  ) {
    return formatHandlerError(
      new ValidationError(`Cannot drop system table '${tableDisplay}'`, "SYSTEM_TABLE_PROTECTED"),
    );
  }
  if (objectType === "view") {
    return formatHandlerError(
      new ResourceNotFoundError(
        `use DROP VIEW to delete view '${tableDisplay}'`,
        "VIEW_ALREADY_EXISTS",
        {
          suggestion: "Cannot drop a view with sqlite_drop_table. Use sqlite_drop_view instead.",
          resourceType: "view",
          resourceName: tableDisplay,
        },
      ),
    );
  }
  return undefined;
}

async function handleDropTable(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: DropTableInputShape;
  try {
    // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    input = isCodeMode
      ? DropTableCodeModeValidationSchema.parse(params)
      : DropTableValidationSchema.parse(params);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  let parsed: { schema?: string; table: string };
  let rawUnquotedTable: string;
  try {
    ({ parsed, rawUnquotedTable } = parseAndValidateTableRef(input.table));
  } catch (err: unknown) {
    const truncatedName = input.table.substring(0, 50) + (input.table.length > 50 ? "..." : "");
    return formatHandlerError(
      new ValidationError(
        `Invalid table name '${truncatedName}': ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }

  let objectType: "table" | "view" | null;
  try {
    ({ input, parsed, objectType } = await resolveDropTableTarget(
      adapter,
      input,
      parsed,
      rawUnquotedTable,
      isCodeMode,
    ));
  } catch (err: unknown) {
    return formatHandlerError(err);
  }

  const baseTableName = parsed.table;
  const protectedErr = validateDropTargetProtection(input.table, baseTableName, objectType);
  if (protectedErr !== undefined) return protectedErr;

  try {
    if (objectType === "table") {
      const targetSchema = parsed.schema ?? "main";
      const shadowTablesLower = await collectShadowTablesInSchema(adapter, targetSchema);
      if (shadowTablesLower.has(baseTableName.toLowerCase())) {
        return formatHandlerError(
          new ValidationError(
            `Cannot drop virtual-table shadow table '${input.table}'`,
            "SHADOW_TABLE_PROTECTED",
          ),
        );
      }
    }

    if (objectType === null) {
      if (input.ifExists) {
        return { success: true, message: `Table '${input.table}' does not exist (no changes made)` };
      }
      const suggestion = await buildDropTableMissingSuggestion(adapter, parsed, baseTableName);
      return formatHandlerError(
        new ResourceNotFoundError(`Table '${input.table}' does not exist`, "TABLE_NOT_FOUND", {
          suggestion,
          resourceType: "table",
          resourceName: input.table,
        }),
      );
    }

    const safeTable = parsed.schema
      ? `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.table)}`
      : quoteSingleIdentifier(parsed.table);
    await adapter.executeQuery(`DROP TABLE ${safeTable}`);
    await cleanupOrphanedFtsTriggers(adapter, parsed, baseTableName, input.table);
    return { success: true, message: `Table '${input.table}' dropped successfully` };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Drop a table
 */
export function createDropTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_drop_table",
    description:
      "Drop (delete) a table from the database. This is irreversible!",
    group: "schema",
    inputSchema: DropTableSchema,
    outputSchema: DropTableOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Drop Table"),
    handler: (params: unknown, context: RequestContext) =>
      handleDropTable(adapter, params, context),
  };
}
