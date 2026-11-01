import { z } from "zod";
import { ErrorFieldsMixin } from "./error-mixin.js";
import { isRecord } from "../../../utils/type-guards.js";

/**
 * sqlite_fts_create output
 */

const stripSurroundingQuotes = (s: string): string =>
  s
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();

const coerceEnumValues =
  (allowed: readonly string[]) =>
  (val: unknown): unknown => {
    if (val === null) return undefined;
    if (typeof val === "string") {
      const lower = stripSurroundingQuotes(val).toLowerCase();
      return allowed.includes(lower) ? lower : val;
    }
    return val;
  };

const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return String(val);
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (
      val <= BigInt(Number.MAX_SAFE_INTEGER) &&
      val >= BigInt(Number.MIN_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = stripSurroundingQuotes(val);
    if (trimmed === "") return undefined;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) return val;
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return val;
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  if (typeof val === "string") {
    const lower = stripSurroundingQuotes(val).toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return val;
};

const coerceColumnSize = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "boolean") {
    return val ? 1 : 0;
  }
  if (typeof val === "string") {
    const lower = stripSurroundingQuotes(val).toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true") return 1;
    if (lower === "false") return 0;
  }
  return coerceNumber(val);
};

const NUMERIC_TYPED_ARRAY_TAGS = new Set([
  "[object Float32Array]",
  "[object Float64Array]",
  "[object Int8Array]",
  "[object Uint8Array]",
  "[object Uint8ClampedArray]",
  "[object Int16Array]",
  "[object Uint16Array]",
  "[object Int32Array]",
  "[object Uint32Array]",
]);

const isNumericTypedArray = (val: unknown): val is ArrayLike<number> => {
  if (val === null || typeof val !== "object" || Buffer.isBuffer(val)) {
    return false;
  }
  if (
    val instanceof Float32Array ||
    val instanceof Float64Array ||
    val instanceof Int8Array ||
    val instanceof Uint8Array ||
    val instanceof Uint8ClampedArray ||
    val instanceof Int16Array ||
    val instanceof Uint16Array ||
    val instanceof Int32Array ||
    val instanceof Uint32Array
  ) {
    return true;
  }
  return NUMERIC_TYPED_ARRAY_TAGS.has(Object.prototype.toString.call(val));
};

const isBigIntTypedArray = (val: unknown): val is ArrayLike<bigint> => {
  if (val === null || typeof val !== "object") return false;
  if (val instanceof BigInt64Array || val instanceof BigUint64Array) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  return tag === "[object BigInt64Array]" || tag === "[object BigUint64Array]";
};

const coerceNumberArray = (val: unknown): unknown => {
  if (val === null) return undefined;
  const rawVal =
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
      ? Array.from(val as Iterable<unknown>)
      : val;
  if (Array.isArray(rawVal)) {
    return (rawVal as unknown[]).map((item) =>
      typeof item === "string" && item.trim() === "" ? item : coerceNumber(item),
    );
  }
  if (typeof rawVal === "string") {
    const trimmed = rawVal.trim();
    if (trimmed === "") return [];
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return (parsed as unknown[]).map((item) =>
          typeof item === "string" && item.trim() === ""
            ? item
            : coerceNumber(item),
        );
      }
    } catch {
      /* ignore */
    }
    if (trimmed.includes(",")) {
      const hasOpen = trimmed.startsWith("[");
      const hasClose = trimmed.endsWith("]");
      if (hasOpen !== hasClose) return rawVal;
      const cleaned = (hasOpen && hasClose ? trimmed.slice(1, -1) : trimmed)
        .trim()
        .replace(/,\s*$/, "");
      if (cleaned.length > 0) {
        const parts = cleaned.split(",").map((s) => s.trim());
        if (parts.some((s) => s.length === 0)) return rawVal;
        return parts.map(coerceNumber);
      }
    }
  } else if (isNumericTypedArray(rawVal)) {
    return Array.from(rawVal).map(coerceNumber);
  } else if (isBigIntTypedArray(rawVal)) {
    return Array.from(rawVal).map(coerceNumber);
  }
  return rawVal;
};

export const FtsCreateOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    tableName: z.string().optional(),
    triggersCreated: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * Result item with rank/bm25 for FTS search
 */
const FtsResultSchema = z
  .object({
    rank: z.number().nullable().optional(),
    bm25: z.number().nullable().optional(),
  })
  .loose();

/**
 * sqlite_fts_search output
 */
