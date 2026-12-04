/**
 * View Management Tools
 *
 * Create, list, and drop views.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { idempotent } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  CreateTableOutputSchema,
  CreateViewSchema,
  CreateViewValidationSchema,
  CreateViewCodeModeValidationSchema,
} from "../../schemas/schema.js";
import { validateTargetIdentifier } from "./system-filters.js";
import { resolveViewTarget } from "./views-list-drop.js";
import {
  checkCreateViewExistence,
  executeCreateOrReplaceView,
  resolveCreateViewTargetScope,
  validateCreateViewInputsAndSelect,
} from "./views-create-helpers.js";

export { createGenerateSeriesTool } from "./generate-series.js";
export {
  createListViewsTool,
  createDropViewTool,
} from "./views-list-drop.js";

function assertValidViewName(viewName: string): void {
  try {
    validateTargetIdentifier(viewName, "View");
  } catch (err: unknown) {
    const truncatedName =
      viewName.substring(0, 50) + (viewName.length > 50 ? "..." : "");
    throw new ValidationError(
      `Invalid view name '${truncatedName}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function handleCreateView(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  try {
    // [INVARIANT] Gate Code Mode positional/container/swapping/snake_case/coercion
    // heuristics behind context.isCodeMode === true so direct MCP calls validate literally.
    const input = isCodeMode
      ? CreateViewCodeModeValidationSchema.parse(params)
      : CreateViewValidationSchema.parse(params);

    assertValidViewName(input.viewName);

    const target = await resolveViewTarget(
      adapter,
      input.viewName,
      input.schema,
      {
        checkLiteralOnConflict: input.replace || input.ifNotExists,
        viewOnly: false,
        isCodeMode,
      },
    );
    validateCreateViewInputsAndSelect(input, target.effectiveViewInput);

    const scope = resolveCreateViewTargetScope(
      input,
      target.effectiveViewInput,
      target.rawUnquotedView,
      target.normalizedExplicitSchema,
      target.parsed,
      target.viewName,
      target.dbNamesLower,
    );

    const existence = await checkCreateViewExistence(
      adapter,
      scope.targetDb,
      scope.targetMaster,
      target.parsed.schema !== undefined,
      scope.actualViewName,
      target.rawUnquotedView,
      scope.viewName,
      input.replace,
      input.ifNotExists,
    );

    const tempKeyword = input.temporary ? "TEMP " : "";
    const sql = `CREATE ${tempKeyword}VIEW ${input.ifNotExists && !input.replace ? "IF NOT EXISTS " : ""}${existence.viewName} AS ${input.selectQuery}`;
    const qualifiedTarget = scope.schemaPrefix
      ? existence.viewName
      : input.temporary
        ? `"temp".${existence.viewName}`
        : `"main".${existence.viewName}`;

    await executeCreateOrReplaceView(
      adapter,
      sql,
      scope.targetDb,
      scope.targetMaster,
      existence.actualViewName,
      qualifiedTarget,
      input.replace,
      existence.viewExisted,
    );

    return {
      success: true,
      message: existence.viewExisted
        ? `View '${target.effectiveViewInput}' already exists (no changes made)`
        : `View '${target.effectiveViewInput}' created`,
      sql,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Create a view
 */
export function createCreateViewTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_create_view",
    description: "Create a view based on a SELECT query.",
    group: "schema",
    inputSchema: CreateViewSchema,
    outputSchema: CreateTableOutputSchema,
    requiredScopes: ["admin"],
    annotations: idempotent("Create View"),
    handler: (params: unknown, context: RequestContext) =>
      handleCreateView(adapter, params, context),
  };
}

