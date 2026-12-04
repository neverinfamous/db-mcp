/**
 * Vector Search & Get Tool Implementations
 *
 * Similarity search (`sqlite_vector_search`) and vector retrieval by ID (`sqlite_vector_get`).
 */

import {
  parseVector,
  getVectorSelectExpression,
} from "./helpers.js";
import {
  resolveVectorTableTarget,
  resolveVectorColumn,
  resolveVectorDatabaseNotFound,
} from "./storage.js";
import {
  checkColumnsExist,
  runGetLookup,
  tryApplySwappedTarget,
  tryApplyCustomGetColumns,
  type VectorGetMutableState,
} from "./get-helpers.js";
import {
  omitVectorColumns,
  createVectorSearchTool,
} from "./search-query.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  type ErrorResponse,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  extractDirectExplicitVectorSchema,
  extractExplicitVectorSchema,
  unwrapVectorTupleOrMapParams,
  VECTOR_GET_ALIASES,
  VectorGetSchema,
  VectorGetValidationSchema,
  VectorGetDirectValidationSchema,
  VectorGetOutputSchema,
} from "../../schemas/vector.js";

export { createVectorSearchTool };

type ReadQueryResult = Awaited<ReturnType<SqliteAdapter["executeReadQuery"]>>;

function isMissingExpectedGetColumns(
  firstRow: Record<string, unknown> | undefined,
  state: VectorGetMutableState,
): boolean {
  if (firstRow === undefined) return true;
  const hasVec = Object.keys(firstRow).some(
    (k) =>
      k !== state.vectorAlias &&
      k.toLowerCase() === state.rawVectorCol.toLowerCase(),
  );
  if (!hasVec) return true;

  const isRowidCol =
    ["rowid", "_rowid_", "oid"].includes(state.rawIdCol.toLowerCase()) &&
    String(state.lookupId).toLowerCase() !== state.rawIdCol.toLowerCase();
  if (isRowidCol) return false;

  return !Object.keys(firstRow).some(
    (k) =>
      k !== state.vectorAlias &&
      k.toLowerCase() === state.rawIdCol.toLowerCase(),
  );
}

async function runGetQueryWithFallback(
  adapter: SqliteAdapter,
  state: VectorGetMutableState,
  isCodeMode: boolean,
): Promise<ReadQueryResult> {
  try {
    let result = await runGetLookup(adapter, state);
    if (!isCodeMode || !isMissingExpectedGetColumns(result.rows?.[0], state)) {
      return result;
    }
    if (
      state.resolvedTable.schema === undefined &&
      (await tryApplySwappedTarget(adapter, state))
    ) {
      return await runGetLookup(adapter, state);
    }
    if (await tryApplyCustomGetColumns(adapter, state)) {
      result = await runGetLookup(adapter, state);
      if (
        (!result.rows || result.rows.length === 0) &&
        (await tryApplyCustomGetColumns(adapter, state))
      ) {
        return await runGetLookup(adapter, state);
      }
    }
    return result;
  } catch (error: unknown) {
    // [INVARIANT] Only apply positional swap / custom-column heuristics in Code Mode;
    // direct MCP calls supply explicit named fields, so missing columns must report
    // VALIDATION_ERROR / COLUMN_NOT_FOUND rather than swapping `id` into column slots.
    const recovered =
      isCodeMode &&
      ((await tryApplySwappedTarget(adapter, state)) ||
        (await tryApplyCustomGetColumns(adapter, state)));
    if (!recovered) {
      try {
        await checkColumnsExist(adapter, state);
      } catch (innerError: unknown) {
        if (
          innerError instanceof ValidationError ||
          (innerError instanceof ResourceNotFoundError &&
            innerError.code === "COLUMN_NOT_FOUND")
        ) {
          throw innerError;
        }
      }
      throw error;
    }
    try {
      const result = await runGetLookup(adapter, state);
      if (
        (!result.rows || result.rows.length === 0) &&
        (await tryApplyCustomGetColumns(adapter, state))
      ) {
        return await runGetLookup(adapter, state);
      }
      return result;
    } catch (retryError: unknown) {
      try {
        await checkColumnsExist(adapter, state);
      } catch (innerError: unknown) {
        if (
          innerError instanceof ValidationError ||
          (innerError instanceof ResourceNotFoundError &&
            innerError.code === "COLUMN_NOT_FOUND")
        ) {
          throw innerError;
        }
      }
      throw retryError;
    }
  }
}

async function recoverGetUnsafeIntRow(
  adapter: SqliteAdapter,
  row: Record<string, unknown>,
  state: VectorGetMutableState,
): Promise<Record<string, unknown>> {
  const unsafeIntCols = Object.entries(row)
    .filter(
      ([k, v]) =>
        k !== state.vectorAlias &&
        k.toLowerCase() !== state.rawVectorCol.toLowerCase() &&
        typeof v === "number" &&
        Number.isInteger(v) &&
        !Number.isSafeInteger(v),
    )
    .map(([k]) => k);
  if (unsafeIntCols.length === 0) return row;

  try {
    const selectTextCols = unsafeIntCols
      .map(
        (col, idx) =>
          `CAST(${quoteSingleIdentifier(col)} AS TEXT) AS __mcp_u_${String(idx)}`,
      )
      .join(", ");
    const whereExpr = state.matchedByCastInt
      ? `${state.idColumn} = CAST(? AS INTEGER)`
      : `${state.idColumn} = ?`;
    const textRes = await adapter.executeReadQuery(
      `SELECT ${selectTextCols} FROM ${state.table} WHERE ${whereExpr} LIMIT 1`,
      [state.matchedParam],
    );
    const textRow = textRes.rows?.[0];
    if (!textRow) return row;

    const updated: Record<string, unknown> = { ...row };
    for (let idx = 0; idx < unsafeIntCols.length; idx++) {
      const colName = unsafeIntCols[idx];
      const textVal = textRow[`__mcp_u_${String(idx)}`];
      if (colName !== undefined && typeof textVal === "string") {
        updated[colName] = textVal;
      }
    }
    return updated;
  } catch {
    return row;
  }
}

