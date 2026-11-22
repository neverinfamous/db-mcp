/**
 * Vector Search Query Tool Implementation
 *
 * Similarity search (`sqlite_vector_search`) and vector column filtering helper.
 */

import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import {
  cosineSimilarity,
  euclideanDistance,
  dotProduct,
  parseVector,
  getVectorSelectExpression,
} from "./helpers.js";
import {
  validateDimensions,
  resolveVectorTableTarget,
  resolveVectorColumn,
  resolveVectorConditions,
  resolveVectorDatabaseNotFound,
  tryResolveSwappedAttachedStoreTarget,
  verifyVectorColumnsExist,
} from "./storage.js";
import {
  recoverUnsafeIntTextColumns,
  projectSearchResultRow,
} from "./get-helpers.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  extractDirectExplicitVectorSchema,
  extractExplicitVectorSchema,
  unwrapVectorTupleOrMapParams,
  VECTOR_SEARCH_ALIASES,
  VectorSearchSchema,
  VectorSearchValidationSchema,
  VectorSearchDirectValidationSchema,
  VectorSearchOutputSchema,
} from "../../schemas/vector.js";

/**
 * Return a copy of `row` without the internal vector alias column and the
 * user-facing vector column (matched case-insensitively, first match only).
 */
export function omitVectorColumns(
  row: Record<string, unknown>,
  vectorAlias: string,
  vectorColumn: string,
): Record<string, unknown> {
  const expectedVectorCol = unquoteIdentifier(vectorColumn).toLowerCase();
  const vectorKey = Object.keys(row).find(
    (k) => k !== vectorAlias && k.toLowerCase() === expectedVectorCol,
  );
  return Object.fromEntries(
    Object.entries(row).filter(([k]) => k !== vectorAlias && k !== vectorKey),
  );
}

/**
 * Vector similarity search
 */
