/**
 * db-mcp - Stats Sample Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanStatsIdent,
  isMainOrTempSchema,
  isNumericStatsScalar,
  isStringSetOrArray,
  pushStatsFallback,
} from "./helpers.js";

const isWhereSampleString = (v: unknown): boolean =>
  typeof v === "string" &&
  !/[;]|--|\/\*/.test(v) &&
  /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v);

const isSamplingMethod = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(random|systematic|stratified|bernoulli|reservoir)(?:[_-\s]*sampling)?$/i.test(
    v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
  );

const isStratifiedMethodString = (v: unknown): boolean =>
  typeof v === "string" &&
  /^stratified(?:[_-\s]*sampling)?$/i.test(v.trim().replace(/^["'`]+|["'`]+$/g, "").trim());

const SAMPLE_SIZE_OPTION_KEYS = [
  "sampleSize", "sample_size", "size", "n", "count", "limit", "sample",
  "maxRows", "max_rows", "maxResults", "max_results",
  "fraction", "percentage", "percent", "pct", "ratio", "rate", "probability", "prob", "proportion",
];
const SAMPLE_SEED_OPTION_KEYS = ["seed", "randomSeed", "random_seed", "rngSeed", "rng_seed"];

const hasDefinedOptionKey = (rec: Record<string, unknown> | undefined, keys: readonly string[]): boolean =>
  rec !== undefined && keys.some((k) => k in rec && rec[k] !== undefined);

function hasStratifiedMethodArg(args: unknown[]): boolean {
  return args.slice(1).some((a) => {
    if (typeof a === "string") return isStratifiedMethodString(a);
    if (!isRecord(a)) return false;
    const m =
      a["method"] ?? a["samplingMethod"] ?? a["sampling_method"] ??
      a["sampleMethod"] ?? a["sample_method"] ?? a["type"] ??
      a["mode"] ?? a["strategy"] ?? a["algorithm"];
    return isStratifiedMethodString(m);
  });
}

function combineSampleTableIdent(schemaClean: string, tblRaw: string): string {
  const useDirect =
    /^[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*$/.test(tblRaw) ||
    /^["'`[].*["'`\]]$/.test(tblRaw) ||
    /^[a-zA-Z_][a-zA-Z0-9_]*\./.test(tblRaw);
  return useDirect
    ? `${schemaClean}.${tblRaw}`
    : `"${schemaClean}"."${tblRaw.replace(/"/g, '""')}"`;
}

function preprocessSampleFrontArgs(initialArgs: unknown[]): unknown[] {
  if (initialArgs.length < 2) return initialArgs;
  if (isNumericStatsScalar(initialArgs[0])) {
    if (initialArgs.length === 2 && isRecord(initialArgs[1]) && !isBinaryOrDateValue(initialArgs[1])) {
      const raw0 = typeof initialArgs[0] === "string"
        ? initialArgs[0].trim().replace(/^["'`]+|["'`]+$/g, "").trim()
        : initialArgs[0];
      const num0 = Number(raw0);
      const key0 = num0 > 0 && num0 < 1 && !Number.isInteger(num0) ? "fraction" : "sampleSize";
      return [{ [key0]: initialArgs[0], ...initialArgs[1] }];
    }
    if (
      initialArgs.length >= 3 &&
      typeof initialArgs[1] === "string" &&
      typeof initialArgs[2] === "string" &&
      (isMainOrTempSchema(initialArgs[1]) || isMainOrTempSchema(initialArgs[2]))
    ) {
      return [initialArgs[1], initialArgs[2], initialArgs[0], ...initialArgs.slice(3)];
    }
    if (typeof initialArgs[1] === "string" && !isNumericStatsScalar(initialArgs[1])) {
      return [initialArgs[1], initialArgs[0], ...initialArgs.slice(2)];
    }
  } else if (isSamplingMethod(initialArgs[0])) {
    if (initialArgs.length === 2 && isRecord(initialArgs[1]) && !isBinaryOrDateValue(initialArgs[1])) {
      return [{ method: initialArgs[0], ...initialArgs[1] }];
    }
    if (
      initialArgs.length >= 3 &&
      typeof initialArgs[1] === "string" &&
      typeof initialArgs[2] === "string" &&
      (isMainOrTempSchema(initialArgs[1]) || isMainOrTempSchema(initialArgs[2]))
    ) {
      return [initialArgs[1], initialArgs[2], initialArgs[0], ...initialArgs.slice(3)];
    }
    if (
      typeof initialArgs[1] === "string" &&
      !isSamplingMethod(initialArgs[1]) &&
      !isNumericStatsScalar(initialArgs[1])
    ) {
      return [initialArgs[1], initialArgs[0], ...initialArgs.slice(2)];
    }
  }
  return initialArgs;
}

const isValidSampleIdentArg = (v: unknown, clean: string): boolean =>
  clean !== "" && !isSamplingMethod(v) && !isWhereSampleString(v) && !isNumericStatsScalar(v) && !(typeof v === "string" && /[,[\]*]/.test(v));

function combineSampleSchemaTable(args: unknown[]): unknown[] {
  if (args.length < 2 || typeof args[0] !== "string" || typeof args[1] !== "string") {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = cleanStatsIdent(rawArg0);
  const rawTbl = args[1].trim();
  const cleanArg1 = cleanStatsIdent(rawTbl);
  const isKnownSchema = isMainOrTempSchema(cleanArg0);
  const isSwappedStrataMethod3Arg = args.length === 3 && isStratifiedMethodString(args[2]);
  const isSwappedMainOrTemp =
    !isKnownSchema &&
    isMainOrTempSchema(cleanArg1) &&
    !/^(?:main|temp)\./i.test(cleanArg0) &&
    !isSwappedStrataMethod3Arg;
  const isCustomSchemaSample =
    args.length >= 3 &&
    isValidSampleIdentArg(args[0], cleanArg0) &&
    !isSwappedStrataMethod3Arg &&
    (isNumericStatsScalar(args[2]) ||
      isSamplingMethod(args[2]) ||
      isStringSetOrArray(args[2], true) ||
      isWhereSampleString(args[2]) ||
      (typeof args[2] === "string" && /[,[\]*]/.test(args[2])) ||
      (isRecord(args[2]) && !isBinaryOrDateValue(args[2])) ||
      (args.length >= 4 && typeof args[2] === "string" && !isNumericStatsScalar(args[2]) && !isWhereSampleString(args[2])));

  if ((isKnownSchema || isCustomSchemaSample) && isValidSampleIdentArg(args[1], cleanArg1) && !isMainOrTempSchema(cleanArg1)) {
    return [combineSampleTableIdent(cleanArg0, rawTbl), ...args.slice(2)];
  }
  if (isSwappedMainOrTemp && isValidSampleIdentArg(args[0], cleanArg0)) {
    return [combineSampleTableIdent(cleanArg1, rawArg0), ...args.slice(2)];
  }
  return args;
}

function assignSampleNumericArg(
  dynamicMapping: string[],
  arg: unknown,
  remainingArgs: unknown[],
  hasSizeOrFractionInTrailingOpts: boolean,
  hasSeedInTrailingOpts: boolean,
): void {
  const num = Number(typeof arg === "string" ? arg.trim() : arg);
  const hasLaterNumericArg = remainingArgs.some((later) => isNumericStatsScalar(later));
  const isPostStrataSeedSlot =
    dynamicMapping.includes("method") &&
    dynamicMapping.includes("strataColumn") &&
    (dynamicMapping.includes("sampleSize") || dynamicMapping.includes("fraction")) &&
    !hasLaterNumericArg &&
    !hasSeedInTrailingOpts;
  if (num > 0 && num < 1 && !Number.isInteger(num) && !dynamicMapping.includes("fraction") && !hasSizeOrFractionInTrailingOpts) {
    dynamicMapping.push("fraction");
  } else if ((hasSizeOrFractionInTrailingOpts || isPostStrataSeedSlot) && !dynamicMapping.includes("seed")) {
    dynamicMapping.push("seed");
  } else if (!dynamicMapping.includes("sampleSize") && !dynamicMapping.includes("fraction")) {
    dynamicMapping.push("sampleSize");
  } else if (!dynamicMapping.includes("seed")) {
    dynamicMapping.push("seed");
  }
}

function assignSampleStringArg(
  dynamicMapping: string[],
  arg: string,
  hasStratifiedMethod: boolean,
): void {
  if (/[,[\]*]/.test(arg) && !dynamicMapping.includes("selectColumns")) {
    dynamicMapping.push("selectColumns");
  } else if (hasStratifiedMethod && !dynamicMapping.includes("strataColumn")) {
    dynamicMapping.push("strataColumn");
  } else if (
    !hasStratifiedMethod &&
    !dynamicMapping.includes("selectColumns") &&
    (dynamicMapping.includes("sampleSize") || dynamicMapping.includes("fraction") || dynamicMapping.includes("method"))
  ) {
    dynamicMapping.push("selectColumns");
  } else if (!dynamicMapping.includes("strataColumn")) {
    dynamicMapping.push("strataColumn");
  } else if (!dynamicMapping.includes("selectColumns")) {
    dynamicMapping.push("selectColumns");
  } else if (!dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
  }
}

function assignSampleTailArg(
  dynamicMapping: string[],
  args: unknown[],
  idx: number,
  hasSizeOrFractionInTrailingOpts: boolean,
  hasSeedInTrailingOpts: boolean,
  hasStratifiedMethod: boolean,
  restKeys: readonly string[],
): void {
  const arg = args[idx];
  if (!dynamicMapping.includes("method") && isSamplingMethod(arg)) {
    dynamicMapping.push("method");
  } else if (isNumericStatsScalar(arg)) {
    assignSampleNumericArg(dynamicMapping, arg, args.slice(idx + 1), hasSizeOrFractionInTrailingOpts, hasSeedInTrailingOpts);
  } else if (isStringSetOrArray(arg, true) && !dynamicMapping.includes("selectColumns")) {
    dynamicMapping.push("selectColumns");
  } else if (
    (Array.isArray(arg) || (isRecord(arg) && !isBinaryOrDateValue(arg)) || isWhereSampleString(arg)) &&
    !dynamicMapping.includes("conditions")
  ) {
    dynamicMapping.push("conditions");
  } else if (typeof arg === "string") {
    assignSampleStringArg(dynamicMapping, arg, hasStratifiedMethod);
  } else if (!isRecord(arg)) {
    pushStatsFallback(dynamicMapping, restKeys);
  }
}

export function normalizeStatsSample(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsSample" || scopedKey === "stats.statsSample" ||
    methodName === "sample" || scopedKey === "stats.sample"
  ) {
    args = combineSampleSchemaTable(preprocessSampleFrontArgs(args));
    const lastSampleArg = args[args.length - 1];
    const trailingOpts = args.length >= 2 && isRecord(lastSampleArg) && !isBinaryOrDateValue(lastSampleArg)
      ? lastSampleArg
      : undefined;
    const hasSizeOrFractionInTrailingOpts = hasDefinedOptionKey(trailingOpts, SAMPLE_SIZE_OPTION_KEYS);
    const hasSeedInTrailingOpts = hasDefinedOptionKey(trailingOpts, SAMPLE_SEED_OPTION_KEYS);
    const hasStratifiedMethod = hasStratifiedMethodArg(args);

    const dynamicMapping: string[] = ["table"];
    const restKeys = ["sampleSize", "method", "strataColumn", "seed", "selectColumns", "conditions"];
    for (let i = 1; i < args.length; i++) {
      assignSampleTailArg(
        dynamicMapping, args, i,
        hasSizeOrFractionInTrailingOpts, hasSeedInTrailingOpts, hasStratifiedMethod, restKeys,
      );
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
