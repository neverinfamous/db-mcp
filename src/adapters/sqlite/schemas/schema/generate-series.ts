import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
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

export const GenerateSeriesSchema = z.object({
  start: z.preprocess(coerceNumber, z.number().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).describe("Start value")),
  stop: z.preprocess(
    coerceNumber,
    z
      .number()
      .min(Number.MIN_SAFE_INTEGER)
      .max(Number.MAX_SAFE_INTEGER)
      .optional()
      .default(4294967295)
      .describe("Stop value (default: 4294967295)")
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
  limit: z.preprocess(
    coerceNumber,
    z
      .number()
      .min(1)
      .max(1000)
      .optional()
      .default(100)
      .describe("Maximum number of values to return (default: 100, max: 1000)"),
  ),
});

export type GenerateSeriesInput = z.infer<typeof GenerateSeriesSchema>;

