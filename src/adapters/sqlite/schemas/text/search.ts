import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { isRecord } from "../../../../utils/type-guards.js";

const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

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
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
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
    const lower = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return val;
};

const isRawArrayBuffer = (val: unknown): val is ArrayBuffer =>
  val instanceof ArrayBuffer ||
  Object.prototype.toString.call(val) === "[object ArrayBuffer]" ||
  Object.prototype.toString.call(val) === "[object SharedArrayBuffer]";

const NUMERIC_TYPED_ARRAY_TAGS = new Set([
  "[object Float32Array]",
  "[object Float64Array]",
  "[object Int8Array]",
  "[object Uint8ClampedArray]",
  "[object Int16Array]",
  "[object Uint16Array]",
  "[object Int32Array]",
  "[object Uint32Array]",
]);

const isNumericTypedArray = (val: unknown): val is ArrayLike<number> => {
  if (val === null || typeof val !== "object") return false;
  if (
    val instanceof Float32Array ||
    val instanceof Float64Array ||
    val instanceof Int8Array ||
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

const isBinaryBufferOrView = (
  val: unknown,
): val is ArrayBuffer | ArrayBufferView => {
  if (val === null || typeof val !== "object") return false;
  if (
    (typeof Buffer !== "undefined" && Buffer.isBuffer(val)) ||
    val instanceof Uint8Array ||
    val instanceof ArrayBuffer ||
    val instanceof DataView
  ) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  return (
    tag === "[object Uint8Array]" ||
    tag === "[object ArrayBuffer]" ||
    tag === "[object SharedArrayBuffer]" ||
    tag === "[object DataView]"
  );
};

const coerceNumberArray = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (Array.isArray(val)) {
    return (val as unknown[]).map(coerceNumber);
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>).map(coerceNumber);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [];
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return (parsed as unknown[]).map(coerceNumber);
      }
    } catch {
      /* ignore */
    }
    if (trimmed.includes(",")) {
      const hasOpen = trimmed.startsWith("[");
      const hasClose = trimmed.endsWith("]");
      if (hasOpen !== hasClose) return val;
      const cleaned = (hasOpen && hasClose ? trimmed.slice(1, -1) : trimmed)
        .trim()
        .replace(/,\s*$/, "");
      if (cleaned.length > 0) {
        const parts = cleaned.split(",").map((s) => s.trim());
        if (parts.some((s) => s.length === 0)) return val;
        return parts.map(coerceNumber);
      }
    }
  } else if (isNumericTypedArray(val)) {
    return Array.from(val).map(coerceNumber);
  } else if (isBigIntTypedArray(val)) {
    return Array.from(val).map(coerceNumber);
  } else if (isBinaryBufferOrView(val)) {
    try {
      const bytes = isRawArrayBuffer(val)
        ? new Uint8Array(val)
        : new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
      const str =
        bytes.byteLength > 10 * 1024 * 1024
          ? new TextDecoder().decode(bytes.subarray(0, 1024))
          : new TextDecoder().decode(bytes);
      try {
        const parsed: unknown = JSON.parse(str);
        if (Array.isArray(parsed)) {
          return (parsed as unknown[]).map(coerceNumber);
        }
        return val;
      } catch {
        const isPrintableAscii = /^[\x20-\x7E]*$/.test(str);
        if (isPrintableAscii && !str.includes("\uFFFD")) {
          return val;
        }
      }
      const buffer = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      );
      const floatArray = new Float32Array(buffer);
      if (floatArray.length > 0) return Array.from(floatArray).map(coerceNumber);
    } catch {
      /* ignore */
    }
  }
  return val;
};

const stripSurroundingQuotes = (s: string): string =>
  s
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();

