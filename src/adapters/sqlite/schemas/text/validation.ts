import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  TextNonNegativeIntOptional,
  TextStringOptional,
  coerceNumber,
  nullToUndefined,
  sharedSplitConcatPostFields,
  sharedSplitConcatRegistrationFields,
} from "./formatting-split-concat.js";
import {
  buildTransformColumnPostField,
  buildTransformColumnRegistrationFields,
} from "./formatting-transforms.js";
import { preprocessValidateToolInput } from "./normalize-validate-preprocess.js";

const unwrapSingleElement = (val: unknown): unknown => {
  if (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") {
    const arr = Array.from(val as Iterable<unknown>);
    return arr.length === 1 ? arr[0] : val;
  }
  return Array.isArray(val) && val.length === 1 ? val[0] : val;
};

const coerceFlags = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
  if (val === null) return undefined;
  if (typeof val === "string") {
    const cleaned = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    return cleaned === "" ? undefined : cleaned;
  }
  return val;
};

const TextValidateCustomPatternOptional = z.preprocess(
  nullToUndefined,
  z.string().max(200).optional(),
);

const TextValidateFlagsOptional = z.preprocess(
  coerceFlags,
  z
    .string()
    .max(10)
    .regex(/^[gimsuy]*$/, {
      message: "Invalid flags. Only g, i, m, s, u, y are allowed.",
    })
    .optional(),
);
export const TextValidateOutputSchema = z
  .object({
    success: z.boolean(),
    totalRows: z.number().optional(),
    validCount: z.number().optional(),
    invalidCount: z.number().optional(),
    invalidRows: z
      .array(
        z.object({
          value: z.string().nullable(),
          rowid: z.union([z.number(), z.string()]).optional(),
        }),
      )
      .optional(),
    truncated: z.boolean().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const sharedValidatePatternAliases = {
  type: TextStringOptional.describe("Alias for pattern"),
  validationType: TextStringOptional.describe("Alias for pattern"),
  format: TextStringOptional.describe("Alias for pattern"),
  mode: TextStringOptional.describe("Alias for pattern"),
  rule: TextStringOptional.describe("Alias for pattern"),
  validator: TextStringOptional.describe("Alias for pattern"),
};

const sharedValidateCustomPatternAliases = {
  regex: TextValidateCustomPatternOptional.describe("Alias for customPattern"),
  regexp: TextValidateCustomPatternOptional.describe("Alias for customPattern"),
  customRegex: TextValidateCustomPatternOptional.describe(
    "Alias for customPattern",
  ),
  expr: TextValidateCustomPatternOptional.describe("Alias for customPattern"),
  expression: TextValidateCustomPatternOptional.describe(
    "Alias for customPattern",
  ),
};

const sharedValidateFlagsAliases = {
  flags: TextValidateFlagsOptional.describe("Alias for customFlags"),
  regexFlags: TextValidateFlagsOptional.describe("Alias for customFlags"),
};

const sharedValidateMaxInvalidAliases = {
  maxInvalidRows: TextNonNegativeIntOptional.describe("Alias for maxInvalid"),
  maxErrors: TextNonNegativeIntOptional.describe("Alias for maxInvalid"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_validate`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const TextValidateSchema = z
  .object({
    ...sharedSplitConcatRegistrationFields,
    ...buildTransformColumnRegistrationFields("Column to validate"),
    pattern: TextStringOptional.describe(
      "Validation pattern: 'email', 'phone', 'url', 'uuid', 'ipv4', or 'custom'",
    ),
    ...sharedValidatePatternAliases,
    customPattern: TextValidateCustomPatternOptional.describe(
      "Custom regex (required if pattern=custom)",
    ),
    ...sharedValidateCustomPatternAliases,
    customFlags: TextValidateFlagsOptional.describe(
      "Regex flags for custom pattern (e.g., 'i')",
    ),
    ...sharedValidateFlagsAliases,
    maxInvalid: TextNonNegativeIntOptional.describe(
      "Maximum number of invalid rows to return (default 20). Reduces payload size.",
    ),
    ...sharedValidateMaxInvalidAliases,
  })
  .strict();

export const TextValidatePostPreprocessSchema = z
  .object({
    ...sharedSplitConcatPostFields,
    column: buildTransformColumnPostField("Column to validate"),
    pattern: z
      .string()
      .describe(
        "Validation pattern: 'email', 'phone', 'url', 'uuid', 'ipv4', or 'custom'",
      ),
    customPattern: TextValidateCustomPatternOptional.describe(
      "Custom regex (required if pattern=custom)",
    ),
    customFlags: TextValidateFlagsOptional.describe(
      "Regex flags for custom pattern (e.g., 'i')",
    ),
    maxInvalid: z
      .preprocess(coerceNumber, z.number().int().min(0).optional().default(20))
      .describe(
        "Maximum number of invalid rows to return (default 20). Reduces payload size.",
      ),
  })
  .strict();

export const TextValidateValidationSchema = z.preprocess(
  preprocessValidateToolInput,
  TextValidatePostPreprocessSchema,
);

export type TextValidateInput = z.infer<typeof TextValidatePostPreprocessSchema>;

