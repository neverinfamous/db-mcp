import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  preprocessConcatToolInput,
  preprocessSplitToolInput,
} from "./split-concat-preprocess.js";

export {
  INVALID_SPLIT_CONCAT_INPUT,
  preprocessConcatToolInput,
  preprocessSplitToolInput,
} from "./split-concat-preprocess.js";

const unwrapSingleElement = (val: unknown): unknown => {
  if (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") {
    const arr = Array.from(val as Iterable<unknown>);
    return arr.length === 1 ? arr[0] : val;
  }
  return Array.isArray(val) && val.length === 1 ? (val as unknown[])[0] : val;
};

export const coerceNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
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

export const coerceBoolean = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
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
    if (
      lower === "true" ||
      lower === "1" ||
      lower === "yes" ||
      lower === "on"
    )
      return true;
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    )
      return false;
    if (lower === "") return undefined;
  }
  return val;
};

export const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

export const splitTopLevelCommaList = (input: string): string[] => {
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

export const coerceConcatColumns = (val: unknown): unknown => {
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
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextStringOptional = z.preprocess(nullToUndefined, z.string().optional());
export const TextStringOrArrayOptional = z.preprocess(
  nullToUndefined,
  z.union([z.string(), z.array(z.string())]).optional(),
);
export const TextNonNegativeIntOptional = z.preprocess(
  coerceNumber,
  z.number().int().min(0).optional(),
);
export const TextLimitOptional = z.preprocess(
  coerceNumber,
  z.number().int().min(1).max(10000).optional(),
);
const TextMaxSplitsOptional = z.preprocess(
  coerceNumber,
  z.number().int().min(1).max(1000).optional(),
);
const TextBooleanOptional = z.preprocess(coerceBoolean, z.boolean().optional());
export const TextConditionsOptional = z.preprocess(
  normalizeConditions,
  z
    .array(WhereConditionSchema)
    .min(1, "conditions cannot be empty when provided")
    .optional(),
);

export const sharedSplitConcatRegistrationFields = {
  table: TextStringOptional.describe("Table name"),
  tableName: TextStringOptional.describe("Legacy alias for table"),
  name: TextStringOptional.describe("Alias for table"),
  tbl: TextStringOptional.describe("Alias for table"),
  schema: TextStringOptional.describe(
    "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
  ),
  database: TextStringOptional.describe("Alias for schema"),
  db: TextStringOptional.describe("Alias for schema"),
  alias: TextStringOptional.describe("Alias for schema"),
  conditions: TextConditionsOptional.describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: TextStringOptional.describe("Deprecated: Use conditions instead"),
  where: z.unknown().optional().describe("Alias for whereClause or conditions"),
  limit: TextLimitOptional.describe("Maximum number of rows to return"),
  maxResults: TextLimitOptional.describe("Alias for limit"),
  maxRows: TextLimitOptional.describe("Alias for limit"),
  topK: TextLimitOptional.describe("Alias for limit"),
  offset: TextNonNegativeIntOptional.describe("Offset for pagination"),
  skip: TextNonNegativeIntOptional.describe("Alias for offset"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_split`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const TextSplitSchema = z
  .object({
    ...sharedSplitConcatRegistrationFields,
    column: TextStringOptional.describe("Column to split"),
    columnName: TextStringOptional.describe("Legacy alias for column"),
    col: TextStringOptional.describe("Alias for column"),
    field: TextStringOptional.describe("Alias for column"),
    columns: TextStringOrArrayOptional.describe("Alias for column"),
    columnNames: TextStringOrArrayOptional.describe("Alias for column"),
    cols: TextStringOrArrayOptional.describe("Alias for column"),
    fields: TextStringOrArrayOptional.describe("Alias for column"),
    delimiter: TextStringOptional.describe("Delimiter string"),
    delim: TextStringOptional.describe("Alias for delimiter"),
    sep: TextStringOptional.describe("Alias for delimiter"),
    separator: TextStringOptional.describe("Alias for delimiter"),
    splitBy: TextStringOptional.describe("Alias for delimiter"),
    maxSplits: TextMaxSplitsOptional.describe(
      "Maximum number of splits per text value",
    ),
    maxParts: TextMaxSplitsOptional.describe("Alias for maxSplits"),
    trim: TextBooleanOptional.describe(
      "Whether to trim whitespace from split parts",
    ),
    trimParts: TextBooleanOptional.describe("Alias for trim"),
  })
  .strict();

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_concat`.
 */
export const TextConcatSchema = z
  .object({
    ...sharedSplitConcatRegistrationFields,
    columns: TextStringOrArrayOptional.describe("Columns to concatenate"),
    columnNames: TextStringOrArrayOptional.describe(
      "Legacy alias for columns",
    ),
    cols: TextStringOrArrayOptional.describe("Alias for columns"),
    fields: TextStringOrArrayOptional.describe("Alias for columns"),
    column: TextStringOptional.describe("Single-column alias for columns"),
    columnName: TextStringOptional.describe("Alias for columns"),
    col: TextStringOptional.describe("Alias for columns"),
    field: TextStringOptional.describe("Alias for columns"),
    separator: TextStringOptional.describe("Separator between values"),
    sep: TextStringOptional.describe("Alias for separator"),
    delim: TextStringOptional.describe("Alias for separator"),
    delimiter: TextStringOptional.describe("Alias for separator"),
  })
  .strict();

export const sharedSplitConcatPostFields = {
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  schema: z.string().optional().describe("Optional database schema alias"),
  conditions: TextConditionsOptional.describe("Optional WHERE conditions"),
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
  limit: z
    .preprocess(coerceNumber, z.number().int().min(1).max(10000).optional().default(100))
    .describe("Maximum number of rows to return"),
  offset: TextNonNegativeIntOptional.describe("Offset for pagination"),
};

export const TextSplitPostPreprocessSchema = z
  .object({
    ...sharedSplitConcatPostFields,
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Column to split"),
    delimiter: z.string().max(1000).describe("Delimiter string"),
    maxSplits: TextMaxSplitsOptional.describe(
      "Maximum number of splits per text value",
    ),
    trim: z
      .preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe("Whether to trim whitespace from split parts"),
  })
  .strict();

export const TextConcatPostPreprocessSchema = z
  .object({
    ...sharedSplitConcatPostFields,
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
    separator: z
      .preprocess(nullToUndefined, z.string().max(1000).optional().default(""))
      .describe("Separator between values"),
  })
  .strict();

export const TextSplitValidationSchema = z.preprocess(
  preprocessSplitToolInput,
  TextSplitPostPreprocessSchema,
);

export const TextConcatValidationSchema = z.preprocess(
  preprocessConcatToolInput,
  TextConcatPostPreprocessSchema,
);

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

export type TextSplitInput = z.infer<typeof TextSplitPostPreprocessSchema>;
export type TextConcatInput = z.infer<typeof TextConcatPostPreprocessSchema>;
export type TextReplaceInput = z.infer<typeof TextReplaceSchema>;
