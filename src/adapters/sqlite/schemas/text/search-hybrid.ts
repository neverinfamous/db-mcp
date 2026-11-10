/**
 * Hybrid Search Input Schema
 */

import { z } from "zod";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { unwrapTextTupleOrMapParams } from "../../tools/text/helpers.js";
import {
  coerceNumber,
  coerceNumberArray,
  deriveTableFromQualifiedColumn,
  isBigIntTypedArray,
  isBinaryBufferOrView,
  isNumericTypedArray,
  normalizeWherePolymorphism,
  nullToUndefined,
  pickAliasValue,
  qualifyWithSchema,
  splitUnquotedDots,
  stripSurroundingQuotes,
  unwrapSingleColumnValue,
} from "./search-helpers.js";

export const resolveHybridSearchAliases = (rawVal: unknown): unknown => {
  const val = unwrapTextTupleOrMapParams(rawVal, "hybridSearch");
  if (isRecord(val)) {
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      res[k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase())] = v;
    }
    const rawSchema = unwrapSingleColumnValue(
      pickAliasValue(
        res["schema"],
        res["database"],
        res["db"],
        res["alias"],
      ),
    );
    const rawTable = unwrapSingleColumnValue(
      pickAliasValue(
        res["table"],
        res["tableName"],
        res["name"],
        res["tbl"],
      ),
    );
    const query = unwrapSingleColumnValue(
      pickAliasValue(
        res["query"],
        res["searchTerm"],
        res["search"],
        res["text"],
        res["term"],
        res["q"],
      ),
    );
    let vectorColumn = unwrapSingleColumnValue(
      pickAliasValue(
        res["vectorColumn"],
        res["vectorCol"],
        res["vecCol"],
        res["embeddingColumn"],
        res["vecColumn"],
        res["column"],
        res["columnName"],
        res["col"],
        res["field"],
        res["columns"],
        res["columnNames"],
        res["cols"],
        res["fields"],
      ),
    );
    let queryVector = pickAliasValue(
      res["queryVector"],
      res["embedding"],
      res["vec"],
    );
    if (res["vector"] !== undefined && res["vector"] !== null) {
      if (
        typeof res["vector"] === "string" &&
        !res["vector"].trim().startsWith("[") &&
        !res["vector"].includes(",") &&
        vectorColumn === undefined
      ) {
        vectorColumn = res["vector"];
      } else if (
        (Array.isArray(res["vector"]) ||
          res["vector"] instanceof Set ||
          Object.prototype.toString.call(res["vector"]) === "[object Set]" ||
          isNumericTypedArray(res["vector"]) ||
          isBigIntTypedArray(res["vector"]) ||
          isBinaryBufferOrView(res["vector"]) ||
          (typeof res["vector"] === "string" &&
            (res["vector"].trim().startsWith("[") ||
              res["vector"].includes(",")))) &&
        queryVector === undefined
      ) {
        queryVector = res["vector"];
      }
    }
    const derived = deriveTableFromQualifiedColumn(rawTable, vectorColumn);
    const table = qualifyWithSchema(rawSchema, derived.table);
    vectorColumn = derived.column;
    const rawFtsTable = unwrapSingleColumnValue(
      pickAliasValue(
        res["ftsTable"],
        res["fts"],
        res["ftsIndex"],
      ),
    );
    const effectiveFtsSchema =
      typeof rawSchema === "string" && rawSchema.trim() !== ""
        ? rawSchema
        : typeof table === "string" &&
            splitUnquotedDots(table.trim()).length === 2
          ? splitUnquotedDots(table.trim())[0]
          : undefined;
    const ftsTable = qualifyWithSchema(effectiveFtsSchema, rawFtsTable);
    const rrfK = pickAliasValue(res["rrfK"], res["k"]);
    const ftsWeight = pickAliasValue(res["ftsWeight"], res["textWeight"]);
    const vectorWeight = pickAliasValue(
      res["vectorWeight"],
      res["vecWeight"],
      res["embeddingWeight"],
    );
    const metric = unwrapSingleColumnValue(
      pickAliasValue(
        res["metric"],
        res["distanceMetric"],
        res["similarityMetric"],
      ),
    );
    const limit = pickAliasValue(
      res["limit"],
      res["maxResults"],
      res["maxRows"],
      res["topK"],
    );
    const offset = pickAliasValue(res["offset"], res["skip"]);

    if (table !== undefined) res["table"] = table;
    if (query !== undefined) res["query"] = query;
    if (vectorColumn !== undefined) res["vectorColumn"] = vectorColumn;
    if (queryVector !== undefined) res["queryVector"] = queryVector;
    if (ftsTable !== undefined) res["ftsTable"] = ftsTable;
    if (rrfK !== undefined) res["rrfK"] = rrfK;
    if (ftsWeight !== undefined) res["ftsWeight"] = ftsWeight;
    if (vectorWeight !== undefined) res["vectorWeight"] = vectorWeight;
    if (metric !== undefined) res["metric"] = metric;
    if (limit !== undefined) res["limit"] = limit;
    if (offset !== undefined) res["offset"] = offset;
    normalizeWherePolymorphism(res);
    return res;
  }
  return val;
};

