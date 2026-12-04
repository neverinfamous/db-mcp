/**
 * Create Trigger Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { validateTriggerPseudoRowReferences } from "./trigger-reference-validation.js";
import {
  CreateTriggerSchema,
  CreateTriggerValidationSchema,
  CreateTriggerCodeModeValidationSchema,
  CreateTriggerOutputSchema,
  type CreateTriggerInput,
} from "../../schemas/schema.js";
import {
  validateTriggerWhenClause,
  validateTriggerBody,
  resolveCreateTriggerExplicitSchema,
} from "./triggers-helpers.js";
import {
  buildCreateTriggerSql,
  checkExistingTriggerConflict,
  resolveAndValidateTriggerName,
  resolveCreateTriggerTargetTable,
  resolveCreateTriggerUpdateColumns,
} from "./triggers-create-helpers.js";

async function executeCreateTriggerPipeline(
  adapter: SqliteAdapter,
  initialInput: CreateTriggerInput,
  isCodeMode: boolean,
): Promise<{
  input: CreateTriggerInput;
  triggerExisted: boolean;
  sql: string;
}> {
  const schemaResolved = await resolveCreateTriggerExplicitSchema(
    adapter,
    initialInput,
    isCodeMode,
  );
  const input = schemaResolved.input;
  const { actualTriggerName, triggerSchema } =
    await resolveAndValidateTriggerName(
      adapter,
      input,
      schemaResolved.explicitSchema,
    );
  const target = await resolveCreateTriggerTargetTable(
    adapter,
    input,
    triggerSchema,
    schemaResolved.explicitSchema,
    isCodeMode,
  );
  const resolvedColumns = await resolveCreateTriggerUpdateColumns(
    adapter,
    input,
    target.tableRefToValidate,
    isCodeMode,
  );
  const normalizedWhenClause = validateTriggerWhenClause(input.whenClause);
  const { body, lastSignificantChar } = validateTriggerBody(input.body);

  await validateTriggerPseudoRowReferences(adapter, {
    event: input.event,
    table: target.actualTableName,
    schema: target.resolvedTableSchema,
    displayTable: input.table,
    allowImplicitRowid: target.targetType === "table" && !target.isWithoutRowid,
    sources: [
      { label: "WHEN clause", sql: normalizedWhenClause },
      { label: "trigger body", sql: body },
    ],
  });

  const triggerExisted = await checkExistingTriggerConflict(
    adapter,
    input,
    triggerSchema,
    target.schemaPrefix,
    target.resolvedTableSchema,
    actualTriggerName,
    target.actualTableName,
  );

  const sql = buildCreateTriggerSql(
    input,
    triggerSchema,
    target.resolvedTableSchema,
    actualTriggerName,
    resolvedColumns,
    target.quotedTable,
    normalizedWhenClause,
    body,
    lastSignificantChar,
  );
  await adapter.executeQuery(sql);
  return { input, triggerExisted, sql };
}

async function handleCreateTrigger(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let initialInput: CreateTriggerInput;
  try {
    // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    initialInput = isCodeMode
      ? CreateTriggerCodeModeValidationSchema.parse(params)
      : CreateTriggerValidationSchema.parse(params);
  } catch (error: unknown) {
    return { ...formatHandlerError(error), sql: "" };
  }

  try {
    const { input, triggerExisted, sql } = await executeCreateTriggerPipeline(
      adapter,
      initialInput,
      isCodeMode,
    );
    return {
      success: true,
      message: triggerExisted
        ? `Trigger '${input.name}' already exists (no changes made)`
        : `Trigger '${input.name}' created on table '${input.table}'`,
      sql,
    };
  } catch (error: unknown) {
    return { ...formatHandlerError(error), sql: "" };
  }
}

/**
 * Create a new trigger
 */
export function createCreateTriggerTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_create_trigger",
    description:
      "Create a database trigger that fires on INSERT, UPDATE, or DELETE events. Supports BEFORE/AFTER/INSTEAD OF timing, column-specific UPDATE triggers, and WHEN conditions. Use for audit trails, updated_at timestamps, FTS5 sync, and data validation.",
    group: "schema",
    inputSchema: CreateTriggerSchema,
    outputSchema: CreateTriggerOutputSchema,
    requiredScopes: ["admin"],
    annotations: write("Create Trigger"),
    handler: (params: unknown, context: RequestContext) =>
      handleCreateTrigger(adapter, params, context),
  };
}
