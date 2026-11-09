import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  isMapLike,
  isSetLike,
  mapToRecord,
  stripNullFields,
} from "./tables-preprocess.js";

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

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !isSetLike(v);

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

export const GenerateSeriesSchema = z.preprocess(
  (val) => {
    const unwrapped = unwrapGenerateSeriesParams(val);
    const resolved = resolveAliasesMoved(unwrapped, {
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
      for (const k of SERIES_NUMERIC_KEYS) {
        const kVal = isSetLike(rec[k]) ? Array.from(rec[k]) : rec[k];
        if (Array.isArray(kVal) && kVal.length === 1) {
          rec[k] = kVal[0];
        }
      }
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