const coerceTechniques = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [];
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return (parsed as unknown[]).map((item) =>
            typeof item === "string"
              ? stripSurroundingQuotes(item).toLowerCase()
              : String(item),
          );
        }
      } catch {
        /* ignore */
      }
    }
    if (trimmed.includes(",")) {
      return trimmed
        .split(",")
        .map((s) => stripSurroundingQuotes(s).toLowerCase())
        .filter(Boolean);
    }
    return [stripSurroundingQuotes(trimmed).toLowerCase()];
  }
  if (
    Array.isArray(val) ||
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>).map((item) =>
      typeof item === "string"
        ? stripSurroundingQuotes(item).toLowerCase()
        : String(item),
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

const normalizeWherePolymorphism = (res: Record<string, unknown>): void => {
  if (res["conditions"] === undefined) {
    res["conditions"] = res["condition"] ?? res["filter"];
  }
  if (res["whereClause"] === undefined && res["where"] !== undefined) {
    res["whereClause"] = res["where"];
  }
  if (typeof res["conditions"] === "string") {
    const trimmed = res["conditions"].trim();
    if (trimmed !== "") {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed) || isRecord(parsed)) {
          res["conditions"] = parsed;
        } else {
          res["whereClause"] = res["conditions"];
          delete res["conditions"];
        }
      } catch {
        res["whereClause"] = res["conditions"];
        delete res["conditions"];
      }
    }
  } else if (
    res["whereClause"] !== undefined &&
    (Array.isArray(res["whereClause"]) || isRecord(res["whereClause"]))
  ) {
    res["conditions"] = res["whereClause"];
    delete res["whereClause"];
  }
};

const pickAliasValue = (...vals: unknown[]): unknown => {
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

const qualifyWithSchema = (
  rawSchema: unknown,
  rawIdentifier: unknown,
): unknown => {
  if (
    typeof rawSchema === "string" &&
    typeof rawIdentifier === "string" &&
    rawIdentifier.trim() !== "" &&
    splitUnquotedDots(rawIdentifier.trim()).length === 1
  ) {
    const sTrim = stripSurroundingQuotes(rawSchema.trim()).trim();
    const tTrim = rawIdentifier.trim();
    if (sTrim === "") return `"".${tTrim}`;
    const isSimpleSchema = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(sTrim);
    const isSimpleTable = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tTrim);
    const isQuotedTable =
      (tTrim.startsWith('"') && tTrim.endsWith('"')) ||
      (tTrim.startsWith("`") && tTrim.endsWith("`")) ||
      (tTrim.startsWith("'") && tTrim.endsWith("'")) ||
      (tTrim.startsWith("[") && tTrim.endsWith("]"));
    if (isSimpleSchema && (isSimpleTable || isQuotedTable)) {
      return `${sTrim}.${tTrim}`;
    }
    const qSchema = `"${sTrim.replace(/"/g, '""')}"`;
    const qTable = isQuotedTable ? tTrim : `"${tTrim.replace(/"/g, '""')}"`;
    return `${qSchema}.${qTable}`;
  }
  return rawIdentifier;
};

const unwrapSingleColumnValue = (rawCol: unknown): unknown => {
  if (
    rawCol instanceof Set ||
    Object.prototype.toString.call(rawCol) === "[object Set]"
  ) {
    const arr = Array.from(rawCol as Iterable<unknown>);
    if (arr.length === 1 && typeof arr[0] === "string") {
      return arr[0];
    }
  } else if (
    Array.isArray(rawCol) &&
    rawCol.length === 1 &&
    typeof rawCol[0] === "string"
  ) {
    return rawCol[0];
  } else if (typeof rawCol === "string") {
    const trimmed = rawCol.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.length === 1 &&
          typeof parsed[0] === "string"
        ) {
          return parsed[0];
        }
      } catch {
        // Preserve bracket-quoted identifier (e.g., "[col]")
      }
    }
  }
  return rawCol;
};

const deriveTableFromQualifiedColumn = (
  rawTable: unknown,
  column: unknown,
): { table: unknown; column: unknown } => {
  if (
    (rawTable === undefined || rawTable === null) &&
    typeof column === "string" &&
    column.includes(".")
  ) {
    const trimmedCol = column.trim();
    let dotParts = splitUnquotedDots(trimmedCol);
    if (
      dotParts.length === 1 &&
      stripSurroundingQuotes(trimmedCol) !== trimmedCol
    ) {
      dotParts = splitUnquotedDots(stripSurroundingQuotes(trimmedCol).trim());
    }
    if (
      dotParts.length === 2 &&
      dotParts[0] !== undefined &&
      dotParts[0] !== "" &&
      dotParts[1] !== undefined &&
      dotParts[1] !== ""
    ) {
      return { table: dotParts[0], column: dotParts[1] };
    }
    if (
      dotParts.length === 3 &&
      dotParts[0] !== undefined &&
      dotParts[0] !== "" &&
      dotParts[1] !== undefined &&
      dotParts[1] !== "" &&
      dotParts[2] !== undefined &&
      dotParts[2] !== ""
    ) {
      return { table: `${dotParts[0]}.${dotParts[1]}`, column: dotParts[2] };
    }
  }
  if (
    (column === undefined || column === null) &&
    typeof rawTable === "string" &&
    rawTable.includes(".")
  ) {
    const trimmedTbl = rawTable.trim();
    let dotParts = splitUnquotedDots(trimmedTbl);
    if (
      dotParts.length === 1 &&
      stripSurroundingQuotes(trimmedTbl) !== trimmedTbl
    ) {
      dotParts = splitUnquotedDots(stripSurroundingQuotes(trimmedTbl).trim());
    }
    if (
      dotParts.length === 2 &&
      dotParts[0] !== undefined &&
      dotParts[0] !== "" &&
      dotParts[1] !== undefined &&
      dotParts[1] !== "" &&
      !["main", "temp"].includes(
        stripSurroundingQuotes(dotParts[0]).toLowerCase(),
      )
    ) {
      return { table: dotParts[0], column: dotParts[1] };
    }
    if (
      dotParts.length === 3 &&
      dotParts[0] !== undefined &&
      dotParts[0] !== "" &&
      dotParts[1] !== undefined &&
      dotParts[1] !== "" &&
      dotParts[2] !== undefined &&
      dotParts[2] !== ""
    ) {
      return { table: `${dotParts[0]}.${dotParts[1]}`, column: dotParts[2] };
    }
  }
  return { table: rawTable, column };
};

