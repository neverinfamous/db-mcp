import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

const unwrapSingleValue = (v: unknown): unknown => {
  if (
    v instanceof Set ||
    Object.prototype.toString.call(v) === "[object Set]"
  ) {
    const arr = Array.from(v as Iterable<unknown>);
    return arr.length === 1 ? arr[0] : v;
  }
  if (Array.isArray(v) && v.length === 1) {
    return v[0];
  }
  return v;
};

const coerceNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleValue(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (val >= MIN_SAFE_BIG && val <= MAX_SAFE_BIG) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
    if (trimmed === "") return undefined;
    if (/^0[xbo]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

const coerceBoolean = (rawVal: unknown): unknown => {
  const val = unwrapSingleValue(rawVal);
  if (val === null) return undefined;
  if (val === 1 || val === 1n) return true;
  if (val === 0 || val === 0n) return false;
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") return true;
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off") return false;
  }
  return val;
};

const coerceEnumValues =
  (allowed: readonly string[]) =>
  (rawVal: unknown): unknown => {
    const val = unwrapSingleValue(rawVal);
    if (val === null) return undefined;
    if (typeof val === "string") {
      const lower = val
        .trim()
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim()
        .toLowerCase();
      if (lower === "") return undefined;
      if (lower === "ascending" && allowed.includes("asc")) return "asc";
      if (lower === "descending" && allowed.includes("desc")) return "desc";
      return allowed.includes(lower) ? lower : val;
    }
    return val;
  };

const splitCsvOutsideQuotes = (trimmed: string): string[] | null => {
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  let bracketDepth = 0;
  let hasUnquotedComma = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (ch === quoteChar) {
        if (trimmed[i + 1] === quoteChar) {
          current += trimmed[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quoteChar = ch;
      current += ch;
    } else if (ch === "[") {
      bracketDepth++;
      current += ch;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
      current += ch;
    } else if (ch === "," && bracketDepth === 0) {
      hasUnquotedComma = true;
      const item = current.trim();
      if (item !== "") parts.push(item);
      current = "";
    } else {
      current += ch;
    }
  }

  if (!hasUnquotedComma) return null;
  const last = current.trim();
  if (last !== "") parts.push(last);
  return parts;
};

const coerceSelectColumns = (val: unknown): unknown => {
  if (val === null) return undefined;
  const expandSelectColItem = (item: unknown): unknown[] => {
    if (
      item instanceof Set ||
      Object.prototype.toString.call(item) === "[object Set]"
    ) {
      return Array.from(item as Iterable<unknown>).flatMap(expandSelectColItem);
    }
    if (Array.isArray(item)) {
      return (item as unknown[]).flatMap(expandSelectColItem);
    }
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (Array.isArray(parsed)) return parsed;
        } catch {
          /* ignore */
        }
      }
      const csvParts = splitCsvOutsideQuotes(trimmed);
      if (csvParts !== null) {
        return csvParts;
      }
    }
    return [item];
  };
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>).flatMap(expandSelectColItem);
  }
  if (Array.isArray(val)) {
    return (val as unknown[]).flatMap(expandSelectColItem);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [];
    return expandSelectColItem(trimmed);
  }
  return val;
};

const StatsRowRecordSchema = z.record(z.string(), z.unknown());

/**
 * Integer aggregates outside ±(2^53 - 1) are returned as exact decimal strings
 * to avoid IEEE-754 precision loss; all other values are plain numbers.
 */
const ExactNumericSchema = z.union([z.number(), z.string()]);

