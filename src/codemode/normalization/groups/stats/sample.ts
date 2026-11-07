/**
 * db-mcp - Stats Sample Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeStatsSample(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsSample" ||
    scopedKey === "stats.statsSample" ||
    methodName === "sample" ||
    scopedKey === "stats.sample"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/[;]|--|\/\*/.test(v) &&
      (/[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isStringArray = (v: unknown): boolean =>
      (Array.isArray(v) &&
        v.length > 0 &&
        v.every((item) => typeof item === "string")) ||
      ((v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]") &&
        (v as Set<unknown>).size > 0 &&
        Array.from(v as Set<unknown>).every((item) => typeof item === "string"));
    const isSamplingMethod = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(random|systematic|stratified|bernoulli|reservoir)(?:[_-\s]*sampling)?$/i.test(
        v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
      );
    if (args.length >= 2 && isNumericArg(args[0])) {
      if (
        args.length === 2 &&
        isRecord(args[1]) &&
        !isBinaryOrDateValue(args[1])
      ) {
        const raw0 =
          typeof args[0] === "string"
            ? args[0].trim().replace(/^["'`]+|["'`]+$/g, "").trim()
            : args[0];
        const num0 = Number(raw0);
        const key0 =
          num0 > 0 && num0 < 1 && !Number.isInteger(num0)
            ? "fraction"
            : "sampleSize";
        args = [{ [key0]: args[0], ...args[1] }];
      } else if (
        args.length >= 3 &&
        typeof args[1] === "string" &&
        typeof args[2] === "string" &&
        (["main", "temp"].includes(
          args[1]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        ) ||
          ["main", "temp"].includes(
            args[2]
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase(),
          ))
      ) {
        args = [args[1], args[2], args[0], ...args.slice(3)];
      } else if (typeof args[1] === "string" && !isNumericArg(args[1])) {
        args = [args[1], args[0], ...args.slice(2)];
      }
    } else if (args.length >= 2 && isSamplingMethod(args[0])) {
      if (
        args.length === 2 &&
        isRecord(args[1]) &&
        !isBinaryOrDateValue(args[1])
      ) {
        args = [{ method: args[0], ...args[1] }];
      } else if (
        args.length >= 3 &&
        typeof args[1] === "string" &&
        typeof args[2] === "string" &&
        (["main", "temp"].includes(
          args[1]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        ) ||
          ["main", "temp"].includes(
            args[2]
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase(),
          ))
      ) {
        args = [args[1], args[2], args[0], ...args.slice(3)];
      } else if (
        typeof args[1] === "string" &&
        !isSamplingMethod(args[1]) &&
        !isNumericArg(args[1])
      ) {
        args = [args[1], args[0], ...args.slice(2)];
      }
    }
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isKnownSchema = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedStrataMethod3Arg =
        args.length === 3 &&
        typeof args[2] === "string" &&
        /^stratified(?:[_-\s]*sampling)?$/i.test(
          args[2].trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
        );
      const isSwappedMainOrTemp =
        !isKnownSchema &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !/^(?:main|temp)\./i.test(cleanArg0) &&
        !isSwappedStrataMethod3Arg;
      const isCustomSchemaSample =
        args.length >= 3 &&
        cleanArg0 !== "" &&
        !isSamplingMethod(args[0]) &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !/[,[\]*]/.test(args[0]) &&
        !isSwappedStrataMethod3Arg &&
        (isNumericArg(args[2]) ||
          isSamplingMethod(args[2]) ||
          isStringArray(args[2]) ||
          isWhereString(args[2]) ||
          (typeof args[2] === "string" && /[,[\]*]/.test(args[2])) ||
          (isRecord(args[2]) && !isBinaryOrDateValue(args[2])) ||
          (args.length >= 4 &&
            typeof args[2] === "string" &&
            !isNumericArg(args[2]) &&
            !isWhereString(args[2])));
      if (
        (isKnownSchema || isCustomSchemaSample) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isSamplingMethod(args[1]) &&
        !isWhereString(args[1]) &&
        !isNumericArg(args[1]) &&
        !/[,[\]*]/.test(args[1])
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*$/.test(
            rawTbl,
          ) ||
          /^["'`[].*["'`\]]$/.test(rawTbl) ||
          /^[a-zA-Z_][a-zA-Z0-9_]*\./.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !isSamplingMethod(args[0]) &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !/[,[\]*]/.test(args[0])
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)*$/.test(
            rawArg0,
          ) ||
          /^["'`[].*["'`\]]$/.test(rawArg0) ||
          /^[a-zA-Z_][a-zA-Z0-9_]*\./.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const lastSampleArg = args[args.length - 1];
    const trailingSampleOpts =
      args.length >= 2 &&
      isRecord(lastSampleArg) &&
      !isBinaryOrDateValue(lastSampleArg)
        ? lastSampleArg
        : undefined;
    const hasSizeOrFractionInTrailingOpts =
      trailingSampleOpts !== undefined &&
      [
        "sampleSize",
        "sample_size",
        "size",
        "n",
        "count",
        "limit",
        "sample",
        "maxRows",
        "max_rows",
        "maxResults",
        "max_results",
        "fraction",
        "percentage",
        "percent",
        "pct",
        "ratio",
        "rate",
        "probability",
        "prob",
        "proportion",
      ].some((k) => k in trailingSampleOpts && trailingSampleOpts[k] !== undefined);
    const hasSeedInTrailingOpts =
      trailingSampleOpts !== undefined &&
      ["seed", "randomSeed", "random_seed", "rngSeed", "rng_seed"].some(
        (k) => k in trailingSampleOpts && trailingSampleOpts[k] !== undefined,
      );
    const hasStratifiedMethod = args.slice(1).some((a) => {
      if (typeof a === "string") {
        return /^stratified(?:[_-\s]*sampling)?$/i.test(
          a.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
        );
      }
      if (isRecord(a)) {
        const m =
          a["method"] ??
          a["samplingMethod"] ??
          a["sampling_method"] ??
          a["sampleMethod"] ??
          a["sample_method"] ??
          a["type"] ??
          a["mode"] ??
          a["strategy"] ??
          a["algorithm"];
        return (
          typeof m === "string" &&
          /^stratified(?:[_-\s]*sampling)?$/i.test(
            m.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
          )
        );
      }
      return false;
    });

    const dynamicMapping: string[] = ["table"];
    const restKeys = [
      "sampleSize",
      "method",
      "strataColumn",
      "seed",
      "selectColumns",
      "conditions",
    ];

    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (!dynamicMapping.includes("method") && isSamplingMethod(arg)) {
        dynamicMapping.push("method");
      } else if (isNumericArg(arg)) {
        const num = Number(typeof arg === "string" ? arg.trim() : arg);
        const hasLaterNumericArg = args
          .slice(i + 1)
          .some((later) => isNumericArg(later));
        const isPostStrataSeedSlot =
          dynamicMapping.includes("method") &&
          dynamicMapping.includes("strataColumn") &&
          (dynamicMapping.includes("sampleSize") ||
            dynamicMapping.includes("fraction")) &&
          !hasLaterNumericArg &&
          !hasSeedInTrailingOpts;
        if (
          num > 0 &&
          num < 1 &&
          !Number.isInteger(num) &&
          !dynamicMapping.includes("fraction") &&
          !hasSizeOrFractionInTrailingOpts
        ) {
          dynamicMapping.push("fraction");
        } else if (
          (hasSizeOrFractionInTrailingOpts || isPostStrataSeedSlot) &&
          !dynamicMapping.includes("seed")
        ) {
          dynamicMapping.push("seed");
        } else if (
          !dynamicMapping.includes("sampleSize") &&
          !dynamicMapping.includes("fraction")
        ) {
          dynamicMapping.push("sampleSize");
        } else if (!dynamicMapping.includes("seed")) {
          dynamicMapping.push("seed");
        }
      } else if (
        isStringArray(arg) &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (
        (Array.isArray(arg) ||
          (isRecord(arg) && !isBinaryOrDateValue(arg)) ||
          isWhereString(arg)) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (typeof arg === "string") {
        const looksLikeSelectCols = /[,[\]*]/.test(arg);
        if (looksLikeSelectCols && !dynamicMapping.includes("selectColumns")) {
          dynamicMapping.push("selectColumns");
        } else if (
          hasStratifiedMethod &&
          !dynamicMapping.includes("strataColumn")
        ) {
          dynamicMapping.push("strataColumn");
        } else if (
          !hasStratifiedMethod &&
          !dynamicMapping.includes("selectColumns") &&
          (dynamicMapping.includes("sampleSize") ||
            dynamicMapping.includes("fraction") ||
            dynamicMapping.includes("method"))
        ) {
          dynamicMapping.push("selectColumns");
        } else if (!dynamicMapping.includes("strataColumn")) {
          dynamicMapping.push("strataColumn");
        } else if (!dynamicMapping.includes("selectColumns")) {
          dynamicMapping.push("selectColumns");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        }
      } else if (!isRecord(arg)) {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
