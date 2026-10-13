import { validateColumnExists, validateTableExists } from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, getErrorCode, isRowidColumnNotFound, ValidationError } from "../../../../utils/errors/index.js";
import {
  HybridSearchOutputSchema,
  HybridSearchSchema,
} from "../../schemas/text.js";
import { cosineSimilarity, euclideanDistance, dotProduct, parseVector } from "../vector/helpers.js";
import { validateDimensions } from "../vector/storage.js";
import { sanitizeFtsQuery } from "./helpers.js";
import { isJsonbSupported } from "../../json-utils.js";

/**
 * Hybrid Search combining FTS and Vector similarity via RRF
 */
export function createHybridSearchTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_hybrid_search",
    description:
      "Hybrid search combining full-text search and vector similarity using Reciprocal Rank Fusion (RRF).",
    group: "text",
    inputSchema: HybridSearchSchema,
    outputSchema: HybridSearchOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Hybrid Search"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = HybridSearchSchema.parse(params);
        const tableCheck = await validateTableExists(adapter, input.table);
        await validateColumnExists(adapter, input.table, input.vectorColumn);

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const colParsed = parseTableReference(input.vectorColumn);
        const vectorColumn = (colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase())
          ? quoteSingleIdentifier(colParsed.table)
          : quoteSingleIdentifier(unquoteIdentifier(input.vectorColumn));

        if (input.queryVector.length === 0) {
          throw new ValidationError(
            "queryVector is required and must be a non-empty array of numbers",
          );
        }

        if (input.metric === "cosine" && input.queryVector.every((v) => v === 0)) {
          throw new ValidationError(
            "queryVector cannot be a zero vector when using cosine similarity",
          );
        }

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

        let textResults: { id: number | string; rank: number }[] = [];
        try {
          let ftsTableName = table;
          let rawFtsTableName = tableCheck.table;
          if (input.ftsTable) {
            const ftsTableCheck = await validateTableExists(adapter, input.ftsTable);
            ftsTableName = ftsTableCheck.schema && ftsTableCheck.schema.toLowerCase() !== "main" && ftsTableCheck.schema.toLowerCase() !== "temp"
              ? `${quoteSingleIdentifier(ftsTableCheck.schema)}.${quoteSingleIdentifier(ftsTableCheck.table)}`
              : quoteSingleIdentifier(ftsTableCheck.table);
            rawFtsTableName = ftsTableCheck.table;
          }
          // Fetch valid columns for sanitizeFtsQuery
          let pragmaQueryValidCols = `PRAGMA table_info(${quoteSingleIdentifier(rawFtsTableName)})`;
          const parsedValidCols = parseTableReference(rawFtsTableName);
          if (parsedValidCols.schema && parsedValidCols.schema.toLowerCase() !== "main" && parsedValidCols.schema.toLowerCase() !== "temp") {
            pragmaQueryValidCols = `PRAGMA ${quoteSingleIdentifier(parsedValidCols.schema)}.table_info(${quoteSingleIdentifier(parsedValidCols.table)})`;
          }
          const colResultValidCols = await adapter.executeReadQuery(pragmaQueryValidCols, []);
          const validColumnsSearch = (colResultValidCols.rows ?? []).map((r) => String(r["name"]));

          const sanitizedQuery = sanitizeFtsQuery(input.query, validColumnsSearch);
          if (sanitizedQuery) {
            const queryEscaped = sanitizedQuery.replace(/'/g, "''");
            const ftsSql = `SELECT rowid as id, rank as score FROM ${ftsTableName} WHERE ${ftsTableName} MATCH '${queryEscaped}' ORDER BY rank LIMIT 1000`;
            const result = await adapter.executeReadQuery(ftsSql, []);
            const rows = result.rows ?? [];
            const n = rows.length;
            textResults = [];
            for (let i = 0; i < n; i++) {
              const r = rows[i];
              if (r) {
                const rawId = r["id"] ?? r["rowid"];
                textResults.push({
                  id: typeof rawId === "number" ? rawId : typeof rawId === "string" ? rawId : typeof rawId === "bigint" ? String(rawId) : Number(rawId),
                  rank: i + 1,
                });
              }
            }
          }
        } catch (err: unknown) {
          if (input.ftsTable !== undefined && input.ftsTable !== null && input.ftsTable !== "") {
            throw err;
          }
          if (getErrorCode(err) === "FTS_SYNTAX_ERROR") {
            throw err;
          }
          // FTS5 might not be available or table is not FTS, we will gracefully fallback to just vector search
        }

        const jsonValidCond = isJsonbSupported() ? `json_error_position(${vectorColumn}) = 0` : `json_valid(${vectorColumn}) = 1`;
        let vecSql = `SELECT rowid as id, CASE WHEN ${jsonValidCond} THEN json(${vectorColumn}) ELSE ${vectorColumn} END as vec FROM ${table} WHERE ${vectorColumn} IS NOT NULL LIMIT 10000`;
        let vecResult;
        try {
          vecResult = await adapter.executeReadQuery(vecSql, []);
        } catch (err: unknown) {
          const isColError = isRowidColumnNotFound(err);
          if (isColError) {
            const pragmaQuery = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
              ? `PRAGMA ${quoteSingleIdentifier(tableCheck.schema)}.table_info(${quoteSingleIdentifier(tableCheck.table)})`
              : `PRAGMA table_info(${quoteSingleIdentifier(tableCheck.table)})`;
            const tableInfo = await adapter.executeReadQuery(pragmaQuery);
            const pkCols = tableInfo.rows?.filter((r) => "pk" in r && Number(r['pk']) > 0).sort((a, b) => Number(a['pk']) - Number(b['pk'])) ?? [];
            if (pkCols.length > 0) {
              const pkExpr = pkCols.length === 1
                ? quoteSingleIdentifier(typeof pkCols[0]?.["name"] === "string" ? pkCols[0]["name"] : "")
                : `json_array(${pkCols.map(c => `quote(${quoteSingleIdentifier(typeof c["name"] === "string" ? c["name"] : "")})`).join(", ")})`;
              vecSql = `SELECT ${pkExpr} as id, CASE WHEN ${jsonValidCond} THEN json(${vectorColumn}) ELSE ${vectorColumn} END as vec FROM ${table} WHERE ${vectorColumn} IS NOT NULL LIMIT 10000`;
              vecResult = await adapter.executeReadQuery(vecSql, []);
            } else {
              vecSql = `SELECT row_number() OVER () as id, CASE WHEN ${jsonValidCond} THEN json(${vectorColumn}) ELSE ${vectorColumn} END as vec FROM ${table} WHERE ${vectorColumn} IS NOT NULL LIMIT 10000`;
              vecResult = await adapter.executeReadQuery(vecSql, []);
            }
          } else {
            throw err;
          }
        }
        const queryVector = input.queryVector;

        const vecScored: { id: number | string; score: number }[] = [];
        let skipped = 0;
        for (const row of vecResult.rows ?? []) {
          try {
            const storedVector = parseVector(row["vec"]);
            let score: number;
            switch (input.metric) {
              case "euclidean":
                score = 1 / (1 + euclideanDistance(queryVector, storedVector));
                break;
              case "dot":
                score = dotProduct(queryVector, storedVector);
                break;
              case "cosine":
              default:
                score = cosineSimilarity(queryVector, storedVector);
                break;
            }
            const rawId = row["id"] ?? row["rowid"];
            const id = typeof rawId === "number" ? rawId : typeof rawId === "string" ? rawId : typeof rawId === "bigint" ? String(rawId) : Number(rawId);
            vecScored.push({ id, score });
          } catch {
            skipped++;
            // skip bad vectors and mismatched dimensions
          }
        }

        vecScored.sort((a, b) => b.score - a.score);
        const vectorResults = vecScored.map((r, i) => ({
          id: r.id,
          rank: i + 1,
          score: r.score,
        }));

        const combined = new Map<
          number | string,
          {
            id: number | string;
            rrfScore: number;
            ftsRank: number | null;
            vectorSimilarity: number | null;
          }
        >();
        const k = input.rrfK;
        const ftsWeight = input.ftsWeight ?? 1.0;
        const vectorWeight = input.vectorWeight ?? 1.0;

        for (const f of textResults) {
          if (!combined.has(f.id)) {
            combined.set(f.id, {
              id: f.id,
              rrfScore: 0,
              ftsRank: null,
              vectorSimilarity: null,
            });
          }
          const entry = combined.get(f.id);
          if (entry) {
            entry.ftsRank = f.rank;
            entry.rrfScore += ftsWeight / (k + f.rank);
          }
        }

        for (const v of vectorResults) {
          if (!combined.has(v.id)) {
            combined.set(v.id, {
              id: v.id,
              rrfScore: 0,
              ftsRank: null,
              vectorSimilarity: null,
            });
          }
          const entry = combined.get(v.id);
          if (entry) {
            entry.vectorSimilarity = v.score;
            entry.rrfScore += vectorWeight / (k + v.rank);
          }
        }

        const sortedCombined = Array.from(combined.values())
          .sort((a, b) => b.rrfScore - a.rrfScore)
          .slice(0, input.limit)
          .map((r) => ({
            rowid: r.id,
            rrfScore: Math.round(r.rrfScore * 10000) / 10000,
            ftsRank: r.ftsRank,
            vectorSimilarity:
              r.vectorSimilarity !== null
                ? Math.round(r.vectorSimilarity * 10000) / 10000
                : null,
          }));

        const response: Record<string, unknown> = {
          success: true,
          query: input.query.length > 100 ? input.query.slice(0, 100) + "..." : input.query,
          matchCount: combined.size,
          results: sortedCombined,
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
