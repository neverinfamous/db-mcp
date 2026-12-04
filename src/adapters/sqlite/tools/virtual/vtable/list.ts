import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../../../utils/errors/index.js";
import {
  InvalidIdentifierError,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import {
  ListVirtualTablesCodeModeValidationSchema,
  ListVirtualTablesSchema,
  ListVirtualTablesValidationSchema,
  ListVirtualTablesOutputSchema,
} from "../../../schemas/virtual.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import { validateAdminSchemaIdentifier } from "../../admin/helpers.js";
import {
  runCatalogRead,
  collectVirtualTablesFromDatabases,
  resolveListTargetDatabases,
} from "./list-helpers.js";

async function handleListVirtualTables(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  try {
    // [INVARIANT] Gate Code Mode container/blank-override/swapping/outer-quoted/
    // pattern-as-schema heuristics behind context.isCodeMode === true.
    const input = isCodeMode
      ? ListVirtualTablesCodeModeValidationSchema.parse(params)
      : ListVirtualTablesValidationSchema.parse(params);

    if (input.pattern?.includes("\x00")) {
      throw new InvalidIdentifierError(
        input.pattern,
        "Pattern contains invalid characters (null bytes).",
      );
    }

    let effectivePattern = input.pattern;
    let normalizedSchema: string | undefined;
    if (input.schema !== undefined) {
      normalizedSchema =
        isCodeMode && input.pattern !== undefined
          ? unquoteIdentifier(input.schema.trim()).trim()
          : validateAdminSchemaIdentifier(input.schema);
    }

    const dbsRes = await runCatalogRead(adapter, "PRAGMA database_list");
    const databases = dbsRes.rows?.map((r) => rowString(r, "name")) ?? ["main"];

    let targetDatabases = databases;
    if (normalizedSchema !== undefined) {
      const resolved = await resolveListTargetDatabases(
        adapter,
        databases,
        input.schema,
        normalizedSchema,
        effectivePattern,
        isCodeMode,
      );
      targetDatabases = resolved.targetDatabases;
      effectivePattern = resolved.effectivePattern;
    }

    let virtualTables = await collectVirtualTablesFromDatabases(
      adapter,
      targetDatabases,
      effectivePattern,
      isCodeMode,
      normalizedSchema === undefined,
    );

    if (
      isCodeMode &&
      virtualTables.length === 0 &&
      normalizedSchema === undefined &&
      effectivePattern !== undefined
    ) {
      const unquotedPat = unquoteIdentifier(effectivePattern.trim()).trim();
      const lowerPat = unquotedPat.toLowerCase();
      const matchedDb =
        databases.find((d) => d.toLowerCase() === lowerPat) ??
        (lowerPat === "main" || lowerPat === "temp" ? lowerPat : undefined);
      if (matchedDb !== undefined) {
        virtualTables = await collectVirtualTablesFromDatabases(
          adapter,
          [matchedDb],
          undefined,
          isCodeMode,
        );
      }
    }

    return {
      success: true,
      count: virtualTables.length,
      virtualTables,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createListVirtualTablesTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_list_virtual_tables",
    description: "List all virtual tables in the database.",
    group: "admin",
    inputSchema: ListVirtualTablesSchema,
    outputSchema: ListVirtualTablesOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("List Virtual Tables"),
    handler: (params: unknown, context: RequestContext) =>
      handleListVirtualTables(adapter, params, context),
  };
}
