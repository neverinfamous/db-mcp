/**
 * ALTER TABLE Tool
 *
 * Structured ALTER TABLE operations: ADD COLUMN, RENAME COLUMN,
 * DROP COLUMN (SQLite 3.35+), and RENAME TABLE.
 * Provides validation, existence checks, and SQLite-specific constraint awareness.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { destructive } from "../../../../utils/annotations.js";
import { enrichAlterTableError } from "./column-definition-validation.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  AlterTableSchema,
  AlterTableValidationSchema,
  AlterTableCodeModeValidationSchema,
  AlterTableOutputSchema,
} from "../../schemas/schema.js";
import {
  buildAddColumnOperation,
  buildDropColumnOperation,
  buildRenameColumnOperation,
  buildRenameTableOperation,
  resolveAlterTargetWithDottedFallback,
  type AlterOperationResult,
  type AlterTableParsedInput,
} from "./alter-table-ops-helpers.js";

async function dispatchAlterOperation(
  adapter: SqliteAdapter,
  input: AlterTableParsedInput,
  isCodeMode: boolean,
): Promise<{
  opResult: AlterOperationResult;
  actualTableName: string;
}> {
  const target = await resolveAlterTargetWithDottedFallback(
    adapter,
    input,
    isCodeMode,
  );
  const actualTableName = target.actualTableName;

  switch (input.operation) {
    case "add_column":
      return {
        opResult: await buildAddColumnOperation(adapter, input, target),
        actualTableName,
      };
    case "rename_column":
      return {
        opResult: await buildRenameColumnOperation(adapter, input, target),
        actualTableName,
      };
    case "drop_column":
      return {
        opResult: await buildDropColumnOperation(adapter, input, target),
        actualTableName,
      };
    case "rename_table":
      return {
        opResult: await buildRenameTableOperation(adapter, input, target),
        actualTableName,
      };
  }
}

async function handleAlterTable(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: AlterTableParsedInput;
  try {
    // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    input = isCodeMode
      ? AlterTableCodeModeValidationSchema.parse(params)
      : AlterTableValidationSchema.parse(params);
  } catch (error: unknown) {
    return { ...formatHandlerError(error), sql: "" };
  }

  let sql = "";
  let actualTableName = input.table;
  let droppedColTarget = "";
  try {
    const dispatched = await dispatchAlterOperation(adapter, input, isCodeMode);
    actualTableName = dispatched.actualTableName;
    sql = dispatched.opResult.sql;
    droppedColTarget = dispatched.opResult.droppedColTarget ?? "";

    await adapter.executeQuery(sql);

    // Invalidate schema cache after DDL
    adapter.clearSchemaCache();

    return {
      success: true,
      message: dispatched.opResult.message,
      sql,
    };
  } catch (error: unknown) {
    return enrichAlterTableError(error, sql, actualTableName, droppedColTarget);
  }
}

export function createAlterTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_alter_table",
    description:
      "Alter a table's structure. Supports: add_column (add a new column), rename_column (rename an existing column), drop_column (remove a column, SQLite 3.35+), rename_table (rename the table). Provides validation and SQLite-specific constraint checking.",
    group: "schema",
    inputSchema: AlterTableSchema,
    outputSchema: AlterTableOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Alter Table"),
    handler: (params: unknown, context: RequestContext) =>
      handleAlterTable(adapter, params, context),
  };
}