export const FtsSearchOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z.array(FtsResultSchema).optional(),
    nextCursor: z.string().optional(),
    facets: z.record(z.string(), z.number()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_fts_rebuild output
 */
export const FtsRebuildOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    tableName: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_fts_headline output
 */
export const FtsHeadlineOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z
      .array(
        z
          .object({
            headline: z.string().nullable().optional(),
            snippet: z.string().nullable().optional(),
            rank: z.number().nullable().optional(),
          })
          .loose(),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// =============================================================================
// Input Schemas
// =============================================================================



const splitTopLevelCommaList = (input: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (input[i + 1] === inQuote) {
          current += input[i + 1] ?? "";
          i++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
      current += ch;
    } else if (ch === ",") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
};

const splitUnquotedDots = (ref: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (ref[i + 1] === inQuote) {
          current += ref[i + 1] ?? "";
          i++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
};

const pickFtsAlias = (...vals: unknown[]): unknown => {
  for (const v of vals) {
    if (
      v !== undefined &&
      v !== null &&
      !(typeof v === "string" && v.trim() === "")
    ) {
      return v;
    }
  }
  return (
    vals.find((v) => v !== undefined && v !== null) ??
    vals.find((v) => v !== undefined)
  );
};

const FTS_CREATE_OPTIONAL_NULLABLE_KEYS = new Set([
  "tableName",
  "ftsTable",
  "table",
  "name",
  "tbl",
  "sourceTable",
  "contentTable",
  "source",
  "content",
  "cols",
  "columnNames",
  "column",
  "col",
  "field",
  "fields",
  "tokenizer",
  "tokenize",
  "prefix",
  "detail",
  "columnsize",
  "createTriggers",
  "triggers",
  "schema",
  "database",
  "db",
  "alias",
]);

const resolveFtsCreateAliases = (val: unknown): unknown => {
  if (isRecord(val)) {
    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(val)) {
      const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
        letter.toUpperCase(),
      );
      if (value === null && FTS_CREATE_OPTIONAL_NULLABLE_KEYS.has(camelKey)) {
        continue;
      }
      if (normalized[camelKey] === undefined) {
        normalized[camelKey] = value;
      }
    }
    const table = pickFtsAlias(
      normalized["tableName"],
      normalized["ftsTable"],
      normalized["table"],
      normalized["name"],
      normalized["tbl"],
    );
    const source = pickFtsAlias(
      normalized["sourceTable"],
      normalized["contentTable"],
      normalized["source"],
      normalized["content"],
    );
    const schema = pickFtsAlias(
      normalized["schema"],
      normalized["database"],
      normalized["db"],
      normalized["alias"],
    );
    const rawColumns = pickFtsAlias(
      normalized["columns"],
      normalized["cols"],
      normalized["columnNames"],
      normalized["column"],
      normalized["col"],
      normalized["field"],
      normalized["fields"],
    );
    let columns: unknown =
      rawColumns instanceof Set ||
      Object.prototype.toString.call(rawColumns) === "[object Set]"
        ? Array.from(rawColumns as Iterable<unknown>)
        : rawColumns;
    if (typeof rawColumns === "string") {
      const trimmed = rawColumns.trim();
      if (trimmed === "") {
        columns = [];
      } else if (
        trimmed.startsWith("[") &&
        trimmed.endsWith("]") &&
        (trimmed.includes('"') || trimmed.includes(",") || trimmed === "[]")
      ) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          columns = Array.isArray(parsed) ? parsed : [rawColumns];
        } catch {
          columns = [rawColumns];
        }
      } else if (trimmed.includes(",")) {
        const splitParts = splitTopLevelCommaList(trimmed);
        if (splitParts.length > 1) {
          columns = splitParts.filter((s) => s.length > 0);
        } else {
          columns = [rawColumns];
        }
      } else {
        columns = [rawColumns];
      }
    }
    const tokenizer = pickFtsAlias(
      normalized["tokenizer"],
      normalized["tokenize"],
    );
    const createTriggers =
      normalized["createTriggers"] ?? normalized["triggers"];
    const res: Record<string, unknown> = { ...normalized };
    if (table !== undefined) {
      res["tableName"] = table;
    }
    if (source !== undefined) {
      res["sourceTable"] = source;
    }
    if (schema !== undefined) {
      res["schema"] = schema;
    }
    if (columns !== undefined) {
      res["columns"] = columns;
    }
    if (tokenizer !== undefined) {
      res["tokenizer"] = tokenizer;
    }
    if (
      createTriggers !== undefined &&
      normalized["createTriggers"] === undefined
    ) {
      res["createTriggers"] = createTriggers;
    }
    return res;
  }
  return val;
};

