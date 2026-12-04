/**
 * Vector Store Tool Implementation
 *
 * Store or update a single vector in the database.
 */

import {
  resolveVectorTableTarget,
  resolveVectorColumn,
  verifyVectorColumnsExist,
  resolveVectorDatabaseNotFound,
  assertMutableVectorTarget,
  assertNotVersionedVectorTarget,
} from "./table-resolution.js";
import {
  normalizeVectorStoreId,
  resolveStoreDimensionsAndColumns,
} from "./store-resolution.js";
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
import { normalizeBindValue } from "../core/bind-values.js";
import {
  extractDirectExplicitVectorSchema,
  extractExplicitVectorSchema,
  unwrapVectorTupleOrMapParams,
  VECTOR_STORE_ALIASES,
  VectorStoreSchema,
  VectorStoreValidationSchema,
  VectorStoreDirectValidationSchema,
  VectorStoreOutputSchema,
} from "../../schemas/vector.js";

interface StoreMetadataClause {
  metadataCols: string;
  metadataVals: string;
  metadataUpdates: string;
  quotedMetaCols: string[];
  metadataParams: unknown[];
}

async function buildStoreMetadataClause(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  metadata: Record<string, unknown> | undefined,
  hasAnyDimsColumn: boolean,
  rawIdCol: string,
  rawVectorCol: string,
): Promise<StoreMetadataClause> {
  const metadataEntries = metadata
    ? Object.entries(metadata).filter(([, v]) => v !== undefined)
    : [];
  if (metadataEntries.length === 0) {
    return {
      metadataCols: "",
      metadataVals: "",
      metadataUpdates: "",
      quotedMetaCols: [],
      metadataParams: [],
    };
  }

  const coreCols = new Set([
    ...(hasAnyDimsColumn ? ["dimensions"] : []),
    "rowid",
    "_rowid_",
    "oid",
    rawIdCol.toLowerCase(),
    rawVectorCol.toLowerCase(),
  ]);
  const seenMetaCols = new Set<string>();
  const quotedMetaCols: string[] = [];
  const metadataParams: unknown[] = [];

  await metadataEntries.reduce<Promise<void>>(async (prev, [key, rawVal]) => {
    await prev;
    const quotedKey = await resolveVectorColumn(adapter, resolvedTable, key);
    const lowerKey = unquoteIdentifier(quotedKey).toLowerCase();

    if (lowerKey === "_version") {
      throw new ValidationError(
        "Cannot manually update _version column in metadata. It is managed automatically by OCC triggers.",
        "INVALID_METADATA",
      );
    }
    if (coreCols.has(lowerKey)) {
      throw new ValidationError(
        `Metadata key '${key}' conflicts with core column`,
        "INVALID_METADATA",
      );
    }
    if (seenMetaCols.has(lowerKey)) {
      throw new ValidationError(
        `Duplicate metadata key '${key}' (case-insensitive conflict)`,
        "INVALID_METADATA",
      );
    }
    seenMetaCols.add(lowerKey);
    quotedMetaCols.push(quotedKey);

    if (typeof rawVal === "number" && !Number.isFinite(rawVal)) {
      throw new ValidationError(
        `Invalid numeric value for metadata key '${key}': must be a finite number`,
        "VALIDATION_ERROR",
      );
    }
    if (rawVal instanceof Date && isNaN(rawVal.getTime())) {
      throw new ValidationError(
        `Invalid date value for metadata key '${key}'`,
        "VALIDATION_ERROR",
      );
    }
    metadataParams.push(normalizeBindValue(rawVal));
  }, Promise.resolve());

  return {
    metadataCols: ", " + quotedMetaCols.join(", "),
    metadataVals: ", " + quotedMetaCols.map(() => "?").join(", "),
    metadataUpdates:
      ", " + quotedMetaCols.map((qCol) => `${qCol} = excluded.${qCol}`).join(", "),
    quotedMetaCols,
    metadataParams,
  };
}

async function executeStoreUpsert(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  idColumn: string,
  vectorColumn: string,
  rawIdCol: string,
  rawVectorCol: string,
  hasDimsColumn: boolean,
  idValExpr: string,
  bindId: string | number,
  vectorJson: string,
  vectorLength: number,
  meta: StoreMetadataClause,
): Promise<void> {
  const table = resolvedTable.safeTable;
  const sql = hasDimsColumn
    ? `INSERT INTO ${table} (${idColumn}, ${vectorColumn}, dimensions${meta.metadataCols}) VALUES (${idValExpr}, ?, ?${meta.metadataVals}) ON CONFLICT(${idColumn}) DO UPDATE SET ${vectorColumn} = excluded.${vectorColumn}, dimensions = excluded.dimensions${meta.metadataUpdates}`
    : `INSERT INTO ${table} (${idColumn}, ${vectorColumn}${meta.metadataCols}) VALUES (${idValExpr}, ?${meta.metadataVals}) ON CONFLICT(${idColumn}) DO UPDATE SET ${vectorColumn} = excluded.${vectorColumn}${meta.metadataUpdates}`;
  const sqlParams = hasDimsColumn
    ? [bindId, vectorJson, vectorLength, ...meta.metadataParams]
    : [bindId, vectorJson, ...meta.metadataParams];

  try {
    await adapter.executeWriteQuery(sql, sqlParams);
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (
      !errMsg.includes(
        "ON CONFLICT clause does not match any PRIMARY KEY or UNIQUE constraint",
      )
    ) {
      throw err;
    }
    await verifyVectorColumnsExist(adapter, resolvedTable, [
      { rawCol: rawIdCol, allowRowid: true },
      { rawCol: rawVectorCol },
    ]);
    const fallbackMetaSet =
      meta.quotedMetaCols.length > 0
        ? ", " + meta.quotedMetaCols.map((qCol) => `${qCol} = ?`).join(", ")
        : "";
    const updateSql = hasDimsColumn
      ? `UPDATE ${table} SET ${vectorColumn} = ?, dimensions = ?${fallbackMetaSet} WHERE ${idColumn} = ${idValExpr}`
      : `UPDATE ${table} SET ${vectorColumn} = ?${fallbackMetaSet} WHERE ${idColumn} = ${idValExpr}`;
    const updateParams = hasDimsColumn
      ? [vectorJson, vectorLength, ...meta.metadataParams, bindId]
      : [vectorJson, ...meta.metadataParams, bindId];
    const updateRes = await adapter.executeWriteQuery(updateSql, updateParams);
    if ((updateRes.rowsAffected ?? 0) === 0) {
      const insertSql = hasDimsColumn
        ? `INSERT INTO ${table} (${idColumn}, ${vectorColumn}, dimensions${meta.metadataCols}) VALUES (${idValExpr}, ?, ?${meta.metadataVals})`
        : `INSERT INTO ${table} (${idColumn}, ${vectorColumn}${meta.metadataCols}) VALUES (${idValExpr}, ?${meta.metadataVals})`;
      await adapter.executeWriteQuery(insertSql, sqlParams);
    }
  }
}

