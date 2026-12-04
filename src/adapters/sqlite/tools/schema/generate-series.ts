/**
 * Generate Series Tool
 *
 * Generates a series of numbers in JavaScript (matching SQLite generate_series virtual table).
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  GenerateSeriesSchema,
  GenerateSeriesValidationSchema,
  GenerateSeriesCodeModeValidationSchema,
  GenerateSeriesOutputSchema,
} from "../../schemas/schema.js";

function getDecimalPlaces(num: number): number {
  if (!Number.isFinite(num) || Number.isInteger(num)) return 0;
  const str = num.toString().toLowerCase();
  if (str.includes("e-")) {
    const parts = str.split("e-");
    const exp = parseInt(parts[1] ?? "0", 10);
    const mantissaParts = (parts[0] ?? "").split(".");
    return exp + (mantissaParts[1]?.length ?? 0);
  }
  const dotIdx = str.indexOf(".");
  return dotIdx === -1 ? 0 : str.length - dotIdx - 1;
}

function generateSafeIntSeries(
  start: number,
  stop: number,
  step: number,
  limit: number,
): number[] {
  const startBig = BigInt(start);
  const stopBig = BigInt(stop);
  const stepBig = BigInt(step);
  const values: number[] = [];
  for (let i = 0; i < limit; i++) {
    const cur = startBig + BigInt(i) * stepBig;
    if (stepBig > 0n ? cur > stopBig : cur < stopBig) {
      break;
    }
    const num = Number(cur);
    values.push(num === 0 ? 0 : num);
  }
  return values;
}

function generateFloatSeries(
  start: number,
  stop: number,
  step: number,
  limit: number,
): { values: number[]; error?: string } {
  const isStepAccumFloat = !Number.isInteger(start) || !Number.isInteger(step);
  const firstStepDiff = start + step - start;
  if (
    firstStepDiff === 0 ||
    Math.abs(firstStepDiff - step) > Math.abs(step) * 1e-3
  ) {
    return { values: [], error: "Step is too small for precision at start value" };
  }

  const values: number[] = [];
  const decimals = isStepAccumFloat
    ? Math.max(getDecimalPlaces(start), getDecimalPlaces(step))
    : 0;
  const epsilon = isStepAccumFloat ? Math.abs(step) * 1e-9 : 0;
  const stopTol = isStepAccumFloat
    ? Number.EPSILON * Math.max(Math.abs(stop), Math.abs(step)) * 4
    : 0;

  for (let stepIndex = 0; stepIndex < limit; stepIndex++) {
    const rawValue = start + stepIndex * step;
    if (step > 0 ? rawValue > stop + epsilon : rawValue < stop - epsilon) {
      break;
    }

    const rawRounded =
      decimals > 0 && decimals <= 15 && Math.abs(rawValue) < 1e15
        ? Number(rawValue.toFixed(decimals))
        : isStepAccumFloat && decimals > 15
          ? parseFloat(rawValue.toPrecision(15))
          : rawValue;
    const value = rawRounded === 0 ? 0 : rawRounded;
    if (step > 0 ? value > stop + stopTol : value < stop - stopTol) {
      break;
    }
    if (values.length > 0 && value === values[values.length - 1]) {
      break;
    }
    values.push(value);

    const nextStepDiff = rawValue + step - rawValue;
    if (
      nextStepDiff === 0 ||
      Math.abs(nextStepDiff - step) > Math.abs(step) * 1e-3
    ) {
      break;
    }
  }
  return { values };
}

function handleGenerateSeries(
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input;
  try {
    // [INVARIANT] Gate Code Mode positional/container/snake_case/numeric-string
    // heuristics behind context.isCodeMode === true so direct MCP calls validate literally.
    input = isCodeMode
      ? GenerateSeriesCodeModeValidationSchema.parse(params)
      : GenerateSeriesValidationSchema.parse(params);
  } catch (error: unknown) {
    return Promise.resolve({
      ...formatHandlerError(error),
      count: 0,
      values: [],
    });
  }

  // Generate in JS - better-sqlite3 doesn't include SQLITE_ENABLE_SERIES
  const limit = Math.min(input.limit ?? 100, 1000);

  // [INVARIANT] Use exact BigInt arithmetic when start, stop, and step are safe integers
  // so 53-bit steps spanning negative-to-positive bounds never suffer IEEE-754 rounding in stepIndex * step.
  if (
    Number.isSafeInteger(input.start) &&
    Number.isSafeInteger(input.stop) &&
    Number.isSafeInteger(input.step)
  ) {
    const values = generateSafeIntSeries(input.start, input.stop, input.step, limit);
    return Promise.resolve({ success: true, count: values.length, values });
  }

  // Handle empty range and single-point range before precision checks
  if (
    (input.step > 0 && input.start > input.stop) ||
    (input.step < 0 && input.start < input.stop)
  ) {
    return Promise.resolve({ success: true, count: 0, values: [] });
  }

  const isStepAccumFloat =
    !Number.isInteger(input.start) || !Number.isInteger(input.step);
  if (
    input.start === input.stop ||
    Math.abs(input.stop - input.start) <
      Math.abs(input.step) * (isStepAccumFloat ? 1 - 1e-9 : 1)
  ) {
    const singleVal = input.start === 0 ? 0 : input.start;
    return Promise.resolve({
      success: true,
      count: limit >= 1 ? 1 : 0,
      values: limit >= 1 ? [singleVal] : [],
    });
  }

  const floatRes = generateFloatSeries(input.start, input.stop, input.step, limit);
  if (floatRes.error !== undefined) {
    return Promise.resolve({
      ...formatHandlerError(new ValidationError(floatRes.error, "VALIDATION_ERROR")),
      count: 0,
      values: [],
    });
  }

  return Promise.resolve({
    success: true,
    count: floatRes.values.length,
    values: floatRes.values,
  });
}

export function createGenerateSeriesTool(
  _adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_generate_series",
    description:
      "Generate a series of numbers using generate_series() virtual table.",
    group: "schema",
    inputSchema: GenerateSeriesSchema,
    outputSchema: GenerateSeriesOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Generate Series"),
    handler: handleGenerateSeries,
  };
}