export const FtsCreateSchema = z.preprocess(
  resolveFtsCreateAliases,
  z
    .object({
      tableName: z
        .string()
        .optional()
        .describe(
          "Name of the FTS table to create. Must provide either tableName or ftsTable.",
        ),
      ftsTable: z
        .string()
        .optional()
        .describe(
          "Name of the FTS table to create (alias). Must provide either tableName or ftsTable.",
        ),
      schema: z
        .string()
        .optional()
        .describe("Database schema name (e.g., 'main' or 'temp')"),
      sourceTable: z
        .string()
        .refine((s) => s.trim().length > 0, "Source table name cannot be empty")
        .optional()
        .describe("Source table to index (optional for standalone FTS tables)"),
      columns: z
        .array(
          z
            .string()
            .refine(
              (s) => s.trim().length > 0,
              "Column name cannot be empty",
            ),
        )
        .min(1, "Must provide at least one column")
        .describe("Columns to include in the index"),
      contentTable: z
        .string()
        .refine((s) => s.trim().length > 0, "Content table name cannot be empty")
        .optional()
        .describe(
          "Content table for external content FTS (alias for sourceTable)",
        ),
      tokenizer: z.preprocess(
        coerceEnumValues(["unicode61", "ascii", "porter", "trigram"]),
        z
          .enum(["unicode61", "ascii", "porter", "trigram"])
          .optional()
          .default("unicode61"),
      ),
      tokenize: z.string().optional().describe("Alias for tokenizer"),
      prefix: z.preprocess((val) => {
        if (val === null) return undefined;
        if (typeof val === "number" || typeof val === "bigint") {
          return String(val);
        }
        if (
          val instanceof Set ||
          Object.prototype.toString.call(val) === "[object Set]"
        ) {
          return Array.from(val as Iterable<unknown>).join(" ");
        }
        if (Array.isArray(val)) return val.join(" ");
        if (isNumericTypedArray(val) || isBigIntTypedArray(val)) {
          return Array.from(val as ArrayLike<unknown>).join(" ");
        }
        if (typeof val === "string") {
          const stripped = stripSurroundingQuotes(val);
          if (stripped.startsWith("[") && stripped.endsWith("]")) {
            try {
              const parsed: unknown = JSON.parse(stripped);
              if (Array.isArray(parsed)) {
                return parsed.join(" ").trim();
              }
            } catch {
              /* fall through */
            }
            return stripped.slice(1, -1).replace(/,/g, " ").trim();
          }
          return stripped.replace(/,/g, " ").trim();
        }
        return val;
      }, z.string().optional().describe("Prefix indexing parameter (e.g. '2 3' or [2, 3])")),
      detail: z.preprocess(
        coerceEnumValues(["full", "column", "none"]),
        z
          .enum(["full", "column", "none"])
          .optional()
          .default("full")
          .describe("FTS5 detail level: 'full', 'column', or 'none'"),
      ),
      columnsize: z.preprocess(
        coerceColumnSize,
        z
          .union([z.literal(0), z.literal(1)])
          .optional()
          .default(1)
          .describe("Whether to record column sizes: 0 or 1"),
      ),
      createTriggers: z.preprocess(
        coerceBoolean,
        z.boolean().optional().default(true).describe("Create triggers"),
      ),
    })
    .refine(
      (data) => {
        const target =
          data.tableName && data.tableName.trim().length > 0
            ? data.tableName
            : data.ftsTable;
        return typeof target === "string" && target.trim().length > 0;
      },
      {
        message: "Must provide either tableName or ftsTable",
        path: [],
      },
    ),
);
export type FtsCreateInput = z.infer<typeof FtsCreateSchema>;

const FTS_TABLE_OPTIONAL_NULLABLE_KEYS = new Set([
  "tableName",
  "ftsTable",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "search",
  "searchTerm",
  "term",
  "q",
  "text",
  "match",
  "columns",
  "cols",
  "columnNames",
  "column",
  "col",
  "field",
  "fields",
  "limit",
  "maxResults",
  "maxRows",
  "topK",
  "offset",
  "skip",
  "highlight",
  "snippets",
  "includeHighlight",
  "includeRowData",
  "includeRow",
  "returnRowData",
  "fullRow",
  "cursor",
  "includeFacets",
  "facets",
  "returnFacets",
  "format",
  "scoring",
  "mode",
  "rankFormat",
  "bm25Weights",
  "weights",
  "columnWeights",
]);