async function resolveVectorStoreWriteTarget(
  adapter: SqliteAdapter,
  input: ReturnType<typeof VectorStoreValidationSchema.parse>,
  isCodeMode: boolean,
): Promise<Awaited<ReturnType<typeof resolveStoreDimensionsAndColumns>>> {
  const initialTable = await resolveVectorTableTarget(
    adapter,
    input.table,
    isCodeMode,
  );
  await assertMutableVectorTarget(adapter, initialTable, input.table);
  const initialIdCol = await resolveVectorColumn(
    adapter,
    initialTable,
    input.idColumn,
  );
  const initialVecCol = await resolveVectorColumn(
    adapter,
    initialTable,
    input.vectorColumn,
  );
  const initialRawId = unquoteIdentifier(initialIdCol);
  const initialRawVec = unquoteIdentifier(initialVecCol);

  if (initialRawId.toLowerCase() === initialRawVec.toLowerCase()) {
    throw new ValidationError(
      "idColumn and vectorColumn cannot refer to the same column",
      "INVALID_IDENTIFIER",
    );
  }

  return await resolveStoreDimensionsAndColumns(
    adapter,
    input.table,
    {
      resolvedTable: initialTable,
      table: initialTable.safeTable,
      idColumn: initialIdCol,
      vectorColumn: initialVecCol,
      rawIdCol: initialRawId,
      rawVectorCol: initialRawVec,
    },
    isCodeMode,
  );
}

async function executeVectorStoreWrite(
  adapter: SqliteAdapter,
  input: ReturnType<typeof VectorStoreValidationSchema.parse>,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  if (input.vector.length === 0) {
    throw new ValidationError(
      "vector is required and must be a non-empty array of numbers",
    );
  }
  if (typeof input.id === "number" && !Number.isFinite(input.id)) {
    throw new ValidationError("id must be a finite number", "VALIDATION_ERROR");
  }

  const resolved = await resolveVectorStoreWriteTarget(
    adapter,
    input,
    isCodeMode,
  );
  await assertMutableVectorTarget(adapter, resolved.resolvedTable, input.table);
  if (
    resolved.expectedDims !== undefined &&
    input.vector.length !== resolved.expectedDims
  ) {
    throw new ValidationError(
      `Dimension mismatch: vector has ${input.vector.length} dimensions but table expects ${resolved.expectedDims}`,
      "DIMENSION_MISMATCH",
    );
  }

  const vectorJson = JSON.stringify(input.vector);
  const { bindId, useIntCast } = normalizeVectorStoreId(
    input.id,
    resolved.idColType,
    isCodeMode,
  );
  const meta = await buildStoreMetadataClause(
    adapter,
    resolved.resolvedTable,
    input.metadata,
    resolved.hasAnyDimsColumn,
    resolved.rawIdCol,
    resolved.rawVectorCol,
  );
  await assertNotVersionedVectorTarget(
    adapter,
    resolved.resolvedTable,
    input.table,
    "store",
  );

  await executeStoreUpsert(
    adapter,
    resolved.resolvedTable,
    resolved.idColumn,
    resolved.vectorColumn,
    resolved.rawIdCol,
    resolved.rawVectorCol,
    resolved.hasDimsColumn,
    useIntCast ? "CAST(? AS INTEGER)" : "?",
    bindId,
    vectorJson,
    input.vector.length,
    meta,
  );

  return {
    success: true,
    id: input.id,
    dimensions: input.vector.length,
  };
}

async function handleVectorStore(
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
          (p) => unwrapVectorTupleOrMapParams(p, "store", "table"),
          VECTOR_STORE_ALIASES,
          true,
        )
      : extractDirectExplicitVectorSchema(params);
    const input = (
      isCodeMode
        ? VectorStoreValidationSchema
        : VectorStoreDirectValidationSchema
    ).parse(params);

    return await executeVectorStoreWrite(adapter, input, isCodeMode);
  } catch (error: unknown) {
    return await resolveVectorDatabaseNotFound(
      adapter,
      explicitSchema,
      error,
    );
  }
}

/**
 * Store a vector
 */
export function createVectorStoreTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_store",
    description: "Store or update a vector in the database.",
    group: "vector",
    inputSchema: VectorStoreSchema,
    outputSchema: VectorStoreOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Store Vector"),
    handler: (params: unknown, context: RequestContext) =>
      handleVectorStore(adapter, params, context),
  };
}
