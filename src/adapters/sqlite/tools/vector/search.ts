import { buildWhereClause } from "../../../../utils/where-clause.js";
import {
  cosineSimilarity,
  euclideanDistance,
  dotProduct,
  parseVector,
} from "./helpers.js";
import { validateDimensions } from "./storage.js";
/**
 * Vector Search Tool Implementations
 *
 * Similarity search and vector retrieval by ID.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { sanitizeIdentifier, quoteSingleIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  VectorSearchOutputSchema,
  VectorGetOutputSchema,
} from "../../schemas/vector.js";
import { VectorSearchSchema, VectorGetSchema } from "../../schemas/vector.js";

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
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      try {
        const input = VectorSearchSchema.parse(params);

        if (input.queryVector.length === 0) {
          throw new ValidationError(
            "queryVector is required and must be a non-empty array of numbers",
          );
        }

        // Validate and quote identifiers
        const table = sanitizeIdentifier(input.table);
        const vectorColumn = quoteSingleIdentifier(input.vectorColumn);

        // Validate dimensions against table schema
        let expectedDims: number | undefined;
        try {
          const dims = await validateDimensions(
            adapter,
            input.table,
            table,
            input.vectorColumn,
          );
          expectedDims = dims.expectedDims;
        } catch {
          // Table lacks dimensions column — skip validation
        }

        if (
          expectedDims !== undefined &&
          input.queryVector.length !== expectedDims
        ) {
          throw new ValidationError(
            `Dimension mismatch: queryVector has ${input.queryVector.length} dimensions but table expects ${expectedDims}`,
            "DIMENSION_MISMATCH"
          );
        }

        if (input.metric === "cosine") {
          let isZero = true;
          for (const val of input.queryVector) {
            if (val !== 0) {
              isZero = false;
              break;
            }
          }
          if (isZero) {
            throw new ValidationError(
              "Cannot perform cosine search with a zero query vector",
              "ZERO_VECTOR"
            );
          }
        }

        // Build select clause
        // Determine if vector column should be included in final results
        // Exclude by default to prevent massive payload bloat, unless explicitly requested

        let selectCols = "*";
        if (input.returnColumns && input.returnColumns.length > 0) {
          const quotedCols = input.returnColumns.map((c) =>
            quoteSingleIdentifier(c),
          );
          selectCols = quotedCols.join(", ");
        }

        const vectorAlias = `__mcp_vec_${Math.random().toString(36).slice(2)}`;
        // Always fetch vector column for similarity calculation, but may remove from results
        let sql = `SELECT ${selectCols}, CASE WHEN json_valid(${vectorColumn}, 9) THEN json(${vectorColumn}) ELSE ${vectorColumn} END as ${vectorAlias} FROM ${table}`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        // Calculate similarities in JavaScript
        const queryVector = input.queryVector;
        let skipped = 0;
        const scored: (Record<string, unknown> & { _similarity: number })[] =
          [];
        const rows = result.rows ?? [];

        // Validate metric and select scoring function before the loop
        let scoreFn: (v1: number[], v2: number[]) => number;
        switch (input.metric) {
          case "euclidean":
            scoreFn = (v1, v2) => 1 / (1 + euclideanDistance(v1, v2));
            break;
          case "dot":
            scoreFn = dotProduct;
            break;
          case "cosine":
            scoreFn = cosineSimilarity;
            break;
          default:
            throw new ValidationError(
              `Invalid metric '${String(input.metric)}'. Valid values: cosine, euclidean, dot`,
              "VALIDATION_ERROR"
            );
        }

        for (let i = 0; i < rows.length; i++) {
          // Yield event loop every 500 rows to prevent blocking
          if (i > 0 && i % 500 === 0) {
            await new Promise((resolve) => setTimeout(resolve, 0));
          }

          const row = rows[i];
          if (!row) continue;
          try {
            const rawVector = row[vectorAlias];
            const storedVector = parseVector(rawVector);
            const score = scoreFn(queryVector, storedVector);
            if (!Number.isFinite(score)) {
              throw new Error("Score is not finite");
            }

            scored.push({
              ...row,
              _similarity: Math.round(score * 10000) / 10000,
            });
          } catch {
            skipped++;
          }
        }

        // Sort by similarity (descending) and limit
        scored.sort((a, b) => b._similarity - a._similarity);
        const limited = scored.slice(0, input.limit);

        // Apply returnColumns filtering (payload optimization)
        // If returnColumns specified, only include those columns plus _similarity
        const results = limited.map((row) => {
          // Cast row for proper indexing since it's a spread of result row + _similarity
          const rowData = row;
          if (input.returnColumns && input.returnColumns.length > 0) {
            // Build filtered result with only requested columns
            const filtered: Record<string, unknown> = {};
            for (const col of input.returnColumns) {
              const expectedCol = col.includes(".") ? (col.split(".").pop() || col) : col;
              const colKey = Object.keys(rowData).find(k => k.toLowerCase() === expectedCol.toLowerCase());
              if (colKey) {
                // If this is the vector column, return the parsed array instead of the raw string
                const expectedVectorCol = input.vectorColumn.includes(".") ? (input.vectorColumn.split(".").pop() || input.vectorColumn) : input.vectorColumn;
                if (expectedCol.toLowerCase() === expectedVectorCol.toLowerCase() && rowData[vectorAlias] !== undefined) {
                  filtered[colKey] = parseVector(rowData[vectorAlias]);
                } else {
                  filtered[colKey] = rowData[colKey];
                }
              }
            }
            filtered["_similarity"] = row._similarity;
            return filtered;
          }
          // No returnColumns specified: include all except vector column (for cleaner output)
          const cleanRow = { ...rowData };
          // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
          delete cleanRow[vectorAlias];
          const expectedVectorCol = input.vectorColumn.includes(".") ? (input.vectorColumn.split(".").pop() || input.vectorColumn) : input.vectorColumn;
          const vectorKey = Object.keys(cleanRow).find(k => k.toLowerCase() === expectedVectorCol.toLowerCase());
          // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
          if (vectorKey) delete cleanRow[vectorKey];
          return cleanRow;
        });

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
        return formatHandlerError(error);
      }
    },
  };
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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = VectorGetSchema.parse(params);
        //       const queryParams: unknown[] = [];

        // Validate and quote identifiers
        const table = sanitizeIdentifier(input.table);
        const idColumn = quoteSingleIdentifier(input.idColumn);
        const vectorColumn = quoteSingleIdentifier(input.vectorColumn);

        const vectorAlias = `__mcp_vec_${Math.random().toString(36).slice(2)}`;
        const sql = `SELECT *, CASE WHEN json_valid(${vectorColumn}, 9) THEN json(${vectorColumn}) ELSE ${vectorColumn} END as ${vectorAlias} FROM ${table} WHERE ${idColumn} = ? LIMIT 1`;

        const result = await adapter.executeReadQuery(sql, [input.id]);

        if (!result.rows || result.rows.length === 0) {
          throw new ResourceNotFoundError("Vector not found", "VECTOR_NOT_FOUND", { resourceType: "vector", resourceName: String(input.id) });
        }

        const row = result.rows[0];
        if (!row) {
          throw new ResourceNotFoundError("Vector not found", "VECTOR_NOT_FOUND", { resourceType: "vector", resourceName: String(input.id) });
        }

        const rawVector = row[vectorAlias];
        if (rawVector === undefined || rawVector === null) {
          const availableCols = Object.keys(row).filter(k => k !== vectorAlias).join(", ");
          throw new ValidationError(
            `Column '${input.vectorColumn}' not found or contains NULL. Available columns: ${availableCols}`
          );
        }
        const vectorData = parseVector(rawVector);

        const metadata = { ...row };
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete metadata[vectorAlias];
        const expectedVectorCol = input.vectorColumn.includes(".") ? (input.vectorColumn.split(".").pop() || input.vectorColumn) : input.vectorColumn;
        const vectorKey = Object.keys(metadata).find(k => k.toLowerCase() === expectedVectorCol.toLowerCase());
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        if (vectorKey) delete metadata[vectorKey];

        return {
          success: true,
          id: input.id,
          dimensions: vectorData.length,
          vector: vectorData,
          metadata,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