const resolveFuzzyMatchAliases = (val: unknown): unknown => {
  if (isRecord(val)) {
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      res[k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase())] = v;
    }
    const rawSchema = pickAliasValue(
      res["schema"],
      res["database"],
      res["db"],
      res["alias"],
    );
    const rawTable = pickAliasValue(
      res["table"],
      res["tableName"],
      res["name"],
      res["tbl"],
    );
    const rawColumn = unwrapSingleColumnValue(
      pickAliasValue(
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
    const derived = deriveTableFromQualifiedColumn(rawTable, rawColumn);
    const table = qualifyWithSchema(rawSchema, derived.table);
    const column = derived.column;
    const search = pickAliasValue(
      res["search"],
      res["query"],
      res["searchTerm"],
      res["term"],
      res["pattern"],
      res["text"],
      res["value"],
    );
    const maxDistance = pickAliasValue(
      res["maxDistance"],
      res["distance"],
      res["maxDist"],
      res["editDistance"],
      res["threshold"],
    );
    const tokenize = pickAliasValue(
      res["tokenize"],
      res["tokenized"],
      res["splitWords"],
    );
    const limit = pickAliasValue(
      res["limit"],
      res["maxResults"],
      res["maxRows"],
      res["topK"],
    );
    const offset = pickAliasValue(res["offset"], res["skip"]);

    if (table !== undefined) res["table"] = table;
    if (column !== undefined) res["column"] = column;
    if (search !== undefined) res["search"] = search;
    if (maxDistance !== undefined) res["maxDistance"] = maxDistance;
    if (tokenize !== undefined) res["tokenize"] = tokenize;
    if (limit !== undefined) res["limit"] = limit;
    if (offset !== undefined) res["offset"] = offset;
    normalizeWherePolymorphism(res);
    return res;
  }
  return val;
};

const resolvePhoneticMatchAliases = (val: unknown): unknown => {
  if (isRecord(val)) {
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      res[k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase())] = v;
    }
    const rawSchema = pickAliasValue(
      res["schema"],
      res["database"],
      res["db"],
      res["alias"],
    );
    const rawTable = pickAliasValue(
      res["table"],
      res["tableName"],
      res["name"],
      res["tbl"],
    );
    const rawColumn = unwrapSingleColumnValue(
      pickAliasValue(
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
    const derived = deriveTableFromQualifiedColumn(rawTable, rawColumn);
    const table = qualifyWithSchema(rawSchema, derived.table);
    const column = derived.column;
    const search = pickAliasValue(
      res["search"],
      res["query"],
      res["searchTerm"],
      res["term"],
      res["pattern"],
      res["text"],
      res["value"],
    );
    const algorithm = pickAliasValue(
      res["algorithm"],
      res["algo"],
      res["phoneticAlgorithm"],
      res["method"],
      res["type"],
      res["mode"],
    );
    const includeRowData = pickAliasValue(
      res["includeRowData"],
      res["includeRow"],
      res["returnRowData"],
      res["fullRow"],
    );
    const limit = pickAliasValue(
      res["limit"],
      res["maxResults"],
      res["maxRows"],
      res["topK"],
    );
    const offset = pickAliasValue(res["offset"], res["skip"]);

    if (table !== undefined) res["table"] = table;
    if (column !== undefined) res["column"] = column;
    if (search !== undefined) res["search"] = search;
    if (algorithm !== undefined) res["algorithm"] = algorithm;
    if (includeRowData !== undefined) res["includeRowData"] = includeRowData;
    if (limit !== undefined) res["limit"] = limit;
    if (offset !== undefined) res["offset"] = offset;
    normalizeWherePolymorphism(res);
    return res;
  }
  return val;
};