export function createVectorSearchTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vector_search",
    description:
      "Find similar vectors using cosine, euclidean, or dot product similarity.",
    group: "vector",
    inputSchema: VectorSearchSchema,
    outputSchema: VectorSearchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Vector Search"),
    handler: async (params: unknown, context: RequestContext) => {
      const queryParams: unknown[] = [];
      let explicitSchema: string | undefined;
      try {
        const isCodeMode = context.isCodeMode === true;
        explicitSchema = isCodeMode
          ? extractExplicitVectorSchema(
              params,
              (p) => unwrapVectorTupleOrMapParams(p, "search", "table"),
              VECTOR_SEARCH_ALIASES,
              true,
            )
          : extractDirectExplicitVectorSchema(params);
        const input = (
          isCodeMode
            ? VectorSearchValidationSchema
            : VectorSearchDirectValidationSchema
        ).parse(params);
        if (input.queryVector.length === 0) {
          throw new ValidationError(
            "queryVector is required and must be a non-empty array of numbers",
          );
        }

        let resolvedTable = await resolveVectorTableTarget(
          adapter,
          input.table,
          isCodeMode,
        );
        let table = resolvedTable.safeTable;
        let vectorColumn = await resolveVectorColumn(
          adapter,
          resolvedTable,
          input.vectorColumn,
        );
        let rawVectorCol = unquoteIdentifier(vectorColumn);

        let expectedDims: number | undefined;
        let tableExists = false;
        let vecColExists = true;
        try {
          let dims = await validateDimensions(adapter, input.table, table, rawVectorCol);
          if (isCodeMode && (!dims.tableExists || !dims.vecColExists)) {
            const swapped = await tryResolveSwappedAttachedStoreTarget(
              adapter,
              resolvedTable,
              "id",
              rawVectorCol,
              true,
              false,
            );
            if (swapped) {
              resolvedTable = swapped.resolvedTable;
              table = resolvedTable.safeTable;
              vectorColumn = swapped.vectorColumn;
              rawVectorCol = swapped.rawVectorCol;
              dims = await validateDimensions(adapter, table, table, rawVectorCol);
            }
          }
          expectedDims = dims.expectedDims;
          tableExists = dims.tableExists ?? false;
          vecColExists = dims.vecColExists ?? true;
        } catch {
          // Table lacks dimensions column — skip validation
        }

        if (tableExists && !vecColExists) {
          throw new ResourceNotFoundError(
            `Column '${rawVectorCol}' not found in table '${resolvedTable.table}'`,
            "COLUMN_NOT_FOUND",
            { resourceType: "column", resourceName: rawVectorCol },
          );
        }

        if (expectedDims !== undefined && input.queryVector.length !== expectedDims) {
          throw new ValidationError(
            `Dimension mismatch: queryVector has ${input.queryVector.length} dimensions but table expects ${expectedDims}`,
            "DIMENSION_MISMATCH",
          );
        }

        if (input.metric === "cosine" && input.queryVector.every((v) => v === 0)) {
          throw new ValidationError(
            "Cannot perform cosine search with a zero query vector",
            "ZERO_VECTOR",
          );
        }

        const hasWildcardReturnCol =
          input.returnColumns?.some((c) => {
            const trimmed = unquoteIdentifier(c).trim();
            return trimmed === "*" || trimmed.endsWith(".*");
          }) ?? false;
        const effectiveReturnColumns =
          input.returnColumns && input.returnColumns.length > 0 && !hasWildcardReturnCol
            ? input.returnColumns
            : undefined;

        let selectCols = "*";
        let resolvedReturnCols: string[] | undefined;
        let explicitVectorInWildcard = false;
        if (effectiveReturnColumns) {
          resolvedReturnCols = [];
          const quotedCols: string[] = [];
          for (const c of effectiveReturnColumns) {
            const quoted = await resolveVectorColumn(adapter, resolvedTable, c);
            const bare = unquoteIdentifier(quoted);
            resolvedReturnCols.push(bare);
            quotedCols.push(
              /^(rowid|_rowid_|oid)$/i.test(bare) ? `${quoted} AS ${quoted}` : quoted,
            );
          }
          if (tableExists) {
            await verifyVectorColumnsExist(
              adapter,
              resolvedTable,
              resolvedReturnCols.map((rawCol) => ({ rawCol, allowRowid: true })),
            );
          }
          selectCols = quotedCols.join(", ");
        } else if (hasWildcardReturnCol && input.returnColumns) {
          const extraRowidCols: string[] = [];
          const nonWildcardCols: string[] = [];
          for (const c of input.returnColumns) {
            const trimmed = unquoteIdentifier(c).trim();
            if (trimmed === "*" || trimmed.endsWith(".*")) continue;
            const quoted = await resolveVectorColumn(adapter, resolvedTable, c);
            const bare = unquoteIdentifier(quoted);
            nonWildcardCols.push(bare);
            if (bare.toLowerCase() === rawVectorCol.toLowerCase()) {
              explicitVectorInWildcard = true;
            }
            if (/^(rowid|_rowid_|oid)$/i.test(bare)) {
              extraRowidCols.push(`${quoted} AS ${quoted}`);
            }
          }
          if (tableExists && nonWildcardCols.length > 0) {
            await verifyVectorColumnsExist(
              adapter,
              resolvedTable,
              nonWildcardCols.map((rawCol) => ({ rawCol, allowRowid: true })),
            );
          }
          if (extraRowidCols.length > 0) {
            selectCols = `*, ${extraRowidCols.join(", ")}`;
          }
        }

        const vectorAlias = `__mcp_vec_${Math.random().toString(36).slice(2)}`;
        const baseSelectClause = `${selectCols}, ${getVectorSelectExpression(vectorColumn)} as ${vectorAlias}`;
        let sql = `SELECT ${baseSelectClause} FROM ${table}`;
        let whereClausePart = "";
        if (input.conditions || input.whereClause) {
          const normalizedConditions = input.conditions
            ? await resolveVectorConditions(adapter, resolvedTable, input.conditions)
            : undefined;
          if (tableExists && normalizedConditions && normalizedConditions.length > 0) {
            const condColsToVerify = normalizedConditions
              .filter((cond) => !cond.isExpression)
              .map((cond) => ({
                rawCol: unquoteIdentifier(cond.column),
                allowRowid: true,
              }));
            if (condColsToVerify.length > 0) {
              await verifyVectorColumnsExist(adapter, resolvedTable, condColsToVerify);
            }
          }
          const { sql: whereSql, params: whereParams } = buildWhereClause(
            normalizedConditions,
            getWhereClause(input),
          );
          if (whereSql !== "") {
            whereClausePart = ` WHERE ${whereSql}`;
            sql += whereClausePart;
            queryParams.push(...whereParams);
          }
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        const queryVector = input.queryVector;
        let skipped = 0;
        const scored: (Record<string, unknown> & { _similarity: number; _distance?: number })[] =
          [];
        const scoredRowIndices = new WeakMap<Record<string, unknown>, number>();
        const scoredRawMetrics = new WeakMap<
          Record<string, unknown>,
          { similarity: number; distance: number }
        >();
        const rows = result.rows ?? [];

        let scoreFn: (v1: number[], v2: number[]) => { similarity: number; distance: number };
        switch (input.metric) {
          case "euclidean":
            scoreFn = (v1, v2) => {
              const dist = euclideanDistance(v1, v2);
              return { similarity: 1 / (1 + dist), distance: dist };
            };
            break;
          case "dot":
            scoreFn = (v1, v2) => {
              const sim = dotProduct(v1, v2);
              return { similarity: sim, distance: -sim };
            };
            break;
          case "cosine":
            scoreFn = (v1, v2) => {
              const sim = cosineSimilarity(v1, v2);
              return { similarity: sim, distance: Math.max(0, 1 - sim) };
            };
            break;
          default:
            throw new ValidationError(
              `Invalid metric '${String(input.metric)}'. Valid values: cosine, euclidean, dot`,
              "VALIDATION_ERROR",
            );
        }

        const round4 = (n: number): number => {
          const r = Math.round(n * 10000) / 10000;
          return !Number.isFinite(r) ? n : Object.is(r, -0) ? 0 : r;
        };

        for (let i = 0; i < rows.length; i++) {
          if (i > 0 && i % 500 === 0) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }
          const row = rows[i];
          if (!row) continue;
          try {
            const storedVector = parseVector(row[vectorAlias]);
            const { similarity, distance } = scoreFn(queryVector, storedVector);
            if (!Number.isFinite(similarity) || !Number.isFinite(distance)) {
              throw new Error("Score is not finite");
            }
            const roundedSimilarity = round4(similarity);
            const roundedDistance = round4(distance);
            if (input.minSimilarity !== undefined && roundedSimilarity < input.minSimilarity) {
              continue;
            }
            if (input.maxDistance !== undefined && roundedDistance > input.maxDistance) {
              continue;
            }
            const scoredItem = {
              ...row,
              _similarity: roundedSimilarity,
              _distance: roundedDistance,
            };
            scoredRowIndices.set(scoredItem, i);
            scoredRawMetrics.set(scoredItem, { similarity, distance });
            scored.push(scoredItem);
          } catch {
            skipped++;
          }
        }

        scored.sort((a, b) => {
          const roundedDiff =
            b._similarity - a._similarity || (a._distance ?? 0) - (b._distance ?? 0);
          if (roundedDiff !== 0) return roundedDiff;
          const rawA = scoredRawMetrics.get(a);
          const rawB = scoredRawMetrics.get(b);
          return rawA && rawB
            ? rawB.similarity - rawA.similarity || rawA.distance - rawB.distance
            : 0;
        });
        const limited = scored.slice(0, input.limit);

        await recoverUnsafeIntTextColumns(
          adapter,
          table,
          whereClausePart,
          queryParams,
          limited,
          scoredRowIndices,
          vectorAlias,
          rawVectorCol.toLowerCase(),
          baseSelectClause,
        );

        const results = limited.map((row) =>
          projectSearchResultRow(
            row,
            resolvedReturnCols,
            input.includeVector,
            explicitVectorInWildcard,
            vectorAlias,
            rawVectorCol,
          ),
        );

        const response: Record<string, unknown> = {
          success: true,
          metric: input.metric,
          count: results.length,
          rows: results,
        };
        if (skipped > 0) {
          response["skipped"] = skipped;
          response["warning"] =
            `${skipped} vector(s) skipped due to dimension mismatch or parse errors`;
        }
        return response;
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