const resolveTableAlias = (val: unknown): unknown => {
  if (isRecord(val)) {
    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(val)) {
      const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
        letter.toUpperCase(),
      );
      if (value === null && FTS_TABLE_OPTIONAL_NULLABLE_KEYS.has(camelKey)) {
        continue;
      }
      if (normalized[camelKey] === undefined) {
        normalized[camelKey] = value;
      }
    }
    const table = pickFtsAlias(
      normalized["table"],
      normalized["tableName"],
      normalized["ftsTable"],
      normalized["name"],
      normalized["tbl"],
    );
    const query = pickFtsAlias(
      normalized["query"],
      normalized["search"],
      normalized["searchTerm"],
      normalized["term"],
      normalized["q"],
      normalized["text"],
      normalized["match"],
    );
    const rawColumns = pickFtsAlias(
      normalized["columns"],
      normalized["cols"],
      normalized["columnNames"],
      normalized["column"],
      normalized["col"],
      normalized["field"],
      normalized["fields"],
    );
    let columns: unknown =
      rawColumns instanceof Set ||
      Object.prototype.toString.call(rawColumns) === "[object Set]"
        ? Array.from(rawColumns as Iterable<unknown>)
        : rawColumns;
    if (typeof rawColumns === "string") {
      const trimmed = rawColumns.trim();
      if (trimmed === "") {
        columns = [rawColumns];
      } else if (
        trimmed.startsWith("[") &&
        trimmed.endsWith("]") &&
        (trimmed.includes('"') || trimmed.includes(",") || trimmed === "[]")
      ) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          columns = Array.isArray(parsed) ? parsed : [rawColumns];
        } catch {
          columns = [rawColumns];
        }
      } else if (trimmed.includes(",")) {
        const splitParts = splitTopLevelCommaList(trimmed);
        if (splitParts.length > 1) {
          columns = splitParts.filter((s) => s.length > 0);
        } else {
          columns = [rawColumns];
        }
      } else {
        columns = [rawColumns];
      }
    }
    let effectiveTable = table;
    if (
      (effectiveTable === undefined || effectiveTable === null) &&
      Array.isArray(columns) &&
      columns.length > 0 &&
      typeof columns[0] === "string" &&
      columns[0].includes(".")
    ) {
      const firstCol = columns[0].trim();
      let dotParts = splitUnquotedDots(firstCol);
      const wasOuterQuoted =
        dotParts.length === 1 && stripSurroundingQuotes(firstCol) !== firstCol;
      if (wasOuterQuoted) {
        dotParts = splitUnquotedDots(stripSurroundingQuotes(firstCol).trim());
      }
      if (
        dotParts.length === 2 &&
        dotParts[0] !== undefined &&
        dotParts[0] !== "" &&
        dotParts[1] !== undefined &&
        dotParts[1] !== ""
      ) {
        effectiveTable = dotParts[0];
        if (wasOuterQuoted && columns.length === 1) {
          columns = [dotParts[1]];
        }
      } else if (
        dotParts.length === 3 &&
        dotParts[0] !== undefined &&
        dotParts[0] !== "" &&
        dotParts[1] !== undefined &&
        dotParts[1] !== "" &&
        dotParts[2] !== undefined &&
        dotParts[2] !== ""
      ) {
        effectiveTable = `${dotParts[0]}.${dotParts[1]}`;
        if (wasOuterQuoted && columns.length === 1) {
          columns = [dotParts[2]];
        }
      }
    }
    const schema = pickFtsAlias(
      normalized["schema"],
      normalized["database"],
      normalized["db"],
      normalized["alias"],
    );
    const highlight =
      normalized["highlight"] ??
      normalized["snippets"] ??
      normalized["includeHighlight"];
    const includeRowData =
      normalized["includeRowData"] ??
      normalized["includeRow"] ??
      normalized["returnRowData"] ??
      normalized["fullRow"];
    const includeFacets =
      normalized["includeFacets"] ??
      normalized["facets"] ??
      normalized["returnFacets"];
    const limit =
      normalized["limit"] ??
      normalized["maxResults"] ??
      normalized["maxRows"] ??
      normalized["topK"];
    const offset = normalized["offset"] ?? normalized["skip"];
    const format =
      normalized["format"] ??
      normalized["scoring"] ??
      normalized["mode"] ??
      normalized["rankFormat"];
    const bm25Weights =
      normalized["bm25Weights"] ??
      normalized["weights"] ??
      normalized["columnWeights"];

    const res: Record<string, unknown> = { ...normalized };
    if (effectiveTable !== undefined) res["table"] = effectiveTable;
    if (schema !== undefined) res["schema"] = schema;
    if (query !== undefined) res["query"] = query;
    if (columns !== undefined) res["columns"] = columns;
    if (highlight !== undefined) res["highlight"] = highlight;
    if (includeRowData !== undefined) res["includeRowData"] = includeRowData;
    if (includeFacets !== undefined) res["includeFacets"] = includeFacets;
    if (limit !== undefined) res["limit"] = limit;
    if (offset !== undefined) res["offset"] = offset;
    if (format !== undefined) res["format"] = format;
    if (bm25Weights !== undefined) res["bm25Weights"] = bm25Weights;
    return res;
  }
  return val;
};

