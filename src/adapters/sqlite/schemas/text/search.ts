import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { isRecord } from "../../../../utils/type-guards.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "number") {
    return Number.isFinite(val) ? val : String(val);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : val;
  }
  return val;
};

const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
    if (lower === "") return undefined;
  }
  return val;
};

const coerceNumberArray = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    return (val as unknown[]).map(coerceNumber);
  }
  if (typeof val === "string") {
    try {
      const parsed: unknown = JSON.parse(val);
      if (Array.isArray(parsed)) {
        return (parsed as unknown[]).map(coerceNumber);
      }
    } catch {
      /* ignore */
    }
    if (val.includes(",")) {
      const parts = val.split(",").map((s) => s.trim());
      return parts.map(coerceNumber);
    }
  } else if (val instanceof Float32Array || val instanceof Float64Array) {
    return Array.from(val);
  }
  return val;
};

const coerceTechniques = (val: unknown): unknown => {
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return (parsed as unknown[]).map((item) =>
            typeof item === "string" ? item.toLowerCase() : String(item),
          );
        }
      } catch {
        /* ignore */
      }
    }
    if (trimmed.includes(",")) {
      return trimmed
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
    }
    return [trimmed.toLowerCase()];
  }
  if (Array.isArray(val)) {
    return (val as unknown[]).map((item) =>
      typeof item === "string" ? item.toLowerCase() : String(item),
    );
  }
  return val;
};

const FuzzyMatchResultSchema = z.object({
  rowid: z.union([z.number(), z.string()]).optional(),
  value: z.string(),
  matchedToken: z.string().optional(),
  tokenDistance: z.number().optional(),
  distance: z.number(),
});

const PhoneticMatchResultSchema = z.object({
  rowid: z.union([z.number(), z.string()]).optional(),
  value: z.string(),
  phoneticCode: z.string(),
  row: z.record(z.string(), z.unknown()).optional(),
});

const SentimentResultItemSchema = z.object({
  rowid: z.union([z.number(), z.string()]).optional(),
  sentiment: z.string(),
  score: z.number(),
  confidence: z.string(),
  positiveCount: z.number(),
  negativeCount: z.number(),
  matchedPositive: z.array(z.string()).optional(),
  matchedNegative: z.array(z.string()).optional(),
});

