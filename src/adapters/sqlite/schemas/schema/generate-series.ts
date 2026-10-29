import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "bigint") {
    return Number(val);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "" || /^[+-]?0[xXbBoO]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    return isNaN(num) ? val : num;
  }
  return val;
};

const stripNullFields = (
  rec: Record<string, unknown>,
  keys: readonly string[],
): void => {
  for (const k of keys) {
    if (rec[k] === null) {
      rec[k] = undefined;
    }
  }
};

/**
 * sqlite_generate_series output
 */
export const GenerateSeriesOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    values: z.array(z.number()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const GenerateSeriesSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      from: "start",
      end: "stop",
      to: "stop",
      increment: "step",
      by: "step",
      stepSize: "step",
      maxResults: "limit",
      maxRows: "limit",
      max: "limit",
      count: "limit",
    });
    if (
      typeof resolved === "object" &&
      resolved !== null &&
      !Array.isArray(resolved)
    ) {
      const rec: Record<string, unknown> = { ...resolved };
      stripNullFields(rec, [
        "from",
        "stop",
        "end",
        "to",
        "step",
        "increment",
        "by",
        "stepSize",
        "limit",
        "maxResults",
        "maxRows",
        "max",
        "count",
      ]);
      return rec;
    }
    return resolved;
  },
  z.object({
    start: z.preprocess(
      coerceNumber,
      z
        .number()
        .min(Number.MIN_SAFE_INTEGER)
        .max(Number.MAX_SAFE_INTEGER)
        .describe("Start value"),
    ),
    from: z.preprocess(
      coerceNumber,
      z
        .number()
        .min(Number.MIN_SAFE_INTEGER)
        .max(Number.MAX_SAFE_INTEGER)
        .optional()
        .describe("Alias for start"),
    ),
    stop: z.preprocess(
      coerceNumber,
      z
        .number()
        .min(Number.MIN_SAFE_INTEGER)
        .max(Number.MAX_SAFE_INTEGER)
        .optional()
        .default(4294967295)
        .describe("Stop value (default: 4294967295)"),
    ),
    end: z.preprocess(
      coerceNumber,
      z
        .number()
        .min(Number.MIN_SAFE_INTEGER)
        .max(Number.MAX_SAFE_INTEGER)
        .optional()
        .describe("Alias for stop"),
    ),
    to: z.preprocess(
      coerceNumber,
      z
        .number()
        .min(Number.MIN_SAFE_INTEGER)
        .max(Number.MAX_SAFE_INTEGER)
        .optional()
        .describe("Alias for stop"),
    ),
    step: z.preprocess(
      coerceNumber,
      z
        .number()
        .min(Number.MIN_SAFE_INTEGER)
        .max(Number.MAX_SAFE_INTEGER)
        .refine((val) => val !== 0, { message: "Step cannot be zero" })
        .optional()
        .default(1)
        .describe("Step value"),
    ),
    increment: z.preprocess(
      coerceNumber,
      z
        .number()
        .min(Number.MIN_SAFE_INTEGER)
        .max(Number.MAX_SAFE_INTEGER)
        .refine((val) => val !== 0, { message: "Step cannot be zero" })
        .optional()
        .describe("Alias for step"),
    ),
    limit: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .max(1000)
        .optional()
        .default(100)
        .describe("Maximum number of values to return (default: 100, max: 1000)"),
    ),
    maxResults: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .max(1000)
        .optional()
        .describe("Alias for limit"),
    ),
    count: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .max(1000)
        .optional()
        .describe("Alias for limit"),
    ),
  }),
);

export type GenerateSeriesInput = z.infer<typeof GenerateSeriesSchema>;