export const FuzzyMatchSchema = z.preprocess(
  resolveFuzzyMatchAliases,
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
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Column to search"),
    columnName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for column"),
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
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(10)),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Offset for pagination"),
    ),
  }),
);

export const PhoneticMatchSchema = z.preprocess(
  resolvePhoneticMatchAliases,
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
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Column to search"),
    columnName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for column"),
    search: z.string().max(1000, "Search string is too long").describe("Search string"),
    algorithm: z
      .preprocess(nullToUndefined, z.string().optional().default("soundex"))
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
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      res[k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase())] = v;
    }
    const rawSchema = pickAliasValue(
      res["schema"],
      res["database"],
      res["db"],
      res["alias"],
    );
    const rawTable = pickAliasValue(
      res["table"],
      res["tableName"],
      res["name"],
      res["tbl"],
    );
    const rawColumn = unwrapSingleColumnValue(
      pickAliasValue(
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
    const derived = deriveTableFromQualifiedColumn(rawTable, rawColumn);
    const table = qualifyWithSchema(rawSchema, derived.table);
    const column = derived.column;
    const searchTerm = pickAliasValue(
      res["searchTerm"],
      res["query"],
      res["search"],
      res["term"],
      res["q"],
      res["text"],
      res["value"],
    );
    const techniques = pickAliasValue(
      res["techniques"],
      res["technique"],
      res["methods"],
      res["method"],
    );
    const fuzzyThreshold = pickAliasValue(
      res["fuzzyThreshold"],
      res["threshold"],
      res["minSimilarity"],
      res["similarityThreshold"],
    );
    const includeFacets = pickAliasValue(
      res["includeFacets"],
      res["facets"],
      res["returnFacets"],
    );
    const limit = pickAliasValue(
      res["limit"],
      res["maxResults"],
      res["maxRows"],
      res["topK"],
    );
    const offset = pickAliasValue(res["offset"], res["skip"]);

    if (table !== undefined) res["table"] = table;
    if (column !== undefined) res["column"] = column;
    if (searchTerm !== undefined) res["searchTerm"] = searchTerm;
    if (techniques !== undefined) res["techniques"] = techniques;
    if (fuzzyThreshold !== undefined) res["fuzzyThreshold"] = fuzzyThreshold;
    if (includeFacets !== undefined) res["includeFacets"] = includeFacets;
    if (limit !== undefined) res["limit"] = limit;
    if (offset !== undefined) res["offset"] = offset;
    normalizeWherePolymorphism(res);
    return res;
  }
  return val;
};