export const StatsBasicOutputSchema = z
  .object({
    success: z.boolean(),
    column: z.string().optional(),
    stats: z
      .object({
        count: z.number(),
        sum: ExactNumericSchema.nullable(),
        avg: z.number().nullable(),
        min: ExactNumericSchema.nullable(),
        max: ExactNumericSchema.nullable(),
        range: ExactNumericSchema.nullable(),
      })
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StatsCountOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    distinct: z.boolean().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StatsGroupByOutputSchema = z
  .object({
    success: z.boolean(),
    statistic: z.string().optional(),
    rowCount: z.number().optional(),
    results: z.array(StatsRowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StatsTopNOutputSchema = z
  .object({
    success: z.boolean(),
    column: z.string().optional(),
    direction: z.string().optional(),
    count: z.number().optional(),
    rows: z.array(StatsRowRecordSchema).optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StatsDistinctOutputSchema = z
  .object({
    success: z.boolean(),
    column: z.string().optional(),
    distinctCount: z.number().optional(),
    values: z.array(z.unknown()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StatsSummaryOutputSchema = z
  .object({
    success: z.boolean(),
    table: z.string().optional(),
    summaries: z
      .array(
        z.object({
          column: z.string(),
          count: z.number().optional(),
          avg: z.number().nullable().optional(),
          min: ExactNumericSchema.nullable().optional(),
          max: ExactNumericSchema.nullable().optional(),
          error: z.string().optional(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const nullToUndefined = (v: unknown): unknown => {
  const unwrapped = unwrapSingleValue(v);
  return unwrapped === null ? undefined : unwrapped;
};
const nullOrBlankToUndefined = (v: unknown): unknown => {
  const unwrapped = unwrapSingleValue(v);
  return unwrapped === null ||
    (typeof unwrapped === "string" &&
      unwrapped
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim() === "")
    ? undefined
    : unwrapped;
};

export const BasicStatsSchema = z.object({
  table: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Table name"),
  tableName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for table name"),
  column: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Numeric column for statistics"),
  columnName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for column name"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess(nullToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
});

export const StatsCountSchema = z.object({
  table: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Table name"),
  tableName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for table name"),
  column: z
    .preprocess(
      (val) => {
        const u = unwrapSingleValue(val);
        return u === null ? undefined : u === 1 || u === 1n ? "1" : u;
      },
      z.string().trim().min(1).optional(),
    )
    .describe("Column to count (default: *)"),
  columnName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for column name"),
  distinct: z.preprocess((v) => coerceBoolean(unwrapSingleValue(v)), z.boolean().optional().default(false).describe("Whether to count only distinct values")),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess(nullToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
});

export const GroupByStatsSchema = z.object({
  table: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Table name"),
  tableName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for table name"),
  valueColumn: z
    .preprocess(
      (rawVal) => {
        const val = unwrapSingleValue(rawVal);
        return val === null ||
          (typeof val === "string" &&
            val
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim() === "")
          ? undefined
          : val === 1 || val === 1n
            ? "1"
            : val;
      },
      z.string().trim().min(1).optional(),
    )
    .describe("Column for statistical value"),
  column: z
    .preprocess(
      (rawVal) => {
        const val = unwrapSingleValue(rawVal);
        return val === null ||
          (typeof val === "string" &&
            val
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim() === "")
          ? undefined
          : val === 1 || val === 1n
            ? "1"
            : val;
      },
      z.string().trim().min(1).optional(),
    )
    .describe("Alias for valueColumn"),
  groupByColumn: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Column to group by"),
  groupBy: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for groupByColumn"),
  stat: z
    .preprocess(nullOrBlankToUndefined, z.string().optional())
    .describe("Statistic type: 'sum', 'avg', 'min', 'max', or 'count' (default: 'count')"),
  statistic: z.preprocess(nullOrBlankToUndefined, z.string().optional()).describe("Alias for stat"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess(nullToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
  orderBy: z.preprocess(
    (v) => coerceEnumValues(["value", "group"])(nullToUndefined(v)),
    z.enum(["value", "group"]).optional().default("group").describe("Sort by 'group' name or statistical 'value'"),
  ),
  orderDirection: z.preprocess(
    (v) => coerceEnumValues(["asc", "desc"])(nullToUndefined(v)),
    z.enum(["asc", "desc"]).optional().default("desc").describe("Order direction: 'asc' or 'desc'"),
  ),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(100).describe("Maximum number of groups to return")),
});

export const TopNSchema = z.object({
  table: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Table name"),
  tableName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for table name"),
  column: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Column to rank"),
  columnName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for column name"),
  n: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(1000).optional().default(10).describe("Number of top values"),
  ),
  orderDirection: z.preprocess(
    coerceEnumValues(["asc", "desc"]),
    z.enum(["asc", "desc"]).optional().default("desc").describe("Order direction: 'asc' or 'desc'"),
  ),
  direction: z.preprocess(
    coerceEnumValues(["asc", "desc"]),
    z.enum(["asc", "desc"]).optional(),
  ).describe("Alias for orderDirection"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess(nullOrBlankToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
  selectColumns: z
    .preprocess(
      coerceSelectColumns,
      z.array(z.string().trim().min(1)).min(1).max(100).optional(),
    )
    .describe("Columns to include in result (default: all columns)"),
});

export const DistinctValuesSchema = z.object({
  table: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Table name"),
  tableName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for table name"),
  column: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Column to get distinct values"),
  columnName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for column name"),
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(100).describe("Maximum number of distinct values to return")),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess(nullOrBlankToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
});

export const SummaryStatsSchema = z.object({
  table: z.preprocess(unwrapSingleValue, z.string().trim().min(1)).describe("Table name"),
  tableName: z.preprocess(nullOrBlankToUndefined, z.string().trim().min(1).optional()).describe("Alias for table name"),
  columns: z
    .preprocess(
      coerceSelectColumns,
      z.array(z.string().trim().min(1)).min(1).max(100).optional(),
    )
    .describe("Columns to summarize (default: all numeric)"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess(nullOrBlankToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
});

export type BasicStatsInput = z.infer<typeof BasicStatsSchema>;

export type StatsCountInput = z.infer<typeof StatsCountSchema>;

export type GroupByStatsInput = z.infer<typeof GroupByStatsSchema>;

export type TopNInput = z.infer<typeof TopNSchema>;

export type DistinctValuesInput = z.infer<typeof DistinctValuesSchema>;

export type SummaryStatsInput = z.infer<typeof SummaryStatsSchema>;

