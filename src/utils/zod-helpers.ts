/**
 * Shared Zod Schema Validation Helpers
 *
 * Cycle-free transform wrappers ensuring internal preprocessing sentinel
 * symbols never leak into Zod error messages ("received symbol").
 */

import { z } from "zod";

/**
 * Forward `safeParse` issues into a Zod `.transform()` refinement context and
 * return `z.NEVER`.
 */
export function forwardZodIssues(
  issues: readonly z.core.$ZodIssue[],
  ctx: z.RefinementCtx,
): typeof z.NEVER {
  for (const issue of issues) {
    ctx.addIssue({
      code: "custom",
      path: issue.path,
      message: issue.message,
    });
  }
  return z.NEVER;
}

/**
 * Wrap a preprocessor and post-preprocessing schema so sentinel rejection
 * emits a human-readable validation error instead of leaking `"received symbol"`.
 */
export function buildValidatedPreprocessSchema<TSchema extends z.ZodType>(
  preprocessFn: (raw: unknown) => unknown,
  invalidSentinel: symbol,
  postSchema: TSchema,
  invalidMessage = "Invalid parameters: expected a plain object with valid parameter values",
): z.ZodType<z.output<TSchema>> {
  return z.unknown().transform((raw, ctx): z.output<TSchema> => {
    const preprocessed = preprocessFn(raw);
    if (preprocessed === invalidSentinel) {
      ctx.addIssue({
        code: "custom",
        message: invalidMessage,
      });
      return z.NEVER;
    }
    const parsed = postSchema.safeParse(preprocessed);
    if (!parsed.success) {
      return forwardZodIssues(parsed.error.issues, ctx);
    }
    return parsed.data;
  });
}