export const FuzzySearchOutputSchema = z
  .object({
    success: z.boolean(),
    matchCount: z.number().optional(),
    tokenized: z.boolean().optional(),
    matches: z.array(FuzzyMatchResultSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const SoundexOutputSchema = z
  .object({
    success: z.boolean(),
    searchCode: z.string().optional(),
    matchCount: z.number().optional(),
    matches: z.array(PhoneticMatchResultSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const AdvancedSearchOutputSchema = z
  .object({
    success: z.boolean(),
    searchTerm: z.string().optional(),
    techniques: z.array(z.string()).optional(),
    matchCount: z.number().optional(),
    matches: z
      .array(
        z.object({
          rowid: z.union([z.number(), z.string()]),
          text: z.string(),
          matchTypes: z.array(z.string()),
          bestScore: z.number(),
          bestType: z.string(),
        }),
      )
      .optional(),
    facets: z.record(z.string(), z.number()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const HybridSearchOutputSchema = z
  .object({
    success: z.boolean(),
    query: z.string().optional(),
    matchCount: z.number().optional(),
    results: z
      .array(
        z
          .object({
            rowid: z.union([z.number(), z.string()]).optional(),
            rrfScore: z.number().optional(),
            ftsRank: z.number().nullable().optional(),
            vectorSimilarity: z.number().nullable().optional(),
          })
          .loose(),
      )
      .optional(),
    skipped: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextSentimentOutputSchema = z
  .object({
    success: z.boolean(),

    sentiment: z.string().optional(),
    score: z.number().optional(),
    confidence: z.string().optional(),
    positiveCount: z.number().optional(),
    negativeCount: z.number().optional(),
    matchedPositive: z.array(z.string()).optional(),
    matchedNegative: z.array(z.string()).optional(),

    rowCount: z.number().optional(),
    results: z.array(SentimentResultItemSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const resolveTableColumnAliases = (val: unknown): unknown => {
  if (isRecord(val)) {
    const table = val["table"] ?? val["tableName"];
    const column = val["column"] ?? val["columnName"];
    const res: Record<string, unknown> = { ...val };
    if (table !== undefined && val["table"] === undefined) {
      res["table"] = table;
    }
    if (column !== undefined && val["column"] === undefined) {
      res["column"] = column;
    }
    return res;
  }
  return val;
};

export const FuzzyMatchSchema = z.preprocess(
  resolveTableColumnAliases,
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    tableName: z.string().optional().describe("Alias for table"),
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Column to search"),
    columnName: z.string().optional().describe("Alias for column"),
    search: z.string().max(1000, "Search string is too long").describe("Search string"),
    maxDistance: z.preprocess(
      coerceNumber,
      z.number().int().min(0).max(100).optional().default(3).describe("Maximum Levenshtein distance"),
    ),
    tokenize: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(true)
        .describe(
          "Split column values into words and match against tokens (default: true). Set false to match entire column value.",
        ),
    ),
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
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(10)),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Offset for pagination"),
    ),
  }),
);

export const PhoneticMatchSchema = z.preprocess(
  resolveTableColumnAliases,
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    tableName: z.string().optional().describe("Alias for table"),
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Column to search"),
    columnName: z.string().optional().describe("Alias for column"),
    search: z.string().max(1000, "Search string is too long").describe("Search string"),
    algorithm: z
      .string()
      .optional()
      .default("soundex")
      .describe("Phonetic algorithm: 'soundex' or 'metaphone'"),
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
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(100)),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Offset for pagination"),
    ),
    includeRowData: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Include full row data in results (default: false)"),
    ),
  }),
);

const resolveAdvancedSearchAliases = (val: unknown): unknown => {
  if (isRecord(val)) {
    const table = val["table"] ?? val["tableName"];
    const column = val["column"] ?? val["columnName"];
    const searchTerm = val["searchTerm"] ?? val["query"] ?? val["search"];
    const res: Record<string, unknown> = { ...val };
    if (table !== undefined && val["table"] === undefined) {
      res["table"] = table;
    }
    if (column !== undefined && val["column"] === undefined) {
      res["column"] = column;
    }
    if (searchTerm !== undefined && val["searchTerm"] === undefined) {
      res["searchTerm"] = searchTerm;
    }
    return res;
  }
  return val;
};

export const AdvancedSearchSchema = z.preprocess(
  resolveAdvancedSearchAliases,
  z.object({
    table: z.string().describe("Table name"),
    tableName: z.string().optional().describe("Alias for table"),
    column: z.string().describe("Column to search"),
    columnName: z.string().optional().describe("Alias for column"),
    searchTerm: z.string().max(1000, "Search term is too long").describe("Search term"),
    query: z.string().optional().describe("Alias for searchTerm"),
    search: z.string().optional().describe("Alias for searchTerm"),
    techniques: z
      .preprocess(
        coerceTechniques,
        z.array(z.string()).optional().default(["exact", "fuzzy", "phonetic"]),
      )
      .describe("Search techniques to use"),
    fuzzyThreshold: z.preprocess(
      coerceNumber,
      z
        .number()
        .min(0)
        .max(1)
        .optional()
        .default(0.6)
        .describe(
          "Fuzzy match similarity threshold (0-1). Lower values are more lenient: 0.3-0.4 for loose matching (e.g., 'laptob' matches 'laptop'), 0.6-0.8 for strict matching.",
        ),
    ),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(100)),
    includeFacets: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Return match counts per type"),
    ),
  }),
);

const resolveHybridSearchAliases = (val: unknown): unknown => {
  if (isRecord(val)) {
    const table = val["table"] ?? val["tableName"];
    const query = val["query"] ?? val["searchTerm"] ?? val["search"] ?? val["text"];
    let vectorColumn = val["vectorColumn"] ?? val["vector_column"] ?? val["embeddingColumn"];
    let queryVector = val["queryVector"] ?? val["query_vector"];
    if (val["vector"] !== undefined) {
      if (typeof val["vector"] === "string" && vectorColumn === undefined) {
        vectorColumn = val["vector"];
      } else if (
        (Array.isArray(val["vector"]) ||
          val["vector"] instanceof Float32Array ||
          (typeof val["vector"] === "string" && val["vector"].trim().startsWith("["))) &&
        queryVector === undefined
      ) {
        queryVector = val["vector"];
      }
    }
    const ftsTable = val["ftsTable"] ?? val["fts_table"];
    const rrfK = val["rrfK"] ?? val["k"] ?? val["rrf_k"];
    const ftsWeight = val["ftsWeight"] ?? val["fts_weight"] ?? val["textWeight"] ?? val["text_weight"];
    const vectorWeight = val["vectorWeight"] ?? val["vector_weight"];

    const res: Record<string, unknown> = { ...val };
    if (table !== undefined && val["table"] === undefined) res["table"] = table;
    if (query !== undefined && val["query"] === undefined) res["query"] = query;
    if (vectorColumn !== undefined && val["vectorColumn"] === undefined) res["vectorColumn"] = vectorColumn;
    if (queryVector !== undefined && val["queryVector"] === undefined) res["queryVector"] = queryVector;
    if (ftsTable !== undefined && val["ftsTable"] === undefined) res["ftsTable"] = ftsTable;
    if (rrfK !== undefined && val["rrfK"] === undefined) res["rrfK"] = rrfK;
    if (ftsWeight !== undefined && val["ftsWeight"] === undefined) res["ftsWeight"] = ftsWeight;
    if (vectorWeight !== undefined && val["vectorWeight"] === undefined) res["vectorWeight"] = vectorWeight;
    return res;
  }
  return val;
};

export const HybridSearchSchema = z.preprocess(
  resolveHybridSearchAliases,
  z.object({
    table: z.string().describe("Table name"),
    tableName: z.string().optional().describe("Alias for table"),
    query: z.string().max(1000, "Query is too long").optional().default("").describe("Text search query (FTS5)"),
    searchTerm: z.string().optional().describe("Alias for query"),
    vectorColumn: z.string().describe("Vector column to search"),
    vector_column: z.string().optional().describe("Alias for vectorColumn"),
    embeddingColumn: z.string().optional().describe("Alias for vectorColumn"),
    queryVector: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("Vector embedding of the query"),
    ),
    query_vector: z.unknown().optional().describe("Alias for queryVector"),
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(100)),
    rrfK: z.preprocess(
      coerceNumber,
      z.number().min(1).optional().default(60).describe("RRF k constant"),
    ),
    k: z.preprocess(coerceNumber, z.number().optional()).describe("Alias for rrfK"),
    metric: z.preprocess(
      (val) => {
        if (typeof val === "string") {
          const lower = val.trim().toLowerCase();
          if (lower === "l2" || lower === "euclidean_distance") return "euclidean";
          if (lower === "inner_product" || lower === "innerproduct" || lower === "ip") return "dot";
          return lower;
        }
        return val;
      },
      z.enum(["cosine", "euclidean", "dot"])
      .optional()
      .default("cosine")
      .describe("Vector similarity metric")
    ),
    ftsTable: z.string().optional().describe("Optional FTS virtual table name. If provided, text search runs against this table and vector search against 'table' (assuming they share rowids)."),
    fts_table: z.string().optional().describe("Alias for ftsTable"),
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
  }),
);