async function prepareVectorGetState(
  adapter: SqliteAdapter,
  input: ReturnType<typeof VectorGetValidationSchema.parse>,
  isCodeMode: boolean,
): Promise<VectorGetMutableState> {
  if (typeof input.id === "number" && !Number.isFinite(input.id)) {
    throw new ValidationError("id must be a finite number", "VALIDATION_ERROR");
  }

  const resolvedTable = await resolveVectorTableTarget(
    adapter,
    input.table,
    isCodeMode,
  );
  const table = resolvedTable.safeTable;
  const idColumn = await resolveVectorColumn(
    adapter,
    resolvedTable,
    input.idColumn,
  );
  const vectorColumn = await resolveVectorColumn(
    adapter,
    resolvedTable,
    input.vectorColumn,
  );
  const rawIdCol = unquoteIdentifier(idColumn);
  const rawVectorCol = unquoteIdentifier(vectorColumn);

  if (rawIdCol.toLowerCase() === rawVectorCol.toLowerCase()) {
    throw new ValidationError(
      "idColumn and vectorColumn cannot refer to the same column",
      "INVALID_IDENTIFIER",
    );
  }

  const vectorAlias = `__mcp_vec_${Math.random().toString(36).slice(2)}`;
  return {
    resolvedTable,
    table,
    idColumn,
    vectorColumn,
    rawIdCol,
    rawVectorCol,
    vectorAlias,
    sql: `SELECT *, ${getVectorSelectExpression(vectorColumn)} as ${vectorAlias} FROM ${table} WHERE ${idColumn} = ? LIMIT 1`,
    lookupId: input.id,
    matchedParam: input.id,
    matchedByCastInt: false,
  };
}

async function executeVectorGetQuery(
  adapter: SqliteAdapter,
  state: VectorGetMutableState,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const result = await runGetQueryWithFallback(adapter, state, isCodeMode);
  const row = result.rows?.[0];
  if (!row) {
    await checkColumnsExist(adapter, state);
    throw new ResourceNotFoundError(
      "Vector not found",
      "VECTOR_NOT_FOUND",
      { resourceType: "vector", resourceName: String(state.lookupId) },
    );
  }

  const hasIdKey = Object.keys(row).some(
    (k) =>
      k !== state.vectorAlias &&
      k.toLowerCase() === state.rawIdCol.toLowerCase(),
  );
  if (
    !hasIdKey &&
    (!["rowid", "_rowid_", "oid"].includes(state.rawIdCol.toLowerCase()) ||
      String(state.lookupId).toLowerCase() === state.rawIdCol.toLowerCase())
  ) {
    await checkColumnsExist(adapter, state);
  }

  const hasVectorKey = Object.keys(row).some(
    (k) =>
      k !== state.vectorAlias &&
      k.toLowerCase() === state.rawVectorCol.toLowerCase(),
  );
  const rawVector = row[state.vectorAlias];
  if (!hasVectorKey || rawVector === undefined || rawVector === null) {
    const availableCols = Object.keys(row)
      .filter((k) => k !== state.vectorAlias)
      .join(", ");
    throw new ValidationError(
      `Column '${state.rawVectorCol}' not found or contains NULL. Available columns: ${availableCols}`,
    );
  }
  const vectorData = parseVector(rawVector);
  const rowForMetadata = await recoverGetUnsafeIntRow(adapter, row, state);
  const metadata = omitVectorColumns(
    rowForMetadata,
    state.vectorAlias,
    state.rawVectorCol,
  );

  return {
    success: true,
    id: state.lookupId,
    dimensions: vectorData.length,
    vector: vectorData,
    metadata,
  };
}

async function handleVectorGet(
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
          (p) => unwrapVectorTupleOrMapParams(p, "get", "table"),
          VECTOR_GET_ALIASES,
          true,
        )
      : extractDirectExplicitVectorSchema(params);
    const input = (
      isCodeMode ? VectorGetValidationSchema : VectorGetDirectValidationSchema
    ).parse(params);

    const state = await prepareVectorGetState(adapter, input, isCodeMode);
    return await executeVectorGetQuery(adapter, state, isCodeMode);
  } catch (error: unknown) {
    return await resolveVectorDatabaseNotFound(
      adapter,
      explicitSchema,
      error,
    );
  }
}

/**
 * Get a vector by ID
 */
export function createVectorGetTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_get",
    description: "Retrieve a vector by its ID.",
    group: "vector",
    inputSchema: VectorGetSchema,
    outputSchema: VectorGetOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Get Vector"),
    handler: (params: unknown, context: RequestContext) =>
      handleVectorGet(adapter, params, context),
  };
}