export const AdvancedSearchSchema = z.preprocess(
  resolveAdvancedSearchAliases,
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
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Column to search"),
    columnName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for column"),
    searchTerm: z.string().max(1000, "Search term is too long").describe("Search term"),
    query: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for searchTerm"),
    search: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for searchTerm"),
    techniques: z
      .preprocess(
        coerceTechniques,
        z
          .array(z.string())
          .min(1, "techniques cannot be empty")
          .optional()
          .default(["exact", "fuzzy", "phonetic"]),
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
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(100)),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Offset for pagination"),
    ),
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
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      res[k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase())] = v;
    }
    const rawSchema = pickAliasValue(
      res["schema"],
      res["database"],
      res["db"],
      res["alias"],
    );
    const rawTable = pickAliasValue(
      res["table"],
      res["tableName"],
      res["name"],
      res["tbl"],
    );
    const query = pickAliasValue(
      res["query"],
      res["searchTerm"],
      res["search"],
      res["text"],
      res["term"],
      res["q"],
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
    const rawFtsTable = pickAliasValue(
      res["ftsTable"],
      res["fts"],
      res["ftsIndex"],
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
    const metric = pickAliasValue(
      res["metric"],
      res["distanceMetric"],
      res["similarityMetric"],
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

const SENTIMENT_OPTIONAL_NULLABLE_KEYS = new Set([
  "text",
  "table",
  "tableName",
  "name",
  "tbl",
  "column",
  "columnName",
  "col",
  "field",
  "columns",
  "columnNames",
  "cols",
  "fields",
  "returnWords",
  "words",
  "includeWords",
  "matchedWords",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
  "limit",
  "maxResults",
  "maxRows",
  "topK",
  "offset",
  "skip",
  "schema",
  "database",
  "db",
  "alias",
]);

const resolveSentimentAliases = (val: unknown): unknown => {
  if (isRecord(val)) {
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      const camelKey = k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase());
      if (v === null && SENTIMENT_OPTIONAL_NULLABLE_KEYS.has(camelKey)) {
        continue;
      }
      res[camelKey] = v;
    }
    const rawSchema = pickAliasValue(
      res["schema"],
      res["database"],
      res["db"],
      res["alias"],
    );
    const rawTable = pickAliasValue(
      res["table"],
      res["tableName"],
      res["name"],
      res["tbl"],
    );
    const rawColumn = unwrapSingleColumnValue(
      pickAliasValue(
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
    const derived =
      res["text"] === undefined
        ? deriveTableFromQualifiedColumn(
            typeof rawTable === "string" && rawTable.trim() === ""
              ? undefined
              : rawTable,
            rawColumn,
          )
        : { table: rawTable, column: rawColumn };
    const table = qualifyWithSchema(
      rawSchema,
      derived.table === undefined && rawTable !== undefined
        ? rawTable
        : derived.table,
    );
    const column = derived.column;
    const returnWords =
      res["returnWords"] ?? res["words"] ?? res["includeWords"] ?? res["matchedWords"];
    const limit = res["limit"] ?? res["maxResults"] ?? res["maxRows"] ?? res["topK"];
    const offset = res["offset"] ?? res["skip"];

    if (table !== undefined) res["table"] = table;
    if (column !== undefined) res["column"] = column;
    if (returnWords !== undefined) res["returnWords"] = returnWords;
    if (limit !== undefined) res["limit"] = limit;
    if (offset !== undefined) res["offset"] = offset;
    normalizeWherePolymorphism(res);
    return res;
  }
  return val;
};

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
    limit: z.preprocess(coerceNumber, z.number().int().nonnegative().max(1000).optional().default(100)),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Offset for pagination"),
    ),
  }).refine(data => {
    const hasText = data.text !== undefined;
    const hasTable = data.table !== undefined && data.table.trim().length > 0;
    const hasColumn = data.column !== undefined && data.column.trim().length > 0;
    const hasAnyTableOrColumnArg = data.table !== undefined || data.column !== undefined;
    return (hasText && !hasAnyTableOrColumnArg) || (!hasText && hasTable && hasColumn);
  }, {
    message: "Must provide EITHER 'text' OR both 'table' and 'column', but not both",
    path: []
  })
);

const FTS_HEADLINE_OPTIONAL_NULLABLE_KEYS = new Set([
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
  "column",
  "columnName",
  "col",
  "field",
  "columns",
  "columnNames",
  "cols",
  "fields",
  "startSel",
  "startMarker",
  "openTag",
  "startTag",
  "stopSel",
  "stopMarker",
  "endSel",
  "closeTag",
  "stopTag",
  "snippetWords",
  "maxWords",
  "maxTokens",
  "words",
  "tokens",
  "snippetTokens",
  "contextWords",
  "limit",
  "maxResults",
  "maxRows",
  "topK",
  "offset",
  "skip",
  "includeRowData",
  "includeRow",
  "returnRowData",
  "fullRow",
]);

