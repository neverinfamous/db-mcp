import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  hasDeepDirtySchemaValue,
} from "./tables-direct-preprocess.js";
import { copySafeOwnProps } from "./tables-manage-direct-preprocess.js";
import {
  isMapLike,
  isNonPlainObject,
  isSetLike,
  mapToRecord,
  nullToUndefined,
  stripNullFields,
} from "./tables-preprocess.js";
import {
  INVALID_GENERATE_SERIES_INPUT,
  preprocessGenerateSeriesDirectParams,
} from "./views-direct-preprocess.js";

export { preprocessGenerateSeriesDirectParams };

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim();
    if (trimmed === "" || /^[+-]?0[xXbBoO]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    if (isNaN(num)) return val;
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

const coerceNullNumber = (val: unknown): unknown =>
  val === null ? undefined : coerceNumber(val);

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  !isSetLike(v) &&
  !isNonPlainObject(v);

export const unwrapGenerateSeriesParams = (val: unknown): unknown => {
  if (isMapLike(val)) {
    return mapToRecord(val);
  }
  let tupleArr: unknown[] | undefined;
  if (Array.isArray(val)) {
    tupleArr = val;
  } else if (isSetLike(val)) {
    tupleArr = Array.from(val);
  } else if (
    isPlainRecord(val) &&
    Object.keys(val).length === 1 &&
    "start" in val
  ) {
    const startVal = val["start"];
    if (isMapLike(startVal)) {
      return mapToRecord(startVal);
    }
    if (Array.isArray(startVal)) {
      tupleArr = startVal;
    } else if (isSetLike(startVal)) {
      tupleArr = Array.from(startVal);
    }
  }
  if (tupleArr !== undefined) {
    if (tupleArr.length === 0) return {};
    if (tupleArr.length === 1) {
      const single = tupleArr[0];
      if (isMapLike(single)) return mapToRecord(single);
      if (Array.isArray(single) || isSetLike(single)) {
        return unwrapGenerateSeriesParams(single);
      }
      if (typeof single === "object" && single !== null) return single;
      return { start: single };
    }
    const last = tupleArr[tupleArr.length - 1];
    const trailingOpts = isMapLike(last)
      ? mapToRecord(last)
      : isPlainRecord(last)
        ? last
        : undefined;
    const pos = trailingOpts !== undefined ? tupleArr.slice(0, -1) : tupleArr;
    const posKeys = ["start", "stop", "step", "limit"] as const;
    const out: Record<string, unknown> =
      trailingOpts !== undefined ? { ...trailingOpts } : {};
    for (let i = 0; i < pos.length && i < posKeys.length; i++) {
      const key = posKeys[i];
      if (key !== undefined && pos[i] !== undefined) {
        out[key] = pos[i];
      }
    }
    return out;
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

const SERIES_NUMERIC_KEYS = [
  "start",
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
] as const;

export const preprocessGenerateSeriesInput = (val: unknown): unknown => {
  if (isNonPlainObject(val) || hasDeepDirtySchemaValue(val, true)) {
    return INVALID_GENERATE_SERIES_INPUT;
  }
  const unwrapped = unwrapGenerateSeriesParams(val);
  if (
    isNonPlainObject(unwrapped) ||
    !isPlainZeroArgObject(unwrapped) ||
    !isRecord(unwrapped)
  ) {
    return INVALID_GENERATE_SERIES_INPUT;
  }
  const safeInput = copySafeOwnProps(unwrapped);
  const resolved = resolveAliasesMoved(safeInput, {
    from: "start",
    end: "stop",
    to: "stop",
    increment: "step",
    by: "step",
    stepSize: "step",
    step_size: "step",
    maxResults: "limit",
    max_results: "limit",
    maxRows: "limit",
    max_rows: "limit",
    max: "limit",
    count: "limit",
  });
  if (isRecord(resolved)) {
    const rec = copySafeOwnProps(resolved);
    stripNullFields(rec, [
      "start",
      "from",
      "stop",
      "end",
      "to",
      "step",
      "increment",
      "by",
      "stepSize",
      "step_size",
      "limit",
      "maxResults",
      "max_results",
      "maxRows",
      "max_rows",
      "max",
      "count",
    ]);
    for (const snakeKey of ["step_size", "max_results", "max_rows"]) {
      if (snakeKey in rec) {
        Reflect.deleteProperty(rec, snakeKey);
      }
    }
    for (const k of SERIES_NUMERIC_KEYS) {
      const kVal = isSetLike(rec[k]) ? Array.from(rec[k]) : rec[k];
      if (Array.isArray(kVal) && kVal.length === 1) {
        rec[k] = kVal[0];
      }
    }
    return rec;
  }
  return resolved;
};

const seriesRangeOptionalField = z.preprocess(
  nullToUndefined,
  z
    .number()
    .min(Number.MIN_SAFE_INTEGER)
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
);

const seriesStepOptionalField = z.preprocess(
  nullToUndefined,
  z
    .number()
    .min(Number.MIN_SAFE_INTEGER)
    .max(Number.MAX_SAFE_INTEGER)
    .refine((val) => val !== 0, { message: "Step cannot be zero" })
    .optional(),
);

const seriesLimitOptionalField = z.preprocess(
  nullToUndefined,
  z.number().int().min(1).max(1000).optional(),
);

const seriesRangeCodeModeField = z.preprocess(
  coerceNullNumber,
  z
    .number()
    .min(Number.MIN_SAFE_INTEGER)
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
);

const seriesStepCodeModeField = z.preprocess(
  coerceNullNumber,
  z
    .number()
    .min(Number.MIN_SAFE_INTEGER)
    .max(Number.MAX_SAFE_INTEGER)
    .refine((val) => val !== 0, { message: "Step cannot be zero" })
    .optional(),
);

const seriesLimitCodeModeField = z.preprocess(
  coerceNullNumber,
  z.number().int().min(1).max(1000).optional(),
);

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so MCP tools/list exposes all properties and additionalProperties: false cleanly.
export const GenerateSeriesSchema = z
  .object({
    start: seriesRangeOptionalField.describe("Start value"),
    from: seriesRangeOptionalField.describe("Alias for start"),
    stop: seriesRangeOptionalField.describe("Stop value (default: 4294967295)"),
    end: seriesRangeOptionalField.describe("Alias for stop"),
    to: seriesRangeOptionalField.describe("Alias for stop"),
    step: seriesStepOptionalField.describe("Step value (default: 1, must be non-zero)"),
    increment: seriesStepOptionalField.describe("Alias for step"),
    by: seriesStepOptionalField.describe("Alias for step"),
    stepSize: seriesStepOptionalField.describe("Alias for step"),
    limit: seriesLimitOptionalField.describe(
      "Maximum number of values to return (default: 100, max: 1000)",
    ),
    maxResults: seriesLimitOptionalField.describe("Alias for limit"),
    maxRows: seriesLimitOptionalField.describe("Alias for limit"),
    max: seriesLimitOptionalField.describe("Alias for limit"),
    count: seriesLimitOptionalField.describe("Alias for limit"),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_generate_series`. */
export const GenerateSeriesDirectPostPreprocessSchema =
  GenerateSeriesSchema.extend({
    start: z
      .number()
      .min(Number.MIN_SAFE_INTEGER)
      .max(Number.MAX_SAFE_INTEGER)
      .describe("Start value"),
    stop: z
      .preprocess(
        nullToUndefined,
        z
          .number()
          .min(Number.MIN_SAFE_INTEGER)
          .max(Number.MAX_SAFE_INTEGER)
          .optional()
          .default(4294967295),
      )
      .describe("Stop value (default: 4294967295)"),
    step: z
      .preprocess(
        nullToUndefined,
        z
          .number()
          .min(Number.MIN_SAFE_INTEGER)
          .max(Number.MAX_SAFE_INTEGER)
          .refine((val) => val !== 0, { message: "Step cannot be zero" })
          .optional()
          .default(1),
      )
      .describe("Step value"),
    limit: z
      .preprocess(
        nullToUndefined,
        z.number().int().min(1).max(1000).optional().default(100),
      )
      .describe("Maximum number of values to return (default: 100, max: 1000)"),
  }).strict();

/** Direct MCP handler validation schema for `sqlite_generate_series`. */
export const GenerateSeriesValidationSchema = buildValidatedPreprocessSchema(
  preprocessGenerateSeriesDirectParams,
  INVALID_GENERATE_SERIES_INPUT,
  GenerateSeriesDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_generate_series`. */
export const GenerateSeriesCodeModePostPreprocessSchema =
  GenerateSeriesSchema.extend({
    start: z
      .preprocess(
        coerceNumber,
        z.number().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
      )
      .describe("Start value"),
    from: seriesRangeCodeModeField.describe("Alias for start"),
    stop: z
      .preprocess(
        coerceNullNumber,
        z
          .number()
          .min(Number.MIN_SAFE_INTEGER)
          .max(Number.MAX_SAFE_INTEGER)
          .optional()
          .default(4294967295),
      )
      .describe("Stop value (default: 4294967295)"),
    end: seriesRangeCodeModeField.describe("Alias for stop"),
    to: seriesRangeCodeModeField.describe("Alias for stop"),
    step: z
      .preprocess(
        coerceNullNumber,
        z
          .number()
          .min(Number.MIN_SAFE_INTEGER)
          .max(Number.MAX_SAFE_INTEGER)
          .refine((val) => val !== 0, { message: "Step cannot be zero" })
          .optional()
          .default(1),
      )
      .describe("Step value"),
    increment: seriesStepCodeModeField.describe("Alias for step"),
    by: seriesStepCodeModeField.describe("Alias for step"),
    stepSize: seriesStepCodeModeField.describe("Alias for step"),
    limit: z
      .preprocess(
        coerceNullNumber,
        z.number().int().min(1).max(1000).optional().default(100),
      )
      .describe("Maximum number of values to return (default: 100, max: 1000)"),
    maxResults: seriesLimitCodeModeField.describe("Alias for limit"),
    maxRows: seriesLimitCodeModeField.describe("Alias for limit"),
    max: seriesLimitCodeModeField.describe("Alias for limit"),
    count: seriesLimitCodeModeField.describe("Alias for limit"),
  }).strict();

/** Code Mode handler validation schema for `sqlite_generate_series`. */
export const GenerateSeriesCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessGenerateSeriesInput,
    INVALID_GENERATE_SERIES_INPUT,
    GenerateSeriesCodeModePostPreprocessSchema,
  );

export type GenerateSeriesInput = z.infer<
  typeof GenerateSeriesValidationSchema
>;

