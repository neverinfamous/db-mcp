/**
 * Vector Batch Store Tool Implementation
 *
 * Store multiple vectors in a batch operation.
 */

import {
  resolveVectorTableTarget,
  resolveVectorColumn,
  resolveVectorDatabaseNotFound,
  assertMutableVectorTarget,
  assertNotVersionedVectorTarget,
} from "./table-resolution.js";
import { resolveStoreDimensionsAndColumns } from "./store-resolution.js";
import {
  verifyEmptyBatchTarget,
  groupBatchStoreItems,
  writeBatchGroupsTransactional,
} from "./batch-store-helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { unquoteIdentifier } from "../../../../utils/index.js";
import {
  type ErrorResponse,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  extractDirectExplicitVectorSchema,
  extractExplicitVectorSchema,
  unwrapVectorTupleOrMapParams,
  VECTOR_BATCH_STORE_ALIASES,
  VectorBatchStoreSchema,
  VectorBatchStoreValidationSchema,
  VectorBatchStoreDirectValidationSchema,
  VectorBatchStoreOutputSchema,
} from "../../schemas/vector.js";

async function resolveInitialBatchStoreTarget(
  adapter: SqliteAdapter,
  tableName: string,
  idColumnParam: string,
  vectorColumnParam: string,
  isCodeMode: boolean,
): Promise<{
  resolvedTable: { safeTable: string; schema?: string; table: string };
  table: string;
  idColumn: string;
  vectorColumn: string;
  rawIdCol: string;
  rawVectorCol: string;
}> {
  const resolvedTable = await resolveVectorTableTarget(
    adapter,
    tableName,
    isCodeMode,
  );
  await assertMutableVectorTarget(adapter, resolvedTable, tableName);
  const idColumn = await resolveVectorColumn(
    adapter,
    resolvedTable,
    idColumnParam,
  );
  const vectorColumn = await resolveVectorColumn(
    adapter,
    resolvedTable,
    vectorColumnParam,
  );
  const rawIdCol = unquoteIdentifier(idColumn);
  const rawVectorCol = unquoteIdentifier(vectorColumn);

  if (rawIdCol.toLowerCase() === rawVectorCol.toLowerCase()) {
    throw new ValidationError(
      "idColumn and vectorColumn cannot refer to the same column",
      "INVALID_IDENTIFIER",
    );
  }

  return {
    resolvedTable,
    table: resolvedTable.safeTable,
    idColumn,
    vectorColumn,
    rawIdCol,
    rawVectorCol,
  };
}

function validateBatchItemDimensions(
  items: readonly { vector: number[] }[],
  expectedDims: number | undefined,
): void {
  if (expectedDims === undefined) {
    return;
  }
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item && item.vector.length !== expectedDims) {
      throw new ValidationError(
        `Dimension mismatch at item[${i}]: vector has ${item.vector.length} dimensions but table expects ${expectedDims}`,
        "DIMENSION_MISMATCH",
      );
    }
  }
}

async function executeVectorBatchStore(
  adapter: SqliteAdapter,
  input: ReturnType<typeof VectorBatchStoreValidationSchema.parse>,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const initialTarget = await resolveInitialBatchStoreTarget(
    adapter,
    input.table,
    input.idColumn,
    input.vectorColumn,
    isCodeMode,
  );
  if (input.items.length === 0) {
    await verifyEmptyBatchTarget(adapter, input.table, initialTarget, isCodeMode);
    return { success: true, stored: 0, message: "No items provided" };
  }

  const resolved = await resolveStoreDimensionsAndColumns(
    adapter,
    input.table,
    initialTarget,
    isCodeMode,
  );
  await assertMutableVectorTarget(adapter, resolved.resolvedTable, input.table);
  const expectedDims = resolved.expectedDims ?? input.items[0]?.vector.length;
  validateBatchItemDimensions(input.items, expectedDims);

  const target = {
    resolvedTable: resolved.resolvedTable,
    table: resolved.table,
    idColumn: resolved.idColumn,
    vectorColumn: resolved.vectorColumn,
    rawIdCol: resolved.rawIdCol,
    rawVectorCol: resolved.rawVectorCol,
  };
  const groups = await groupBatchStoreItems(
    adapter,
    input.items,
    target,
    resolved.hasAnyDimsColumn,
    resolved.idColType,
    isCodeMode,
  );
  await assertNotVersionedVectorTarget(
    adapter,
    target.resolvedTable,
    input.table,
    "batch-store",
  );
  const stored = await writeBatchGroupsTransactional(
    adapter,
    groups,
    target,
    resolved.hasDimsColumn,
  );

  return {
    success: true,
    stored,
    dimensions: input.items[0]?.vector.length,
  };
}

async function handleVectorBatchStore(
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
          (p) => unwrapVectorTupleOrMapParams(p, "batchStore", "table"),
          VECTOR_BATCH_STORE_ALIASES,
          true,
        )
      : extractDirectExplicitVectorSchema(params);
    const input = (
      isCodeMode
        ? VectorBatchStoreValidationSchema
        : VectorBatchStoreDirectValidationSchema
    ).parse(params);

    return await executeVectorBatchStore(adapter, input, isCodeMode);
  } catch (error: unknown) {
    return await resolveVectorDatabaseNotFound(
      adapter,
      explicitSchema,
      error,
    );
  }
}

/**
 * Batch store vectors
 */
export function createVectorBatchStoreTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_vector_batch_store",
    description: "Store multiple vectors in a batch operation.",
    group: "vector",
    inputSchema: VectorBatchStoreSchema,
    outputSchema: VectorBatchStoreOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Batch Store Vectors"),
    handler: (params: unknown, context: RequestContext) =>
      handleVectorBatchStore(adapter, params, context),
  };
}
