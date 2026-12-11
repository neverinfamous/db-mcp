/**
 * db-mcp - Introspection Analysis Positional Helpers
 */

import { isRecord } from "../../../../utils/type-guards.js";

export const isIntrospectionBoolLike = (val: unknown): boolean =>
  typeof val === "boolean" ||
  typeof val === "number" ||
  typeof val === "bigint" ||
  (typeof val === "string" &&
    ["true", "false", "1", "0"].includes(
      val
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim()
        .toLowerCase(),
    ));

export const isIntrospectionSetLike = (v: unknown): v is Iterable<unknown> =>
  typeof v === "object" &&
  v !== null &&
  (v instanceof Set || Object.prototype.toString.call(v) === "[object Set]");

export const isIntrospectionMapLike = (
  v: unknown,
): v is ReadonlyMap<unknown, unknown> =>
  typeof v === "object" &&
  v !== null &&
  (v instanceof Map || Object.prototype.toString.call(v) === "[object Map]");

export const mapToIntrospectionRecord = (
  map: ReadonlyMap<unknown, unknown>,
): Record<string, unknown> => {
  const entries: [PropertyKey, unknown][] = [];
  for (const [k, v] of map) {
    if (
      typeof k === "string" ||
      typeof k === "number" ||
      typeof k === "symbol"
    ) {
      entries.push([k, v]);
    } else {
      entries.push([String(k), v]);
    }
  }
  return Object.fromEntries(entries);
};

export const stripIntrospectionQuotes = (s: string): string =>
  s
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim();