export const FtsSearchSchema = z.preprocess(
  resolveTableAlias,
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS table name"),
    tableName: z.string().optional().describe("Alias for table"),
    ftsTable: z.string().optional().describe("Alias for table"),
    schema: z.string().optional().describe("Database schema name"),
    query: z
      .string()
      .min(1, "Query cannot be empty")
      .max(1000, "Query is too long")
      .refine(
        (q) => q.replaceAll("\x00", "").trim().length > 0,
        "Query cannot be empty",
      )
      .describe("Full-text search query"),
    columns: z
      .array(
        z
          .string()
          .refine((s) => s.trim().length > 0, "Column name cannot be empty"),
      )
      .optional()
      .describe("Specific columns to search"),
    limit: z.preprocess(coerceNumber, z.number().int().nonnegative().max(1000).optional().default(100)),
    offset: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Offset for pagination (alternative to cursor)"),
    ),
    highlight: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Include highlighted snippets")
    ),
    includeRowData: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(true)
        .describe("Include full row data in results")
    ),
    cursor: z.string().optional().describe("Opaque cursor for pagination"),
    includeFacets: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe(
          "Return match counts per column (distribution by matched column)",
        )
    ),
  }),
);
export type FtsSearchInput = z.infer<typeof FtsSearchSchema>;

export const FtsRebuildSchema = z.preprocess(
  resolveTableAlias,
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS table name to rebuild"),
    tableName: z.string().optional().describe("Alias for table"),
    ftsTable: z.string().optional().describe("Alias for table"),
    schema: z.string().optional().describe("Database schema name"),
  }),
);
export type FtsRebuildInput = z.infer<typeof FtsRebuildSchema>;

export const FtsMatchInfoSchema = z.preprocess(
  resolveTableAlias,
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS table name"),
    tableName: z.string().optional().describe("Alias for table"),
    ftsTable: z.string().optional().describe("Alias for table"),
    schema: z
      .string()
      .optional()
      .describe("Database schema name (e.g., 'main' or 'temp')"),
    query: z
      .string()
      .min(1, "Query cannot be empty")
      .max(1000, "Query is too long")
      .refine(
        (q) => q.replaceAll("\x00", "").trim().length > 0,
        "Query cannot be empty",
      )
      .describe("Full-text search query"),
    columns: z
      .array(
        z
          .string()
          .refine((s) => s.trim().length > 0, "Column name cannot be empty"),
      )
      .optional()
      .describe("Specific columns to search"),
    format: z.preprocess(
      coerceEnumValues(["bm25", "rank"]),
      z.enum(["bm25", "rank"]).optional().default("bm25")
    ),
    bm25Weights: z.preprocess(
      coerceNumberArray,
      z
        .array(z.number())
        .optional()
        .describe("Optional weights for bm25 ranking algorithm, one per column in the FTS table"),
    ),
    includeRowData: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(true)
        .describe("Include full row data in results")
    ),
    limit: z.preprocess(coerceNumber, z.number().int().nonnegative().max(1000).optional().default(100)),
    offset: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Offset for pagination"),
    ),
  }),
);
export type FtsMatchInfoInput = z.infer<typeof FtsMatchInfoSchema>;

export { FtsHeadlineSchema, type FtsHeadlineInput } from "./text/search.js";