const resolveSentimentAliases = resolveTableColumnAliases;

export const TextSentimentSchema = z.preprocess(
  resolveSentimentAliases,
  z.object({
    table: z.string().optional().describe("Table name. Must provide EITHER 'text' OR both 'table' and 'column', but not both."),
    tableName: z.string().optional().describe("Alias for table"),
    column: z.string().optional().describe("Column to analyze. Must provide EITHER 'text' OR both 'table' and 'column', but not both."),
    columnName: z.string().optional().describe("Alias for column"),
    text: z.string().max(10000, "Text is too long for sentiment analysis").optional().describe("Text to analyze. Must provide EITHER 'text' OR both 'table' and 'column', but not both."),
    returnWords: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Return matched positive/negative words"),
    ),
    conditions: z
      .preprocess(
        normalizeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(coerceNumber, z.number().int().nonnegative().max(1000).optional().default(100)),
  }).refine(data => {
    const hasText = data.text !== undefined;
    const hasTableAndColumn = Boolean(data.table && data.column);
    return (hasText && !hasTableAndColumn) || (!hasText && hasTableAndColumn);
  }, {
    message: "Must provide EITHER 'text' OR both 'table' and 'column', but not both",
    path: []
  })
);

const resolveTableAlias = (val: unknown): unknown => {
  if (isRecord(val)) {
    const table = val["table"] ?? val["tableName"] ?? val["ftsTable"];
    if (table !== undefined && val["table"] === undefined) {
      return { ...val, table };
    }
  }
  return val;
};

export const FtsHeadlineSchema = z.preprocess(
  resolveTableAlias,
  z.object({
    table: z.string().describe("FTS5 table name"),
    tableName: z.string().optional().describe("Alias for table"),
    ftsTable: z.string().optional().describe("Alias for table"),
    query: z.string().min(1, "Query cannot be empty").max(1000, "Query is too long").describe("Full-text search query"),
    column: z
      .string()
      .optional()
      .describe("Specific FTS column to highlight (default: column 0)"),
    startSel: z
      .string()
      .max(100, "Marker too long")
      .optional()
      .default("<b>")
      .describe("Start highlight marker"),
    stopSel: z
      .string()
      .max(100, "Marker too long")
      .optional()
      .default("</b>")
      .describe("Stop highlight marker"),
    snippetWords: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .max(64)
        .optional()
        .default(10)
        .describe("Number of context words around match for snippet() (1-64)"),
    ),
    limit: z.preprocess(coerceNumber, z.number().int().nonnegative().max(1000).optional().default(100)),
    includeRowData: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Include full row data in results"),
    ),
  }),
);

export type FuzzyMatchInput = z.infer<typeof FuzzyMatchSchema>;

export type PhoneticMatchInput = z.infer<typeof PhoneticMatchSchema>;

export type AdvancedSearchInput = z.infer<typeof AdvancedSearchSchema>;

export type TextSentimentInput = z.infer<typeof TextSentimentSchema>;

export type FtsHeadlineInput = z.infer<typeof FtsHeadlineSchema>;

export type HybridSearchInput = z.infer<typeof HybridSearchSchema>;