const resolveTableAlias = (val: unknown): unknown => {
  if (isRecord(val)) {
    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(val)) {
      const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
        letter.toUpperCase(),
      );
      if (value === null && FTS_HEADLINE_OPTIONAL_NULLABLE_KEYS.has(camelKey)) {
        continue;
      }
      if (normalized[camelKey] === undefined) {
        normalized[camelKey] = value;
      }
    }
    const curTable = normalized["table"];
    const table =
      (typeof curTable === "string" && curTable.trim() === ""
        ? undefined
        : curTable) ??
      normalized["tableName"] ??
      normalized["ftsTable"] ??
      normalized["name"] ??
      normalized["tbl"];
    const curQuery = normalized["query"];
    const query =
      (typeof curQuery === "string" && curQuery.trim() === ""
        ? undefined
        : curQuery) ??
      normalized["search"] ??
      normalized["searchTerm"] ??
      normalized["term"] ??
      normalized["q"] ??
      normalized["text"] ??
      normalized["match"];
    const unwrapSingleColumnValue = (rawVal: unknown): unknown => {
      const unwrapped =
        rawVal instanceof Set ||
        Object.prototype.toString.call(rawVal) === "[object Set]"
          ? Array.from(rawVal as Iterable<unknown>)
          : rawVal;
      if (typeof unwrapped === "string") {
        const trimmed = unwrapped.trim();
        if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
          try {
            const parsed: unknown = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
              return parsed.length === 1 && typeof parsed[0] === "string"
                ? parsed[0]
                : parsed.length === 0
                  ? ""
                  : parsed;
            }
          } catch {
            return unwrapped;
          }
        }
        return unwrapped;
      }
      if (Array.isArray(unwrapped)) {
        return unwrapped.length === 1 && typeof unwrapped[0] === "string"
          ? unwrapped[0]
          : unwrapped.length === 0
            ? ""
            : unwrapped;
      }
      return unwrapped;
    };
    const rawColumn = pickAliasValue(
      unwrapSingleColumnValue(normalized["column"]),
      unwrapSingleColumnValue(normalized["columnName"]),
      unwrapSingleColumnValue(normalized["col"]),
      unwrapSingleColumnValue(normalized["field"]),
      unwrapSingleColumnValue(normalized["columns"]),
      unwrapSingleColumnValue(normalized["columnNames"]),
      unwrapSingleColumnValue(normalized["cols"]),
      unwrapSingleColumnValue(normalized["fields"]),
    );
    let effectiveTable = table;
    let column = rawColumn;
    if (
      (effectiveTable === undefined || effectiveTable === null) &&
      typeof rawColumn === "string" &&
      rawColumn.includes(".")
    ) {
      const derived = deriveTableFromQualifiedColumn(undefined, rawColumn);
      effectiveTable = derived.table;
      column = derived.column;
    }
    const startSel =
      normalized["startSel"] ??
      normalized["startMarker"] ??
      normalized["openTag"] ??
      normalized["startTag"];
    const stopSel =
      normalized["stopSel"] ??
      normalized["stopMarker"] ??
      normalized["endSel"] ??
      normalized["closeTag"] ??
      normalized["stopTag"];
    const snippetWords =
      normalized["snippetWords"] ??
      normalized["maxWords"] ??
      normalized["maxTokens"] ??
      normalized["words"] ??
      normalized["tokens"] ??
      normalized["snippetTokens"] ??
      normalized["contextWords"];
    const includeRowData =
      normalized["includeRowData"] ??
      normalized["includeRow"] ??
      normalized["returnRowData"] ??
      normalized["fullRow"];
    const limit =
      normalized["limit"] ??
      normalized["maxResults"] ??
      normalized["maxRows"] ??
      normalized["topK"];
    const offset = normalized["offset"] ?? normalized["skip"];
    const schema = pickAliasValue(
      normalized["schema"],
      normalized["db"],
      normalized["database"],
      normalized["alias"],
    );

    const res: Record<string, unknown> = { ...normalized };
    if (effectiveTable !== undefined) res["table"] = effectiveTable;
    if (query !== undefined) res["query"] = query;
    if (column !== undefined) res["column"] = column;
    if (startSel !== undefined) res["startSel"] = startSel;
    if (stopSel !== undefined) res["stopSel"] = stopSel;
    if (snippetWords !== undefined) res["snippetWords"] = snippetWords;
    if (includeRowData !== undefined) res["includeRowData"] = includeRowData;
    if (limit !== undefined) res["limit"] = limit;
    if (offset !== undefined) res["offset"] = offset;
    if (schema !== undefined) res["schema"] = schema;
    return res;
  }
  return val;
};

export const FtsHeadlineSchema = z.preprocess(
  resolveTableAlias,
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS5 table name"),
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
    column: z
      .string()
      .min(1, "Column name cannot be empty")
      .refine((c) => c.trim().length > 0, "Column name cannot be empty")
      .optional()
      .describe("Specific FTS column to highlight (default: column 0)"),
    startSel: z
      .string()
      .max(100, "Marker too long")
      .refine((s) => !s.includes("\x00"), "Marker cannot contain null bytes")
      .optional()
      .default("<b>")
      .describe("Start highlight marker"),
    stopSel: z
      .string()
      .max(100, "Marker too long")
      .refine((s) => !s.includes("\x00"), "Marker cannot contain null bytes")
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
    offset: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Offset for pagination"),
    ),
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

