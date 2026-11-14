/**
 * Hybrid Search Tool
 *
 * Combines full-text search (FTS5) and vector similarity using
 * Reciprocal Rank Fusion (RRF).
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  getErrorCode,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  HybridSearchOutputSchema,
  HybridSearchSchema,
} from "../../schemas/text.js";
import {
  cosineSimilarity,
  euclideanDistance,
  dotProduct,
  parseVector,
} from "../vector/helpers.js";
import { validateDimensions } from "../vector/storage.js";
import {
  verifyFts5Table,
  handleFtsQueryError,
  isFts5UnavailableError,
  createFts5UnavailableError,
} from "./fts-utils.js";
import { isJsonbSupported } from "../../json-utils.js";
import {
  buildAttachedCandidateTable,
  buildRegexSelectSql,
  extractRowId,
  formatRegexTable,
  sanitizeFtsQuery,
  truncateSurrogateSafe,
  validateTableExists,
} from "./helpers.js";
import { resolveHybridSearchContext } from "./hybrid-search-resolution.js";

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
        const ctx = await resolveHybridSearchContext(adapter, params);
        const {
          input,
          rawQuery,
          hasVector,
          hasQuery,
          ftsWeight,
          vectorWeight,
          tableCheck,
          table,
          whereSql,
          whereParams,
          vectorColumn,
          bareVecCol,
        } = ctx;
        let { rawFtsTable } = ctx;

        if (hasVector && input.queryVector) {
          if (input.metric === "cosine" && input.queryVector.every((v) => v === 0)) {
            throw new ValidationError(
              "queryVector cannot be a zero vector when using cosine similarity",
            );
          }

          if (bareVecCol !== undefined) {
            let expectedDims: number | undefined;
            try {
              const dims = await validateDimensions(adapter, input.table, table, bareVecCol);
              expectedDims = dims.expectedDims;
            } catch {
              // Table lacks dimensions column — skip validation
            }

            if (expectedDims !== undefined && input.queryVector.length !== expectedDims) {
              throw new ValidationError(
                `Dimension mismatch: queryVector has ${input.queryVector.length} dimensions but table expects ${expectedDims}`,
                "DIMENSION_MISMATCH",
              );
            }
          }
        }

        let textResults: { id: number | string; rank: number }[] = [];
        if (hasQuery || rawFtsTable !== undefined) {
          let resolvedFts: { schema: string; table: string } | undefined;
          let ftsTableSql: string | undefined;
          let ftsCreateSql: string | undefined;

          if (rawFtsTable !== undefined) {
            let ftsTableCheck: { schema: string; table: string };
            try {
              ftsTableCheck = await validateTableExists(adapter, rawFtsTable);
            } catch (err: unknown) {
              if (tableCheck.schema !== "" && parseTableReference(rawFtsTable).schema === undefined) {
                const qualifiedFts = buildAttachedCandidateTable(
                  tableCheck.schema,
                  unquoteIdentifier(rawFtsTable),
                );
                ftsTableCheck = await validateTableExists(adapter, qualifiedFts);
                rawFtsTable = qualifiedFts;
              } else {
                throw err;
              }
            }
            ftsCreateSql = await verifyFts5Table(adapter, rawFtsTable, ftsTableCheck);
            resolvedFts = ftsTableCheck;
            ftsTableSql = formatRegexTable(rawFtsTable, ftsTableCheck);
          } else if (hasQuery) {
            try {
              ftsCreateSql = await verifyFts5Table(adapter, input.table, tableCheck);
              resolvedFts = tableCheck;
              ftsTableSql = table;
            } catch {
              const companionName = `${tableCheck.table}_fts`;
              const companionRef =
                tableCheck.schema !== ""
                  ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(companionName)}`
                  : quoteSingleIdentifier(companionName);
              try {
                const companionCheck = await validateTableExists(adapter, companionRef);
                ftsCreateSql = await verifyFts5Table(adapter, companionRef, companionCheck);
                resolvedFts = companionCheck;
                ftsTableSql = formatRegexTable(companionRef, companionCheck);
              } catch {
                if (!hasVector || vectorWeight === 0) {
                  throw new ValidationError(
                    `Table '${input.table}' is not an FTS5 virtual table and no companion '${companionName}' table was found. Provide 'ftsTable' or 'queryVector'.`,
                  );
                }
              }
            }
          }

          if (hasQuery && resolvedFts && ftsTableSql) {
            try {
              const ftsBaseName = quoteSingleIdentifier(resolvedFts.table);
              const pragmaSchema =
                resolvedFts.schema !== "" ? `${quoteSingleIdentifier(resolvedFts.schema)}.` : "";
              const colResultValidCols = await adapter.executeReadQuery(
                `PRAGMA ${pragmaSchema}table_info(${ftsBaseName})`,
                [],
              );
              const validColumnsSearch = (colResultValidCols.rows ?? []).map((r) => String(r["name"]));

              const sanitizedQuery = sanitizeFtsQuery(rawQuery, validColumnsSearch);
              if (sanitizedQuery) {
                const queryEscaped = sanitizedQuery.replace(/'/g, "''");
                const ftsRowidExpr =
                  "CASE WHEN typeof(rowid) = 'integer' AND (rowid > 9007199254740991 OR rowid < -9007199254740991) THEN CAST(rowid AS TEXT) ELSE rowid END";
                const ftsSql = `SELECT ${ftsRowidExpr} as id, rank as score FROM ${ftsTableSql} WHERE ${ftsBaseName} MATCH '${queryEscaped}' ORDER BY rank LIMIT 1000`;
                const result = await adapter.executeReadQuery(ftsSql, []);
                const rows = result.rows ?? [];
                textResults = [];
                for (let i = 0; i < rows.length; i++) {
                  const r = rows[i];
                  if (r) {
                    const rawId = r["id"] ?? r["rowid"];
                    textResults.push({
                      id: extractRowId({ __mcp_rowid__: rawId }, i + 1),
                      rank: i + 1,
                    });
                  }
                }
              }
            } catch (err: unknown) {
              if (isFts5UnavailableError(err)) {
                throw createFts5UnavailableError();
              }
              const handledErr = await handleFtsQueryError(
                err,
                adapter,
                resolvedFts.table,
                ftsCreateSql,
              );
              const errCode = getErrorCode(handledErr);
              if (
                rawFtsTable !== undefined ||
                !hasVector ||
                vectorWeight === 0 ||
                errCode === "FTS_SYNTAX_ERROR" ||
                errCode === "FTS_UNSUPPORTED_QUERY" ||
                errCode === "FTS_INVALID_FILTER"
              ) {
                throw handledErr;
              }
            }
          }
        }

        if (whereSql !== "" && (textResults.length > 0 || !hasVector)) {
          const filterLimit = textResults.length > 0 ? 10000 : 1;
          const filterSelect = await buildRegexSelectSql(adapter, table, tableCheck, "1 AS __ok__");
          const filterRes = await adapter.executeReadQuery(
            `${filterSelect} WHERE ${whereSql} LIMIT ${filterLimit}`,
            whereParams,
          );
          if (textResults.length > 0) {
            const allowedIds = new Set<number | string>();
            const filterRows = filterRes.rows ?? [];
            for (let i = 0; i < filterRows.length; i++) {
              const r = filterRows[i];
              if (r) allowedIds.add(extractRowId(r, i + 1));
            }
            textResults = textResults
              .filter((tr) => allowedIds.has(tr.id))
              .map((tr, idx) => ({ id: tr.id, rank: idx + 1 }));
          }
        }

        let vectorResults: { id: number | string; rank: number; score: number }[] = [];
        let skipped = 0;

        if (hasVector && input.queryVector && vectorColumn !== undefined) {
          const queryVector = input.queryVector;
          const vecExpr = isJsonbSupported()
            ? `CASE WHEN typeof(${vectorColumn}) = 'blob' AND COALESCE(json_valid(${vectorColumn}, 8), 0) = 1 THEN json(${vectorColumn}) ELSE ${vectorColumn} END`
            : vectorColumn;
          const baseVecSelect = await buildRegexSelectSql(adapter, table, tableCheck, `${vecExpr} AS vec`);
          const whereFilter = whereSql !== "" ? ` AND (${whereSql})` : "";
          const vecSql = `${baseVecSelect} WHERE ${vectorColumn} IS NOT NULL${whereFilter} LIMIT 10000`;
          const vecResult = await adapter.executeReadQuery(vecSql, whereParams);

          const vecScored: { id: number | string; score: number }[] = [];
          const vecRows = vecResult.rows ?? [];
          for (let i = 0; i < vecRows.length; i++) {
            const row = vecRows[i];
            if (!row) continue;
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
              if (!Number.isFinite(score)) throw new Error("Non-finite similarity score");
              vecScored.push({ id: extractRowId(row, i + 1), score });
            } catch {
              skipped++;
            }
          }

          vecScored.sort((a, b) => b.score - a.score);
          vectorResults = vecScored.map((r, i) => ({ id: r.id, rank: i + 1, score: r.score }));
        }

        const combined = new Map<
          number | string,
          { id: number | string; rrfScore: number; ftsRank: number | null; vectorSimilarity: number | null }
        >();
        const k = input.rrfK;

        if (ftsWeight > 0) {
          for (const f of textResults) {
            if (!combined.has(f.id)) {
              combined.set(f.id, { id: f.id, rrfScore: 0, ftsRank: null, vectorSimilarity: null });
            }
            const entry = combined.get(f.id);
            if (entry) {
              entry.ftsRank = f.rank;
              entry.rrfScore += ftsWeight / (k + f.rank);
            }
          }
        }

        if (vectorWeight > 0) {
          for (const v of vectorResults) {
            if (!combined.has(v.id)) {
              combined.set(v.id, { id: v.id, rrfScore: 0, ftsRank: null, vectorSimilarity: null });
            }
            const entry = combined.get(v.id);
            if (entry) {
              entry.vectorSimilarity = v.score;
              entry.rrfScore += vectorWeight / (k + v.rank);
            }
          }
        } else {
          for (const v of vectorResults) {
            const entry = combined.get(v.id);
            if (entry) entry.vectorSimilarity = v.score;
          }
        }

        if (ftsWeight === 0 && textResults.length > 0) {
          for (const f of textResults) {
            const entry = combined.get(f.id);
            if (entry) entry.ftsRank = f.rank;
          }
        }

        const offset = input.offset ?? 0;
        const sortedCombined = Array.from(combined.values())
          .sort((a, b) => b.rrfScore - a.rrfScore)
          .slice(offset, offset + input.limit)
          .map((r) => {
            const rawSim =
              r.vectorSimilarity !== null
                ? Math.abs(r.vectorSimilarity) < 1e290
                  ? Math.round(r.vectorSimilarity * 10000) / 10000
                  : r.vectorSimilarity
                : null;
            return {
              rowid: r.id,
              rrfScore: Math.round(r.rrfScore * 10000) / 10000,
              ftsRank: r.ftsRank,
              vectorSimilarity: rawSim !== null && Object.is(rawSim, -0) ? 0 : rawSim,
            };
          });

        const response: Record<string, unknown> = {
          success: true,
          query: rawQuery.length > 100 ? truncateSurrogateSafe(rawQuery, 100, "...") : rawQuery,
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
