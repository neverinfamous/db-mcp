import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";

const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") {
    return Number.isFinite(val)
      ? Object.is(val, -0)
        ? 0
        : val
      : String(val);
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return String(val);
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") return undefined;
    if (!/^[+-]?\d+$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) ? (Object.is(num, -0) ? 0 : num) : val;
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
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
    if (lower === "") return undefined;
  }
  return val;
};
const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;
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

const coerceConcatColumns = (val: unknown): unknown => {
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [val];
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        /* ignore */
      }
    }
    if (trimmed.includes(",")) {
      const splitParts = splitTopLevelCommaList(trimmed);
      if (splitParts.length > 1) {
        return splitParts;
      }
    }
    return [val];
  }
  return val;
};
export const TextNormalizeOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z
      .array(
        z.object({
          rowid: z.union([z.number(), z.string()]),
          original: z.string().nullable().optional(),
          normalized: z.string().nullable(),
          matches: z.boolean().optional(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextSplitOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z
      .array(
        z.object({
          rowid: z.union([z.number(), z.string()]),
          parts: z.array(z.string()),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextConcatOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z
      .array(
        z.object({
          rowid: z.union([z.number(), z.string()]),
          value: z.string(),
        })
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextTrimOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextCaseOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextSubstringOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextSplitSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("Column to split"),
  delimiter: z.string().max(1000).describe("Delimiter string"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z.preprocess(
    nullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(10000).optional().default(100)).describe("Maximum number of rows to return"),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Offset for pagination")),
  maxSplits: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().describe("Maximum number of splits per text value")),
  trim: z.preprocess(coerceBoolean, z.boolean().optional().default(false).describe("Whether to trim whitespace from split parts")),
  trimParts: z.preprocess(coerceBoolean, z.boolean().optional().describe("Alias for trim")),
});

export const TextConcatSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  columns: z
    .preprocess(
      coerceConcatColumns,
      z
        .array(
          z
            .string()
            .min(1, "Column name cannot be empty")
            .refine((c) => c.trim().length > 0, {
              message: "Column name cannot be empty",
            }),
        )
        .min(1)
        .max(100),
    )
    .describe("Columns to concatenate"),
  separator: z.preprocess(
    nullToUndefined,
    z
      .string()
      .max(1000)
      .optional()
      .default("")
      .describe("Separator between values"),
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
  whereClause: z.preprocess(
    nullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(10000).optional().default(100)).describe("Maximum number of rows to return"),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Offset for pagination")),
});

export const TextReplaceSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("Column to update"),
  tableName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for table")),
  columnName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for column")),
  search: z
    .string()
    .min(1, "Search string is required")
    .max(1000)
    .describe("Text to search for"),
  replacement: z.string().max(10000).describe("Replacement text"),
  searchPattern: z.preprocess(nullToUndefined, z.string().max(1000).optional().describe("Legacy alias for search")),
  replaceWith: z.preprocess(nullToUndefined, z.string().max(10000).optional().describe("Legacy alias for replacement")),
  conditions: z
    .preprocess(
      normalizeConditions,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z.preprocess(
    nullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  expectedVersion: z
    .preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .refine(
          (n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER,
          {
            message:
              "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
          },
        )
        .optional(),
    )
    .describe("Expected row version for optimistic concurrency control"),
});

export const TextTrimSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("Column to trim"),
  tableName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for table")),
  columnName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for column")),
  mode: z.preprocess(
    nullToUndefined,
    z
      .string()
      .optional()
      .default("both")
      .describe("Trim mode: 'both', 'left', or 'right'"),
  ),
  characters: z.preprocess(
    nullToUndefined,
    z
      .string()
      .max(1000)
      .optional()
      .describe("Characters to remove (default: whitespace)"),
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
  whereClause: z.preprocess(
    nullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(10000).optional().default(100)).describe("Maximum number of rows to return"),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Offset for pagination")),
});

export const TextCaseSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("Column to transform"),
  tableName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for table")),
  columnName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for column")),
  mode: z.string().describe("Case transformation: 'upper' or 'lower'"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z.preprocess(
    nullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(10000).optional().default(100)).describe("Maximum number of rows to return"),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Offset for pagination")),
});

export const TextSubstringSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("Column to extract from"),
  tableName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for table")),
  columnName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for column")),
  start: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(Number.MIN_SAFE_INTEGER)
      .max(Number.MAX_SAFE_INTEGER)
      .describe("Start position (1-indexed)"),
  ),
  length: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(Number.MIN_SAFE_INTEGER)
      .max(Number.MAX_SAFE_INTEGER)
      .optional()
      .describe("Number of characters"),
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
  whereClause: z.preprocess(
    nullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(10000).optional().default(100)).describe("Maximum number of rows to return"),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Offset for pagination")),
});

export const TextNormalizeSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("Column to normalize"),
  tableName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for table")),
  columnName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for column")),
  mode: z
    .string()
    .describe(
      "Normalization mode: 'nfc', 'nfd', 'nfkc', 'nfkd', 'strip_accents', or 'accents'",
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
  whereClause: z.preprocess(
    nullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(10000).optional().default(100)).describe("Maximum number of rows to return"),
  offset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().describe("Offset for pagination"),
  ),
});

export type TextSplitInput = z.infer<typeof TextSplitSchema>;

export type TextConcatInput = z.infer<typeof TextConcatSchema>;

export type TextReplaceInput = z.infer<typeof TextReplaceSchema>;

export type TextTrimInput = z.infer<typeof TextTrimSchema>;

export type TextCaseInput = z.infer<typeof TextCaseSchema>;

export type TextSubstringInput = z.infer<typeof TextSubstringSchema>;

export type TextNormalizeInput = z.infer<typeof TextNormalizeSchema>;