export const HybridSearchSchema = z.preprocess(
  resolveHybridSearchAliases,
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    query: z
      .preprocess(
        nullToUndefined,
        z.string().max(1000, "Query is too long").optional().default(""),
      )
      .describe("Text search query (FTS5)"),
    searchTerm: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for query"),
    vectorColumn: z
      .preprocess(
        nullToUndefined,
        z
          .string()
          .min(1, "Vector column name is required")
          .refine((c) => c.trim().length > 0, {
            message: "Vector column name cannot be empty",
          })
          .optional(),
      )
      .describe("Vector column to search"),
    vector_column: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for vectorColumn"),
    embeddingColumn: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for vectorColumn"),
    queryVector: z.preprocess(
      coerceNumberArray,
      z
        .array(z.number())
        .min(1, "queryVector cannot be empty")
        .optional()
        .describe("Vector embedding of the query"),
    ),
    query_vector: z.unknown().optional().describe("Alias for queryVector"),
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(100)),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Offset for pagination"),
    ),
    rrfK: z.preprocess(
      coerceNumber,
      z.number().min(1).optional().default(60).describe("RRF k constant"),
    ),
    k: z.preprocess(coerceNumber, z.number().optional()).describe("Alias for rrfK"),
    metric: z.preprocess(
      (val) => {
        if (val === null) return undefined;
        if (typeof val === "string") {
          const lower = stripSurroundingQuotes(val).toLowerCase();
          if (lower === "") return undefined;
          if (
            lower === "cos" ||
            lower === "cosine_similarity" ||
            lower === "cosinesimilarity" ||
            lower === "cosine_distance" ||
            lower === "cosinedistance"
          ) {
            return "cosine";
          }
          if (
            lower === "l2" ||
            lower === "l2_distance" ||
            lower === "l2distance" ||
            lower === "euclidean_distance" ||
            lower === "euclideandistance"
          ) {
            return "euclidean";
          }
          if (
            lower === "inner_product" ||
            lower === "innerproduct" ||
            lower === "ip" ||
            lower === "dot_product" ||
            lower === "dotproduct"
          ) {
            return "dot";
          }
          return lower;
        }
        return val;
      },
      z.string()
        .optional()
        .default("cosine")
        .describe("Vector similarity metric"),
    ),
    ftsTable: z
      .preprocess(
        nullToUndefined,
        z
          .string()
          .min(1, "FTS table name cannot be empty")
          .refine((t) => t.trim().length > 0, {
            message: "FTS table name cannot be empty",
          })
          .optional(),
      )
      .describe("Optional FTS virtual table name. If provided, text search runs against this table and vector search against 'table' (assuming they share rowids)."),
    fts_table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for ftsTable"),
    ftsWeight: z.preprocess(
      coerceNumber,
      z.number().min(0).optional().default(1.0).describe("Weight for FTS score in RRF (default: 1.0)"),
    ),
    fts_weight: z.preprocess(coerceNumber, z.number().optional()).describe("Alias for ftsWeight"),
    vectorWeight: z.preprocess(
      coerceNumber,
      z.number().min(0).optional().default(1.0).describe("Weight for vector score in RRF (default: 1.0)"),
    ),
    vector_weight: z.preprocess(coerceNumber, z.number().optional()).describe("Alias for vectorWeight"),
    conditions: z
      .preprocess(
        normalizeConditions,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    whereClause: z
      .preprocess(
        nullToUndefined,
        z
          .string()
          .refine((w) => w.trim().length > 0, {
            message: "WHERE clause cannot be empty",
          })
          .optional(),
      )
      .describe("Deprecated: Use conditions instead"),
  }),
);

export type HybridSearchInput = z.infer<typeof HybridSearchSchema>;
