/**
 * Vector Store Tool Implementation
 *
 * Store or update a single vector in the database.
 */

import {
  resolveVectorTableTarget,
  resolveVectorColumn,
  verifyVectorColumnsExist,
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
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { normalizeBindValue } from "../core/bind-values.js";
import { databaseNotFoundError } from "../schema/system-filters.js";
import {
  extractExplicitVectorSchema,
  unwrapVectorTupleOrMapParams,
  VECTOR_STORE_ALIASES,
  VectorStoreSchema,
  VectorStoreValidationSchema,
  VectorStoreDirectValidationSchema,
  VectorStoreOutputSchema,
} from "../../schemas/vector.js";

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
    handler: async (params: unknown, context: RequestContext) => {
      let explicitSchema: string | undefined;
      try {
        const isCodeMode = context.isCodeMode === true;
        explicitSchema = extractExplicitVectorSchema(
          params,
          (p) => unwrapVectorTupleOrMapParams(p, "store", "table"),
          VECTOR_STORE_ALIASES,
          isCodeMode,
        );
        const input = (
          isCodeMode
            ? VectorStoreValidationSchema
            : VectorStoreDirectValidationSchema
        ).parse(params);

        if (input.vector.length === 0) {
          throw new ValidationError(
            "vector is required and must be a non-empty array of numbers",
          );
        }
        if (typeof input.id === "number" && !Number.isFinite(input.id)) {
          throw new ValidationError(
            "id must be a finite number",
            "VALIDATION_ERROR",
          );
        }

        // Validate and quote identifiers (supports literal dotted tables and quoted/qualified columns)
        const initialTable = await resolveVectorTableTarget(adapter, input.table);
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

        // Validate dimensions against table schema
        const resolved = await resolveStoreDimensionsAndColumns(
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
        const {
          resolvedTable,
          table,
          idColumn,
          vectorColumn,
          rawIdCol,
          rawVectorCol,
          hasDimsColumn,
          hasAnyDimsColumn,
          expectedDims,
          idColType,
        } = resolved;

        if (
          expectedDims !== undefined &&
          input.vector.length !== expectedDims
        ) {
          throw new ValidationError(
            `Dimension mismatch: vector has ${input.vector.length} dimensions but table expects ${expectedDims}`,
            "DIMENSION_MISMATCH",
          );
        }

        const vectorJson = JSON.stringify(input.vector);
        const { bindId, useIntCast } = normalizeVectorStoreId(
          input.id,
          idColType,
        );
        const idValExpr = useIntCast ? "CAST(? AS INTEGER)" : "?";

        let metadataCols = "";
        let metadataVals = "";
        let metadataUpdates = "";
        const quotedMetaCols: string[] = [];
        const metadataParams: unknown[] = [];

        const metadataEntries = input.metadata
          ? Object.entries(input.metadata).filter(([, v]) => v !== undefined)
          : [];
        if (metadataEntries.length > 0) {
          const coreCols = new Set([
            ...(hasAnyDimsColumn ? ["dimensions"] : []),
            "rowid",
            "_rowid_",
            "oid",
            rawIdCol.toLowerCase(),
            rawVectorCol.toLowerCase(),
          ]);
          const seenMetaCols = new Set<string>();

          for (const [key, rawVal] of metadataEntries) {
            const quotedKey = await resolveVectorColumn(
              adapter,
              resolvedTable,
              key,
            );
            const rawKey = unquoteIdentifier(quotedKey);
            const lowerKey = rawKey.toLowerCase();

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
          }

          metadataCols = ", " + quotedMetaCols.join(", ");
          metadataVals = ", " + quotedMetaCols.map(() => "?").join(", ");
          metadataUpdates =
            ", " +
            quotedMetaCols
              .map((qCol) => `${qCol} = excluded.${qCol}`)
              .join(", ");
        }

        // Use UPSERT to atomically insert or update, preserving other columns and avoiding race conditions
        const sql = hasDimsColumn
          ? `INSERT INTO ${table} (${idColumn}, ${vectorColumn}, dimensions${metadataCols}) VALUES (${idValExpr}, ?, ?${metadataVals}) ON CONFLICT(${idColumn}) DO UPDATE SET ${vectorColumn} = excluded.${vectorColumn}, dimensions = excluded.dimensions${metadataUpdates}`
          : `INSERT INTO ${table} (${idColumn}, ${vectorColumn}${metadataCols}) VALUES (${idValExpr}, ?${metadataVals}) ON CONFLICT(${idColumn}) DO UPDATE SET ${vectorColumn} = excluded.${vectorColumn}${metadataUpdates}`;

        const sqlParams = hasDimsColumn
          ? [bindId, vectorJson, input.vector.length, ...metadataParams]
          : [bindId, vectorJson, ...metadataParams];

        try {
          await adapter.executeWriteQuery(sql, sqlParams);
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
              quotedMetaCols.length > 0
                ? ", " + quotedMetaCols.map((qCol) => `${qCol} = ?`).join(", ")
                : "";
            const updateSql = hasDimsColumn
              ? `UPDATE ${table} SET ${vectorColumn} = ?, dimensions = ?${fallbackMetaSet} WHERE ${idColumn} = ${idValExpr}`
              : `UPDATE ${table} SET ${vectorColumn} = ?${fallbackMetaSet} WHERE ${idColumn} = ${idValExpr}`;
            const updateParams = hasDimsColumn
              ? [vectorJson, input.vector.length, ...metadataParams, bindId]
              : [vectorJson, ...metadataParams, bindId];
            const updateRes = await adapter.executeWriteQuery(
              updateSql,
              updateParams,
            );
            if ((updateRes.rowsAffected ?? 0) === 0) {
              const insertSql = hasDimsColumn
                ? `INSERT INTO ${table} (${idColumn}, ${vectorColumn}, dimensions${metadataCols}) VALUES (${idValExpr}, ?, ?${metadataVals})`
                : `INSERT INTO ${table} (${idColumn}, ${vectorColumn}${metadataCols}) VALUES (${idValExpr}, ?${metadataVals})`;
              await adapter.executeWriteQuery(insertSql, sqlParams);
            }
          } else {
            throw err;
          }
        }

        return {
          success: true,
          id: input.id,
          dimensions: input.vector.length,
        };
      } catch (error: unknown) {
        const formatted = formatHandlerError(error);
        if (
          explicitSchema !== undefined &&
          formatted.code === "TABLE_NOT_FOUND"
        ) {
          const targetSchema = explicitSchema;
          let dbNames = ["main", "temp"];
          try {
            const dbsResult = await adapter.executeReadQuery(
              "PRAGMA database_list",
            );
            dbNames = (dbsResult.rows ?? [])
              .map((r) => (typeof r["name"] === "string" ? r["name"] : ""))
              .filter(Boolean);
          } catch {
            // Keep default main/temp
          }
          if (
            !dbNames.some(
              (n) => n.toLowerCase() === targetSchema.toLowerCase(),
            )
          ) {
            return formatHandlerError(databaseNotFoundError(targetSchema));
          }
        }
        return formatted;
      }
    },
  };
}