const FORBIDDEN_NORM_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function safeAssignNormalizedKeys(
  target: Record<string, unknown>,
  rec: Record<string, unknown>,
  onlyIfUndefined = false,
): void {
  for (const [k, v] of Object.entries(rec)) {
    if (FORBIDDEN_NORM_KEYS.has(k)) continue;
    if (!onlyIfUndefined || !Object.hasOwn(target, k) || target[k] === undefined) {
      Object.defineProperty(target, k, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
}

const applySnakeRecordDefaults = (
  target: Record<string, unknown>,
  rec: Record<string, unknown>,
  onlyIfUndefined: boolean,
): void => {
  for (const [k, v] of Object.entries(rec)) {
    const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (FORBIDDEN_NORM_KEYS.has(camelKey)) continue;
    const hasOwn = Object.hasOwn(target, camelKey);
    if (
      onlyIfUndefined
        ? !hasOwn || target[camelKey] === undefined
        : !hasOwn || target[camelKey] === undefined || target[camelKey] === null
    ) {
      Object.defineProperty(target, camelKey, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
};

export const normalizeSchemaSnapshotArgs = (
  args: readonly unknown[],
): Record<string, unknown> => {
  const snapshotResult: Record<string, unknown> = {};
  const sectionStrings: string[] = [];
  const boolKeys = ["compact", "excludeSystemTables"];
  let boolIdx = 0;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === undefined || a === null) {
      if (
        i > 0 ||
        snapshotResult["sections"] !== undefined ||
        sectionStrings.length > 0
      ) {
        boolIdx++;
      }
    } else if (isIntrospectionBoolLike(a)) {
      while (
        boolIdx < boolKeys.length &&
        snapshotResult[boolKeys[boolIdx] ?? ""] !== undefined
      ) {
        boolIdx++;
      }
      const nextBool = boolKeys[boolIdx];
      if (nextBool !== undefined) {
        snapshotResult[nextBool] = a;
        boolIdx++;
      }
    } else if (typeof a === "string") {
      const cleanStr = stripIntrospectionQuotes(a).toLowerCase();
      if (cleanStr === "main" && snapshotResult["schema"] === undefined) {
        snapshotResult["schema"] = a;
      } else {
        sectionStrings.push(a);
      }
    } else if (
      (Array.isArray(a) || isIntrospectionSetLike(a)) &&
      snapshotResult["sections"] === undefined
    ) {
      snapshotResult["sections"] = a;
    } else if (isRecord(a)) {
      applySnakeRecordDefaults(snapshotResult, a, true);
    }
  }
  if (sectionStrings.length > 0 && snapshotResult["sections"] === undefined) {
    snapshotResult["sections"] =
      sectionStrings.length === 1 ? sectionStrings[0] : sectionStrings;
  }
  return snapshotResult;
};

export const normalizeSchemaDiffArgs = (
  args: readonly unknown[],
): Record<string, unknown> => {
  const diffResult: Record<string, unknown> = {
    baseline: args[0],
    target: args[1],
  };
  const sectionStrings: string[] = [];
  for (let i = 2; i < args.length; i++) {
    const arg = args[i];
    if (
      isIntrospectionBoolLike(arg) &&
      diffResult["excludeSystemTables"] === undefined
    ) {
      diffResult["excludeSystemTables"] = arg;
    } else if (typeof arg === "string") {
      sectionStrings.push(arg);
    } else if (
      (Array.isArray(arg) || isIntrospectionSetLike(arg)) &&
      diffResult["sections"] === undefined
    ) {
      diffResult["sections"] = arg;
    } else if (i === args.length - 1 && isRecord(arg)) {
      applySnakeRecordDefaults(diffResult, arg, false);
    }
  }
  if (sectionStrings.length > 0 && diffResult["sections"] === undefined) {
    diffResult["sections"] =
      sectionStrings.length === 1 ? sectionStrings[0] : sectionStrings;
  }
  return diffResult;
};

const VALID_CONSTRAINT_CHECKS = new Set([
  "missing_pk",
  "missing_not_null",
  "unindexed_fk",
  "missing_fk",
  "all",
  "*",
]);

const unquoteCheckToken = (s: string): string => {
  const raw = s
    .trim()
    .replace(/^["'`]|["'`]$/g, "")
    .trim()
    .toLowerCase();
  const underscored = raw.replace(/-/g, "_");
  return VALID_CONSTRAINT_CHECKS.has(underscored) ? underscored : raw;
};

const isCheckListString = (v: unknown): v is string => {
  if (typeof v !== "string") return false;
  const rawTrimmed = v.trim();
  if (rawTrimmed.startsWith("[") && rawTrimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(rawTrimmed);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.every(
          (item) =>
            typeof item === "string" &&
            VALID_CONSTRAINT_CHECKS.has(unquoteCheckToken(item)),
        );
      }
    } catch {
      // Fall through
    }
  }
  const parts = rawTrimmed
    .split(",")
    .map(unquoteCheckToken)
    .filter((s) => s.length > 0);
  return parts.length > 0 && parts.every((p) => VALID_CONSTRAINT_CHECKS.has(p));
};

const collapseConstraintCheckStrings = (initialArgs: unknown[]): unknown[] => {
  const checkStringIndices: number[] = [];
  const mergedChecks: string[] = [];
  for (let i = 0; i < initialArgs.length; i++) {
    const item = initialArgs[i];
    if (isCheckListString(item)) {
      checkStringIndices.push(i);
      mergedChecks.push(item);
    }
  }
  if (checkStringIndices.length < 2) {
    return initialArgs;
  }
  const firstCheckIdx = checkStringIndices[0];
  const collapsedArgs: unknown[] = [];
  for (let i = 0; i < initialArgs.length; i++) {
    if (i === firstCheckIdx) {
      collapsedArgs.push(mergedChecks);
    } else if (!checkStringIndices.includes(i)) {
      collapsedArgs.push(initialArgs[i]);
    }
  }
  return collapsedArgs;
};

const CONSTRAINT_DEFAULT_REST = [
  "table",
  "checks",
  "excludeSystemTables",
] as const;

const pushConstraintStringKey = (
  arg: string,
  dynamicMapping: string[],
  hasSingleMainSchemaStr: boolean,
  hasSchemaAndTablePair: boolean,
  firstNonCheckStrIsSchema: boolean,
): void => {
  if (isCheckListString(arg) && !dynamicMapping.includes("checks")) {
    dynamicMapping.push("checks");
    return;
  }
  if (hasSingleMainSchemaStr && !dynamicMapping.includes("schema")) {
    dynamicMapping.push("schema");
    return;
  }
  if (hasSchemaAndTablePair) {
    const order = firstNonCheckStrIsSchema
      ? (["schema", "table", "checks"] as const)
      : (["table", "schema", "checks"] as const);
    const nextKey = order.find((k) => !dynamicMapping.includes(k));
    if (nextKey !== undefined) dynamicMapping.push(nextKey);
    return;
  }
  if (!dynamicMapping.includes("table")) {
    dynamicMapping.push("table");
  } else if (!dynamicMapping.includes("checks")) {
    dynamicMapping.push("checks");
  } else {
    const fallback = CONSTRAINT_DEFAULT_REST.find(
      (k) => !dynamicMapping.includes(k),
    );
    if (fallback !== undefined) dynamicMapping.push(fallback);
  }
};

export const normalizeConstraintAnalysisArgs = (
  initialArgs: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  const args = collapseConstraintCheckStrings(initialArgs);
  const isCheckCollectionOrStr = (val: unknown): boolean =>
    Array.isArray(val) || isIntrospectionSetLike(val) || isCheckListString(val);
  const cleanSchemaStr = (s: string): string =>
    stripIntrospectionQuotes(s).toLowerCase();
  const nonCheckStrings = args.filter(
    (a): a is string =>
      typeof a === "string" &&
      !isIntrospectionBoolLike(a) &&
      !isCheckListString(a),
  );
  const hasSchemaAndTablePair =
    nonCheckStrings.length >= 2 &&
    nonCheckStrings.some((s) => ["main", "temp"].includes(cleanSchemaStr(s)));
  const hasSingleMainSchemaStr =
    nonCheckStrings.length === 1 &&
    cleanSchemaStr(nonCheckStrings[0] ?? "") === "main";
  const firstNonCheckStrIsSchema =
    hasSchemaAndTablePair &&
    nonCheckStrings[0] !== undefined &&
    ["main", "temp"].includes(cleanSchemaStr(nonCheckStrings[0])) &&
    (nonCheckStrings[1] === undefined ||
      !["main", "temp"].includes(cleanSchemaStr(nonCheckStrings[1])));

  const dynamicMapping: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (
      i === args.length - 1 &&
      isRecord(arg) &&
      !isIntrospectionSetLike(arg)
    ) {
      break;
    }
    if (
      (Array.isArray(arg) || isIntrospectionSetLike(arg)) &&
      !dynamicMapping.includes("checks")
    ) {
      dynamicMapping.push("checks");
    } else if (
      isIntrospectionBoolLike(arg) &&
      !dynamicMapping.includes("excludeSystemTables")
    ) {
      dynamicMapping.push("excludeSystemTables");
    } else if (typeof arg === "string") {
      pushConstraintStringKey(
        arg,
        dynamicMapping,
        hasSingleMainSchemaStr,
        hasSchemaAndTablePair,
        firstNonCheckStrIsSchema,
      );
    } else {
      const remaining = args.slice(i + 1);
      const laterClaimsChecks = remaining.some(isCheckCollectionOrStr);
      const laterClaimsBool = remaining.some(isIntrospectionBoolLike);
      const unclaimed = CONSTRAINT_DEFAULT_REST.find(
        (k) =>
          !dynamicMapping.includes(k) &&
          !(k === "checks" && laterClaimsChecks) &&
          !(k === "excludeSystemTables" && laterClaimsBool),
      );
      const fallback =
        unclaimed ??
        CONSTRAINT_DEFAULT_REST.find((k) => !dynamicMapping.includes(k));
      if (fallback !== undefined) dynamicMapping.push(fallback);
    }
  }
  return {
    args,
    effectiveParamMapping:
      dynamicMapping.length > 0 ? dynamicMapping : effectiveParamMapping,
  };
};

const unquoteAnalysisStr = (v: unknown): string =>
  typeof v === "string"
    ? v
        .trim()
        .replace(/^([`"'])(.*)\1$/, "$2")
        .trim()
    : "";

const isPlainAnalysisRecord = (v: unknown): v is Record<string, unknown> =>
  isRecord(v) &&
  !isIntrospectionSetLike(v) &&
  !ArrayBuffer.isView(v) &&
  !(v instanceof Date) &&
  Object.prototype.toString.call(v) !== "[object Date]" &&
  !(v instanceof RegExp);

const extractAnalysisOptsAndPosArgs = (
  rawArgs: readonly unknown[],
): { normalizedArgs: unknown[]; posArgs: unknown[] } => {
  const mergedOpts: Record<string, unknown> = {};
  let hasExtractedOpts = false;
  const posArgs: unknown[] = [];
  for (let item of rawArgs) {
    if (isIntrospectionSetLike(item)) {
      const sArr = Array.from(item);
      if (sArr.length === 1) item = sArr[0];
    } else if (Array.isArray(item) && item.length === 1) {
      item = item[0];
    }
    if (isIntrospectionMapLike(item)) {
      hasExtractedOpts = true;
      safeAssignNormalizedKeys(mergedOpts, mapToIntrospectionRecord(item));
    } else if (isPlainAnalysisRecord(item)) {
      hasExtractedOpts = true;
      safeAssignNormalizedKeys(mergedOpts, item);
    } else {
      posArgs.push(item);
    }
  }
  return {
    normalizedArgs: hasExtractedOpts ? [...posArgs, mergedOpts] : posArgs,
    posArgs,
  };
};

export const buildLimitAndTwoBoolsMapping = (
  rawArgs: readonly unknown[],
  boolKeys: [string, string],
): { normalizedArgs: unknown[]; dynamicMapping: string[] } => {
  const defaultRest = ["limit", ...boolKeys];
  const isBoolArg = (v: unknown): boolean =>
    typeof v === "boolean" ||
    (typeof v === "string" &&
      ["true", "false", "yes", "no", "on", "off"].includes(
        unquoteAnalysisStr(v).toLowerCase(),
      ));
  const isNumArg = (v: unknown): boolean => {
    if (typeof v === "number" || typeof v === "bigint") return true;
    const u = unquoteAnalysisStr(v);
    return u !== "" && !isBoolArg(v) && /^-?\d+$/.test(u);
  };
  const { normalizedArgs, posArgs } = extractAnalysisOptsAndPosArgs(rawArgs);
  const dynamicMapping: string[] = [];
  const isZeroArg = (v: unknown): boolean =>
    v === 0 || v === 0n || unquoteAnalysisStr(v) === "0";
  const isOneArg = (v: unknown): boolean =>
    v === 1 || v === 1n || unquoteAnalysisStr(v) === "1";
  const isZeroOrOneArg = (v: unknown): boolean => isZeroArg(v) || isOneArg(v);
  const hasNonBoolNumArg = posArgs.some(
    (a) => isNumArg(a) && !isZeroOrOneArg(a),
  );
  const hasPositiveNumArg = posArgs.some((a) => isNumArg(a) && !isZeroArg(a));

  for (let i = 0; i < posArgs.length; i++) {
    const arg = posArgs[i];
    const treatNumericAsBool =
      isZeroOrOneArg(arg) &&
      (dynamicMapping.includes("limit") ||
        hasNonBoolNumArg ||
        (isZeroArg(arg) && hasPositiveNumArg));
    if (
      isNumArg(arg) &&
      !treatNumericAsBool &&
      !dynamicMapping.includes("limit")
    ) {
      dynamicMapping.push("limit");
    } else if (isBoolArg(arg) || treatNumericAsBool) {
      const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
      dynamicMapping.push(
        nextBool ??
          defaultRest.find((k) => !dynamicMapping.includes(k)) ??
          "limit",
      );
    } else if (
      (arg === undefined || arg === null) &&
      !dynamicMapping.includes("limit") &&
      posArgs.slice(i + 1).some(isNumArg)
    ) {
      const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
      dynamicMapping.push(nextBool ?? "limit");
    } else {
      const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
      if (fallback !== undefined) dynamicMapping.push(fallback);
    }
  }
  return { normalizedArgs, dynamicMapping };
};
