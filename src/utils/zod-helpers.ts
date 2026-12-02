/**
 * Shared Zod Schema Validation Helpers
 *
 * Cycle-free transform wrappers ensuring internal preprocessing sentinel
 * symbols never leak into Zod error messages ("received symbol").
 */

import { z } from "zod";
import { unquoteIdentifier } from "./identifiers-quoting.js";

/**
 * Field group check definition for rejecting blank or quoted-empty identifiers.
 */
export interface SchemaBlankStringCheck {
  keys: readonly string[];
  message: string;
}

/**
 * Returns `true` when `val` is a string that is empty, whitespace-only, or
 * becomes empty/whitespace after stripping matching SQL identifier quotes.
 */
export function isBlankIdentifierValue(val: unknown): boolean {
  if (typeof val !== "string") {
    return false;
  }
  const trimmed = val.trim();
  if (trimmed === "") {
    return true;
  }
  return unquoteIdentifier(trimmed).trim() === "";
}

/**
 * Reject any defined string field in `checks` whose value is empty, whitespace,
 * or quoted-empty via `ctx.addIssue`.
 */
export function rejectBlankStringChecks(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
  checks: readonly SchemaBlankStringCheck[],
  min1Keys?: ReadonlySet<string>,
): void {
  for (const { keys, message } of checks) {
    for (const k of keys) {
      const val = data[k];
      if (val === undefined) {
        continue;
      }
      // [INVARIANT] Skip zero-length strings for canonical fields that already
      // enforce `.min(1, ...)` on the post-preprocess schema so `""` never duplicates.
      if (
        min1Keys?.has(k) === true &&
        typeof val === "string" &&
        val.length === 0
      ) {
        continue;
      }
      if (isBlankIdentifierValue(val)) {
        ctx.addIssue({ code: "custom", path: [k], message });
      }
    }
  }
}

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
