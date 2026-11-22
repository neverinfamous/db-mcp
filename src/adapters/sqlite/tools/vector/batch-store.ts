/**
 * Vector Batch Store Tool Implementation
 *
 * Store multiple vectors in a batch operation.
 */

import {
  resolveVectorTableTarget,
  resolveVectorColumn,
  resolveVectorDatabaseNotFound,
  verifyVectorColumnsExist,
} from "./table-resolution.js";
import { validateDimensions } from "./dimensions.js";
import {
  tryResolveSwappedAttachedStoreTarget,
  normalizeVectorStoreId,
  resolveStoreDimensionsAndColumns,
} from "./store-resolution.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { normalizeBindValue } from "../core/bind-values.js";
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

interface NormalizedBatchGroup {
  quotedCols: string[];
  rows: {
    id: string | number;
    useIntCast: boolean;
    vectorJson: string;
    dims: number;
    metaVals: unknown[];
  }[];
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
    handler: async (params: unknown, context: RequestContext) => {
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

        let resolvedTable = await resolveVectorTableTarget(
          adapter,
          input.table,
          isCodeMode,
        );
        let table = resolvedTable.safeTable;
        let idColumn = await resolveVectorColumn(
          adapter,
          resolvedTable,
          input.idColumn,
        );
        let vectorColumn = await resolveVectorColumn(
          adapter,
          resolvedTable,
          input.vectorColumn,
        );
        let rawIdCol = unquoteIdentifier(idColumn);
        let rawVectorCol = unquoteIdentifier(vectorColumn);

        if (rawIdCol.toLowerCase() === rawVectorCol.toLowerCase()) {
          throw new ValidationError(
            "idColumn and vectorColumn cannot refer to the same column",
            "INVALID_IDENTIFIER",
          );
        }

        if (input.items.length === 0) {
          const checkEmptyTarget = async (): Promise<void> => {
            await adapter.executeReadQuery(`SELECT 1 FROM ${table} LIMIT 0`, []);
            await verifyVectorColumnsExist(adapter, resolvedTable, [
              { rawCol: rawIdCol, allowRowid: true },
              { rawCol: rawVectorCol },
            ]);
          };
          try {
            await checkEmptyTarget();
          } catch (emptyErr: unknown) {
            if (isCodeMode) {
              const emptyDims = await validateDimensions(
                adapter,
                input.table,
                table,
                rawVectorCol,
                rawIdCol,
              );
              if (
                emptyDims.tableExists &&
                !emptyDims.idColExists &&
                emptyDims.vecColExists &&
                emptyDims.hasStandardVectorCol &&
                rawIdCol.toLowerCase() === "id" &&
                rawVectorCol.toLowerCase() !== "vector"
              ) {
                idColumn = vectorColumn;
                rawIdCol = rawVectorCol;
                vectorColumn = quoteSingleIdentifier("vector");
                rawVectorCol = "vector";
                await checkEmptyTarget();
              } else {
                const swapped = await tryResolveSwappedAttachedStoreTarget(
                  adapter,
                  resolvedTable,
                  rawIdCol,
                  rawVectorCol,
                );
                if (swapped) {
                  resolvedTable = swapped.resolvedTable;
                  table = resolvedTable.safeTable;
                  idColumn = swapped.idColumn;
                  vectorColumn = swapped.vectorColumn;
                  rawIdCol = swapped.rawIdCol;
                  rawVectorCol = swapped.rawVectorCol;
                  if (rawIdCol.toLowerCase() === rawVectorCol.toLowerCase()) {
                    throw new ValidationError(
                      "idColumn and vectorColumn cannot refer to the same column",
                      "INVALID_IDENTIFIER",
                    );
                  }
                  await checkEmptyTarget();
                } else if (emptyErr instanceof ResourceNotFoundError) {
                  throw emptyErr;
                } else {
                  throw new ResourceNotFoundError(
                    `Table '${input.table}' does not exist`,
                    "TABLE_NOT_FOUND",
                    { resourceType: "table", resourceName: input.table },
                  );
                }
              }
            } else if (emptyErr instanceof ResourceNotFoundError) {
              throw emptyErr;
            } else {
              throw new ResourceNotFoundError(
                `Table '${input.table}' does not exist`,
                "TABLE_NOT_FOUND",
                { resourceType: "table", resourceName: input.table },
              );
            }
          }
          return { success: true, stored: 0, message: "No items provided" };
        }

        const resolved = await resolveStoreDimensionsAndColumns(
          adapter,
          input.table,
          {
            resolvedTable,
            table,
            idColumn,
            vectorColumn,
            rawIdCol,
            rawVectorCol,
          },
          isCodeMode,
        );
        resolvedTable = resolved.resolvedTable;
        table = resolved.table;
        idColumn = resolved.idColumn;
        vectorColumn = resolved.vectorColumn;
        rawIdCol = resolved.rawIdCol;
        rawVectorCol = resolved.rawVectorCol;
        const { hasDimsColumn, hasAnyDimsColumn, idColType } = resolved;
        const expectedDims =
          resolved.expectedDims ?? input.items[0]?.vector.length;

        if (expectedDims !== undefined) {
          for (let i = 0; i < input.items.length; i++) {
            const item = input.items[i];
            if (item && item.vector.length !== expectedDims) {
              throw new ValidationError(
                `Dimension mismatch at item[${i}]: vector has ${item.vector.length} dimensions but table expects ${expectedDims}`,
                "DIMENSION_MISMATCH",
              );
            }
          }
        }

        let stored = 0;
        const coreCols = new Set([
          ...(hasAnyDimsColumn ? ["dimensions"] : []),
          "rowid",
          "_rowid_",
          "oid",
          rawIdCol.toLowerCase(),
          rawVectorCol.toLowerCase(),
        ]);

        const groups: NormalizedBatchGroup[] = [];
        const groupIndexByKey = new Map<string, number>();
        const lastGroupIndexById = new Map<string, number>();
        const resolvedMetaColCache = new Map<string, string>();
        for (const item of input.items) {
          if (typeof item.id === "number" && !Number.isFinite(item.id)) {
            throw new ValidationError(
              "id must be a finite number",
              "VALIDATION_ERROR",
            );
          }

          const metadataEntries = item.metadata
            ? Object.entries(item.metadata).filter(([, v]) => v !== undefined)
            : [];
          const seenMetaCols = new Set<string>();
          const parsedMeta: {
            lowerKey: string;
            quotedKey: string;
            bindVal: unknown;
          }[] = [];

          for (const [key, rawVal] of metadataEntries) {
            let quotedKey = resolvedMetaColCache.get(key);
            if (quotedKey === undefined) {
              quotedKey = await resolveVectorColumn(adapter, resolvedTable, key);
              resolvedMetaColCache.set(key, quotedKey);
            }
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

            parsedMeta.push({
              lowerKey,
              quotedKey,
              bindVal: normalizeBindValue(rawVal),
            });
          }

          parsedMeta.sort((a, b) => a.lowerKey.localeCompare(b.lowerKey));
          const groupKey = JSON.stringify(parsedMeta.map((m) => m.lowerKey));
          const { bindId, useIntCast } = normalizeVectorStoreId(
            item.id,
            idColType,
            isCodeMode,
          );
          const idKey = String(bindId);
          const minGroupIdx = lastGroupIndexById.get(idKey) ?? 0;
          const existingIdx = groupIndexByKey.get(groupKey);
          let targetIdx: number;
          if (existingIdx !== undefined && existingIdx >= minGroupIdx) {
            targetIdx = existingIdx;
          } else {
            targetIdx = groups.length;
            groups.push({
              quotedCols: parsedMeta.map((m) => m.quotedKey),
              rows: [],
            });
            groupIndexByKey.set(groupKey, targetIdx);
          }
          lastGroupIndexById.set(idKey, targetIdx);
          groups[targetIdx]?.rows.push({
            id: bindId,
            useIntCast,
            vectorJson: JSON.stringify(item.vector),
            dims: item.vector.length,
            metaVals: parsedMeta.map((m) => m.bindVal),
          });
        }

        if (resolvedMetaColCache.size > 0) {
          await verifyVectorColumnsExist(
            adapter,
            resolvedTable,
            Array.from(resolvedMetaColCache.values(), (qCol) => ({
              rawCol: unquoteIdentifier(qCol),
            })),
          );
        }

        const isTxnSupported = adapter.getCapabilities().transactions;
        let inTxn = false;
        if (isTxnSupported) {
          try {
            await adapter.executeWriteQuery("BEGIN IMMEDIATE;");
            inTxn = true;
          } catch {
            // Already in a transaction, or BEGIN not supported
          }
        }

        try {
          for (const group of groups) {
            const { quotedCols, rows } = group;
            const metadataCols =
              quotedCols.length > 0 ? ", " + quotedCols.join(", ") : "";
            const metadataUpdates =
              quotedCols.length > 0
                ? ", " +
                  quotedCols.map((qCol) => `${qCol} = excluded.${qCol}`).join(", ")
                : "";

            const colsPerRow = (hasDimsColumn ? 3 : 2) + quotedCols.length;
            const maxRowsPerChunk = Math.max(1, Math.floor(900 / colsPerRow));
            const restPlaceholders = Array.from(
              { length: colsPerRow - 1 },
              () => "?",
            ).join(", ");

            for (let offset = 0; offset < rows.length; offset += maxRowsPerChunk) {
              const chunk = rows.slice(offset, offset + maxRowsPerChunk);
              const placeholders = chunk
                .map(
                  (r) =>
                    `(${r.useIntCast ? "CAST(? AS INTEGER)" : "?"}, ${restPlaceholders})`,
                )
                .join(", ");
              const chunkParams: unknown[] = [];

              for (const row of chunk) {
                chunkParams.push(row.id, row.vectorJson);
                if (hasDimsColumn) {
                  chunkParams.push(row.dims);
                }
                chunkParams.push(...row.metaVals);
              }

              const sql = hasDimsColumn
                ? `INSERT INTO ${table} (${idColumn}, ${vectorColumn}, dimensions${metadataCols}) VALUES ${placeholders} ON CONFLICT(${idColumn}) DO UPDATE SET ${vectorColumn} = excluded.${vectorColumn}, dimensions = excluded.dimensions${metadataUpdates}`
                : `INSERT INTO ${table} (${idColumn}, ${vectorColumn}${metadataCols}) VALUES ${placeholders} ON CONFLICT(${idColumn}) DO UPDATE SET ${vectorColumn} = excluded.${vectorColumn}${metadataUpdates}`;

              try {
                await adapter.executeWriteQuery(sql, chunkParams);
              } catch (err: unknown) {
                const errMsg = err instanceof Error ? err.message : String(err);
                if (
                  errMsg.includes(
                    "ON CONFLICT clause does not match any PRIMARY KEY or UNIQUE constraint",
                  )
                ) {
                  await verifyVectorColumnsExist(adapter, resolvedTable, [
                    { rawCol: rawIdCol, allowRowid: true },
                    { rawCol: rawVectorCol },
                  ]);
                  const fallbackMetaSet =
                    quotedCols.length > 0
                      ? ", " + quotedCols.map((qCol) => `${qCol} = ?`).join(", ")
                      : "";
                  const fallbackMetaVals =
                    quotedCols.length > 0
                      ? ", " + quotedCols.map(() => "?").join(", ")
                      : "";

                  for (const row of chunk) {
                    const idExpr = row.useIntCast ? "CAST(? AS INTEGER)" : "?";
                    const updateSql = hasDimsColumn
                      ? `UPDATE ${table} SET ${vectorColumn} = ?, dimensions = ?${fallbackMetaSet} WHERE ${idColumn} = ${idExpr}`
                      : `UPDATE ${table} SET ${vectorColumn} = ?${fallbackMetaSet} WHERE ${idColumn} = ${idExpr}`;
                    const insertSql = hasDimsColumn
                      ? `INSERT INTO ${table} (${idColumn}, ${vectorColumn}, dimensions${metadataCols}) VALUES (${idExpr}, ?, ?${fallbackMetaVals})`
                      : `INSERT INTO ${table} (${idColumn}, ${vectorColumn}${metadataCols}) VALUES (${idExpr}, ?${fallbackMetaVals})`;
                    const updateParams = hasDimsColumn
                      ? [row.vectorJson, row.dims, ...row.metaVals, row.id]
                      : [row.vectorJson, ...row.metaVals, row.id];
                    const updateRes = await adapter.executeWriteQuery(
                      updateSql,
                      updateParams,
                    );
                    if ((updateRes.rowsAffected ?? 0) === 0) {
                      const insertParams = hasDimsColumn
                        ? [row.id, row.vectorJson, row.dims, ...row.metaVals]
                        : [row.id, row.vectorJson, ...row.metaVals];
                      await adapter.executeWriteQuery(insertSql, insertParams);
                    }
                  }
                } else {
                  throw err;
                }
              }
              stored += chunk.length;
            }
          }

          if (inTxn) {
            await adapter.executeWriteQuery("COMMIT;");
          }
        } catch (error: unknown) {
          if (inTxn) {
            try {
              await adapter.executeWriteQuery("ROLLBACK;");
            } catch {
              // Ignore rollback errors
            }
          }
          throw error;
        }

        return {
          success: true,
          stored,
          dimensions: input.items[0]?.vector.length,
        };
      } catch (error: unknown) {
        return await resolveVectorDatabaseNotFound(
          adapter,
          explicitSchema,
          error,
        );
      }
    },
  };
}
