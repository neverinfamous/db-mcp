/**
 * Vector Delete Tool Implementation
 *
 * Delete vectors by their IDs.
 */

import {
  resolveVectorTableTarget,
  resolveVectorColumn,
  resolveVectorDatabaseNotFound,
  assertMutableVectorTarget,
  assertNotVersionedVectorTarget,
} from "./table-resolution.js";
import {
  type VectorDeleteMutableState,
  buildExpandedDeleteParams,
  tryResolveAttachedDeleteSwap,
  verifyDeleteIdColumnExists,
  tryResolveLeadingAttachedSchemaFromIds,
  tryResolveLeadingIdColFromIds,
} from "./delete-helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { destructive } from "../../../../utils/annotations.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import type { ErrorResponse } from "../../../../utils/errors/index.js";
import {
  extractDirectExplicitVectorSchema,
  extractExplicitVectorSchema,
  unwrapVectorTupleOrMapParams,
  VECTOR_DELETE_ALIASES,
  VectorDeleteSchema,
  VectorDeleteValidationSchema,
  VectorDeleteDirectValidationSchema,
  VectorDeleteOutputSchema,
} from "../../schemas/vector.js";

function buildDeleteSql(state: VectorDeleteMutableState): string {
  return state.unsafeIntStrings.length > 0
    ? `DELETE FROM ${state.table} WHERE ${state.idColumn} IN (SELECT value FROM json_each(?) UNION ALL SELECT CAST(value AS INTEGER) FROM json_each(?))`
    : `DELETE FROM ${state.table} WHERE ${state.idColumn} IN (SELECT value FROM json_each(?))`;
}

async function verifyIdColumnIfStringMatchesName(
  adapter: SqliteAdapter,
  state: VectorDeleteMutableState,
): Promise<void> {
  if (
    state.expandedIds.some(
      (v) =>
        typeof v === "string" &&
        v.toLowerCase() === state.rawIdCol.toLowerCase(),
    )
  ) {
    await verifyDeleteIdColumnExists(adapter, state);
  }
}

async function assertSafeVectorDeleteTarget(
  adapter: SqliteAdapter,
  resolvedTable: { schema?: string; table: string },
  displayTable: string,
): Promise<void> {
  await assertMutableVectorTarget(adapter, resolvedTable, displayTable);
  await assertNotVersionedVectorTarget(
    adapter,
    resolvedTable,
    displayTable,
    "delete",
  );
}

async function executeEmptyIdsPreflight(
  adapter: SqliteAdapter,
  state: VectorDeleteMutableState,
  displayTable: string,
  isCodeMode: boolean,
): Promise<void> {
  try {
    await adapter.executeReadQuery(
      `SELECT ${state.idColumn} FROM ${state.table} LIMIT 0`,
      [],
    );
    await verifyDeleteIdColumnExists(adapter, state);
  } catch (error: unknown) {
    if (!isCodeMode || !(await tryResolveAttachedDeleteSwap(adapter, state))) {
      throw error;
    }
    await assertSafeVectorDeleteTarget(adapter, state.resolvedTable, displayTable);
    await adapter.executeReadQuery(
      `SELECT ${state.idColumn} FROM ${state.table} LIMIT 0`,
      [],
    );
    await verifyDeleteIdColumnExists(adapter, state);
  }
}

