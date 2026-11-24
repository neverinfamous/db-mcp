/**
 * List and Drop View Tools
 *
 * `createListViewsTool` lives in `views-list.ts` and is re-exported here
 * for backwards-compatible imports.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { destructive } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  DropViewOutputSchema,
  DropViewSchema,
  DropViewValidationSchema,
  DropViewCodeModeValidationSchema,
} from "../../schemas/schema.js";
import { validateTargetIdentifier } from "./system-filters.js";
import {
  getMasterTableForSchema,
  getAttachedDatabaseNames,
  resolveDottedViewInMaster,
  resolveViewTarget,
} from "./view-helpers.js";
import {
  findDependentViewCandidates,
  probeBrokenViews,
} from "./view-dependents.js";
import {
  assertDropViewSchemaAndNameSafe,
  checkMissingViewTableCollision,
  lookupDropViewExistence,
  throwTableCollisionError,
  validateDropViewInputs,
} from "./views-drop-helpers.js";

export { createListViewsTool } from "./views-list.js";
export {
  getMasterTableForSchema,
  getAttachedDatabaseNames,
  resolveDottedViewInMaster,
  resolveViewTarget,
};

async function handleMissingDropViewResponse(
  adapter: SqliteAdapter,
  target: Awaited<ReturnType<typeof resolveViewTarget>>,
  lookup: Awaited<ReturnType<typeof lookupDropViewExistence>>,
  ifExists: boolean,
): Promise<unknown> {
  const tableExists = await checkMissingViewTableCollision(
    adapter,
    target.parsed.schema ?? null,
    target.parsed.schema !== undefined,
    target.normalizedExplicitSchema,
    lookup.actualViewName,
    target.rawUnquotedView,
    target.dbNames,
    lookup.outerQuotedSchemaTarget,
  );
  if (tableExists) {
    throwTableCollisionError(target.effectiveViewInput);
  }
  if (ifExists) {
    return {
      success: true,
      message: `View '${target.effectiveViewInput}' did not exist (no action taken)`,
    };
  }
  return formatHandlerError(
    new ResourceNotFoundError(
      `View '${target.effectiveViewInput}' does not exist`,
      "VIEW_NOT_FOUND",
      {
        suggestion:
          "View not found. Run sqlite_list_views to see available views.",
        resourceType: "view",
        resourceName: target.effectiveViewInput,
      },
    ),
  );
}

async function handleDropView(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  try {
    // [INVARIANT] Gate Code Mode positional/container/swapping/snake_case/coercion
    // heuristics behind context.isCodeMode === true so direct MCP calls validate literally.
    const input = isCodeMode
      ? DropViewCodeModeValidationSchema.parse(params)
      : DropViewValidationSchema.parse(params);

    try {
      validateTargetIdentifier(input.viewName, "View");
    } catch (err: unknown) {
      const truncatedName =
        input.viewName.substring(0, 50) +
        (input.viewName.length > 50 ? "..." : "");
      return formatHandlerError(
        new ValidationError(
          `Invalid view name '${truncatedName}': ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }

    const target = await resolveViewTarget(
      adapter,
      input.viewName,
      input.schema,
      { checkLiteralOnConflict: true, viewOnly: true, isCodeMode },
    );
    validateDropViewInputs(input.viewName, target.effectiveViewInput, input.schema);
    await assertDropViewSchemaAndNameSafe(
      adapter,
      target.effectiveViewInput,
      target.rawUnquotedView,
      target.parsed.table,
      target.normalizedExplicitSchema,
      target.parsed.schema ?? null,
      target.dbNames,
      target.dbNamesLower,
    );

    const lookup = await lookupDropViewExistence(
      adapter,
      target.effectiveViewInput,
      target.rawUnquotedView,
      target.normalizedExplicitSchema,
      input.schema,
      target.parsed,
      target.viewName,
      target.dbNames,
    );

    if (!lookup.viewExists) {
      return await handleMissingDropViewResponse(adapter, target, lookup, input.ifExists);
    }

    const dropTarget = lookup.resolvedSchema
      ? `${quoteSingleIdentifier(lookup.resolvedSchema)}.${quoteSingleIdentifier(lookup.actualViewName)}`
      : lookup.viewName;
    const sql = `DROP VIEW ${input.ifExists ? "IF EXISTS " : ""}${dropTarget}`;
    const candidates = await findDependentViewCandidates(
      adapter,
      target.dbNames,
      lookup.resolvedSchema,
      lookup.actualViewName,
    );

    await adapter.executeQuery(sql);

    const brokenDependents = await probeBrokenViews(adapter, candidates);
    return {
      success: true,
      message: `View '${target.effectiveViewInput}' dropped`,
      ...(brokenDependents.length > 0 && {
        warning: `Dependent view(s) now broken: ${brokenDependents.join(", ")}. Drop or recreate them; broken views make later ALTER TABLE fail.`,
        brokenDependents,
      }),
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Drop a view
 */
export function createDropViewTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_drop_view",
    description: "Drop (delete) a view from the database.",
    group: "schema",
    inputSchema: DropViewSchema,
    outputSchema: DropViewOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Drop View"),
    handler: (params: unknown, context: RequestContext) =>
      handleDropView(adapter, params, context),
  };
}