async function executeDeleteWithRecovery(
  adapter: SqliteAdapter,
  state: VectorDeleteMutableState,
  displayTable: string,
  isCodeMode: boolean,
): Promise<number | undefined> {
  let result;
  try {
    await verifyIdColumnIfStringMatchesName(adapter, state);
    result = await adapter.executeWriteQuery(
      buildDeleteSql(state),
      state.sqlParams,
    );
  } catch (error: unknown) {
    const swapped = isCodeMode && (await tryResolveAttachedDeleteSwap(adapter, state));
    if (swapped) {
      await assertSafeVectorDeleteTarget(adapter, state.resolvedTable, displayTable);
    }
    const recovered =
      swapped || (isCodeMode && (await tryResolveLeadingIdColFromIds(adapter, state)));
    if (!recovered) throw error;
    await verifyIdColumnIfStringMatchesName(adapter, state);
    result = await adapter.executeWriteQuery(
      buildDeleteSql(state),
      state.sqlParams,
    );
  }

  if (result.rowsAffected !== 0) {
    return result.rowsAffected;
  }

  try {
    await verifyDeleteIdColumnExists(adapter, state);
    if (isCodeMode && (await tryResolveLeadingIdColFromIds(adapter, state))) {
      result = await adapter.executeWriteQuery(
        buildDeleteSql(state),
        state.sqlParams,
      );
    }
  } catch (error: unknown) {
    const swapped = isCodeMode && (await tryResolveAttachedDeleteSwap(adapter, state));
    if (swapped) {
      await assertSafeVectorDeleteTarget(adapter, state.resolvedTable, displayTable);
    }
    const recovered =
      swapped || (isCodeMode && (await tryResolveLeadingIdColFromIds(adapter, state)));
    if (!recovered) throw error;
    await verifyDeleteIdColumnExists(adapter, state);
    result = await adapter.executeWriteQuery(
      buildDeleteSql(state),
      state.sqlParams,
    );
    if (result.rowsAffected === 0) {
      await verifyDeleteIdColumnExists(adapter, state);
    }
  }

  return result.rowsAffected;
}

async function handleVectorDelete(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  let explicitSchema: string | undefined;
  try {
    const isCodeMode = context.isCodeMode === true;
    explicitSchema = isCodeMode
      ? extractExplicitVectorSchema(
          params,
          (p) => unwrapVectorTupleOrMapParams(p, "delete", "table"),
          VECTOR_DELETE_ALIASES,
          true,
        )
      : extractDirectExplicitVectorSchema(params);
    const input = (
      isCodeMode
        ? VectorDeleteValidationSchema
        : VectorDeleteDirectValidationSchema
    ).parse(params);

    const resolvedTable = await resolveVectorTableTarget(
      adapter,
      input.table,
      isCodeMode,
    );
    await assertSafeVectorDeleteTarget(adapter, resolvedTable, input.table);
    const idColumn = await resolveVectorColumn(
      adapter,
      resolvedTable,
      input.idColumn,
    );
    const { expandedIds, unsafeIntStrings, sqlParams } =
      buildExpandedDeleteParams(input.ids);
    const state: VectorDeleteMutableState = {
      resolvedTable,
      table: resolvedTable.safeTable,
      idColumn,
      rawIdCol: unquoteIdentifier(idColumn),
      activeIds: input.ids,
      expandedIds,
      unsafeIntStrings,
      sqlParams,
      resolvedSchemaFromIds: false,
      resolvedIdColFromIds: false,
    };

    if (input.ids.length === 0) {
      await executeEmptyIdsPreflight(adapter, state, input.table, isCodeMode);
      return { success: true, deleted: 0 };
    }

    // [INVARIANT] Only run Code Mode positional schema-in-ids / idColumn-in-ids
    // heuristics when invoked via Code Mode; direct MCP calls pass explicit named
    // `ids` where elements like `"main"` or `"tag"` must be matched literally first.
    if (isCodeMode && (await tryResolveLeadingAttachedSchemaFromIds(adapter, state))) {
      await assertSafeVectorDeleteTarget(adapter, state.resolvedTable, input.table);
    }

    const deleted = await executeDeleteWithRecovery(adapter, state, input.table, isCodeMode);
    return { success: true, deleted };
  } catch (error: unknown) {
    return await resolveVectorDatabaseNotFound(
      adapter,
      explicitSchema,
      error,
    );
  }
}

/**
 * Delete vectors by ID
 */
export function createVectorDeleteTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_delete",
    description: "Delete vectors by their IDs.",
    group: "vector",
    inputSchema: VectorDeleteSchema,
    outputSchema: VectorDeleteOutputSchema,
    requiredScopes: ["write"],
    annotations: destructive("Delete Vectors"),
    handler: (params: unknown, context: RequestContext) =>
      handleVectorDelete(adapter, params, context),
  };
}
