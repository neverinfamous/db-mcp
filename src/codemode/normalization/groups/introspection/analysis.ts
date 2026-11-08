import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

export function normalizeIntrospectionAnalysis(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (
    methodName === "schemaSnapshot" ||
    methodName === "snapshot" ||
    scopedKey === "introspection.schemaSnapshot" ||
    scopedKey === "introspection.snapshot"
  ) {
    const snapshotResult: Record<string, unknown> = {};
    const sectionStrings: string[] = [];
    const boolKeys = ["compact", "excludeSystemTables"];
    let boolIdx = 0;
    const isBoolLike = (val: unknown): boolean =>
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
      } else if (isBoolLike(a)) {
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
        const cleanStr = a
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
        if (cleanStr === "main" && snapshotResult["schema"] === undefined) {
          snapshotResult["schema"] = a;
        } else {
          sectionStrings.push(a);
        }
      } else if (
        (Array.isArray(a) ||
          a instanceof Set ||
          Object.prototype.toString.call(a) === "[object Set]") &&
        snapshotResult["sections"] === undefined
      ) {
        snapshotResult["sections"] = a;
      } else if (isRecord(a)) {
        for (const [k, v] of Object.entries(a)) {
          const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
            letter.toUpperCase(),
          );
          if (snapshotResult[camelKey] === undefined) {
            snapshotResult[camelKey] = v;
          }
        }
      }
    }
    if (sectionStrings.length > 0 && snapshotResult["sections"] === undefined) {
      snapshotResult["sections"] =
        sectionStrings.length === 1 ? sectionStrings[0] : sectionStrings;
    }
    return snapshotResult;
  }
  if (
    (methodName === "schemaDiff" ||
      (methodName === "diff" && groupName !== "json") ||
      scopedKey === "introspection.schemaDiff" ||
      scopedKey === "introspection.diff") &&
    args.length >= 3
  ) {
    const diffResult: Record<string, unknown> = {
      baseline: args[0],
      target: args[1],
    };
    const sectionStrings: string[] = [];
    for (let i = 2; i < args.length; i++) {
      const arg = args[i];
      if (
        (typeof arg === "boolean" ||
          typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" &&
            ["true", "false", "1", "0"].includes(
              arg
                .trim()
                .replace(/^["'`]|["'`]$/g, "")
                .trim()
                .toLowerCase(),
            ))) &&
        diffResult["excludeSystemTables"] === undefined
      ) {
        diffResult["excludeSystemTables"] = arg;
      } else if (typeof arg === "string") {
        sectionStrings.push(arg);
      } else if (
        (Array.isArray(arg) ||
          arg instanceof Set ||
          Object.prototype.toString.call(arg) === "[object Set]") &&
        diffResult["sections"] === undefined
      ) {
        diffResult["sections"] = arg;
      } else if (i === args.length - 1 && isRecord(arg)) {
        for (const [k, v] of Object.entries(arg)) {
          const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
            letter.toUpperCase(),
          );
          diffResult[camelKey] ??= v;
        }
      }
    }
    if (sectionStrings.length > 0 && diffResult["sections"] === undefined) {
      diffResult["sections"] =
        sectionStrings.length === 1 ? sectionStrings[0] : sectionStrings;
    }
    return diffResult;
  }
  if (
    methodName === "constraintAnalysis" ||
    (methodName === "constraints" &&
      groupName !== "schema" &&
      groupName !== "core") ||
    scopedKey === "introspection.constraintAnalysis" ||
    scopedKey === "introspection.constraints"
  ) {
    const validChecks = new Set([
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
      return validChecks.has(underscored) ? underscored : raw;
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
                validChecks.has(unquoteCheckToken(item)),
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
      return parts.length > 0 && parts.every((p) => validChecks.has(p));
    };
    const checkStringIndices: number[] = [];
    for (let i = 0; i < args.length; i++) {
      if (isCheckListString(args[i])) {
        checkStringIndices.push(i);
      }
    }
    if (checkStringIndices.length >= 2) {
      const mergedChecks = checkStringIndices.map((idx) => args[idx] as string);
      const firstCheckIdx = checkStringIndices[0];
      const collapsedArgs: unknown[] = [];
      for (let i = 0; i < args.length; i++) {
        if (i === firstCheckIdx) {
          collapsedArgs.push(mergedChecks);
        } else if (!checkStringIndices.includes(i)) {
          collapsedArgs.push(args[i]);
        }
      }
      args = collapsedArgs;
    }
    const isBoolLike = (val: unknown): boolean =>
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
    const isCheckCollectionOrStr = (val: unknown): boolean =>
      Array.isArray(val) ||
      val instanceof Set ||
      Object.prototype.toString.call(val) === "[object Set]" ||
      isCheckListString(val);
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const nonCheckStrings = args.filter(
      (a): a is string =>
        typeof a === "string" && !isBoolLike(a) && !isCheckListString(a),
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
    const defaultRest = ["table", "checks", "excludeSystemTables"];
    const dynamicMapping: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (i === args.length - 1 && isRecord(arg) && !(arg instanceof Set) && Object.prototype.toString.call(arg) !== "[object Set]") {
        break;
      }
      if (
        (Array.isArray(arg) ||
          arg instanceof Set ||
          Object.prototype.toString.call(arg) === "[object Set]") &&
        !dynamicMapping.includes("checks")
      ) {
        dynamicMapping.push("checks");
      } else if (
        isBoolLike(arg) &&
        !dynamicMapping.includes("excludeSystemTables")
      ) {
        dynamicMapping.push("excludeSystemTables");
      } else if (typeof arg === "string") {
        if (isCheckListString(arg) && !dynamicMapping.includes("checks")) {
          dynamicMapping.push("checks");
        } else if (hasSingleMainSchemaStr && !dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else if (hasSchemaAndTablePair) {
          if (firstNonCheckStrIsSchema) {
            if (!dynamicMapping.includes("schema")) {
              dynamicMapping.push("schema");
            } else if (!dynamicMapping.includes("table")) {
              dynamicMapping.push("table");
            } else if (!dynamicMapping.includes("checks")) {
              dynamicMapping.push("checks");
            }
          } else {
            if (!dynamicMapping.includes("table")) {
              dynamicMapping.push("table");
            } else if (!dynamicMapping.includes("schema")) {
              dynamicMapping.push("schema");
            } else if (!dynamicMapping.includes("checks")) {
              dynamicMapping.push("checks");
            }
          }
        } else if (!dynamicMapping.includes("table")) {
          dynamicMapping.push("table");
        } else if (!dynamicMapping.includes("checks")) {
          dynamicMapping.push("checks");
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else {
        const remaining = args.slice(i + 1);
        const laterClaimsChecks = remaining.some(isCheckCollectionOrStr);
        const laterClaimsBool = remaining.some(isBoolLike);
        const unclaimed = defaultRest.find(
          (k) =>
            !dynamicMapping.includes(k) &&
            !(k === "checks" && laterClaimsChecks) &&
            !(k === "excludeSystemTables" && laterClaimsBool),
        );
        const fallback =
          unclaimed ?? defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) {
          dynamicMapping.push(fallback);
        }
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "storageAnalysis" ||
    methodName === "storage" ||
    scopedKey === "introspection.storageAnalysis" ||
    scopedKey === "introspection.storage"
  ) {
    const dynamicMapping: string[] = [];
    const boolKeys = ["includeTableDetails", "excludeSystemTables"];
    const defaultRest = ["limit", "includeTableDetails", "excludeSystemTables"];
    const unquoteStr = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^([`"'])(.*)\1$/, "$2")
            .trim()
        : "";
    const isBoolArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" &&
        ["true", "false"].includes(unquoteStr(v).toLowerCase()));
    const isNumArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      const u = unquoteStr(v);
      return u !== "" && !isBoolArg(v) && /^-?\d+$/.test(u);
    };
    const isZeroArg = (v: unknown): boolean =>
      v === 0 || v === 0n || unquoteStr(v) === "0";
    const isOneArg = (v: unknown): boolean =>
      v === 1 || v === 1n || unquoteStr(v) === "1";
    const isZeroOrOneArg = (v: unknown): boolean =>
      isZeroArg(v) || isOneArg(v);
    const hasNonBoolNumArg = args.some(
      (a) => isNumArg(a) && !isZeroOrOneArg(a),
    );
    const hasPositiveNumArg = args.some(
      (a) => isNumArg(a) && !isZeroArg(a),
    );
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      const treatNumericAsBool =
        isZeroOrOneArg(arg) &&
        (dynamicMapping.includes("limit") ||
          hasNonBoolNumArg ||
          (isZeroArg(arg) && hasPositiveNumArg));
      if (isNumArg(arg) && !treatNumericAsBool && !dynamicMapping.includes("limit")) {
        dynamicMapping.push("limit");
      } else if (isBoolArg(arg) || treatNumericAsBool) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        (arg === undefined || arg === null) &&
        !dynamicMapping.includes("limit") &&
        args.slice(i + 1).some(isNumArg)
      ) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          dynamicMapping.push("limit");
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  if (
    methodName === "detectSchemaRisks" ||
    methodName === "schemaRisks" ||
    (methodName === "risks" && groupName === "performance") ||
    methodName === "detectBloatRisk" ||
    methodName === "bloatRisk" ||
    methodName === "bloat" ||
    methodName === "detectBloat" ||
    methodName === "statsDetectBloat" ||
    methodName === "statsDetectSchemaRisks" ||
    scopedKey === "performance.detectSchemaRisks" ||
    scopedKey === "performance.schemaRisks" ||
    scopedKey === "performance.risks" ||
    scopedKey === "performance.detectBloatRisk" ||
    scopedKey === "performance.bloatRisk" ||
    scopedKey === "performance.bloat" ||
    scopedKey === "performance.detectBloat"
  ) {
    const dynamicMapping: string[] = [];
    const boolKeys = ["includeZeroRisk", "excludeSystemTables"];
    const defaultRest = ["limit", "includeZeroRisk", "excludeSystemTables"];
    const unquoteStr = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^([`"'])(.*)\1$/, "$2")
            .trim()
        : "";
    const isBoolArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" &&
        ["true", "false"].includes(unquoteStr(v).toLowerCase()));
    const isNumArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      const u = unquoteStr(v);
      return u !== "" && !isBoolArg(v) && /^-?\d+$/.test(u);
    };
    const isZeroArg = (v: unknown): boolean =>
      v === 0 || v === 0n || unquoteStr(v) === "0";
    const isOneArg = (v: unknown): boolean =>
      v === 1 || v === 1n || unquoteStr(v) === "1";
    const isZeroOrOneArg = (v: unknown): boolean =>
      isZeroArg(v) || isOneArg(v);
    const hasNonBoolNumArg = args.some(
      (a) => isNumArg(a) && !isZeroOrOneArg(a),
    );
    const hasPositiveNumArg = args.some(
      (a) => isNumArg(a) && !isZeroArg(a),
    );
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      const treatNumericAsBool =
        isZeroOrOneArg(arg) &&
        (dynamicMapping.includes("limit") ||
          hasNonBoolNumArg ||
          (isZeroArg(arg) && hasPositiveNumArg));
      if (isNumArg(arg) && !treatNumericAsBool && !dynamicMapping.includes("limit")) {
        dynamicMapping.push("limit");
      } else if (isBoolArg(arg) || treatNumericAsBool) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        (arg === undefined || arg === null) &&
        !dynamicMapping.includes("limit") &&
        args.slice(i + 1).some(isNumArg)
      ) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          dynamicMapping.push("limit");
        }
      } else {
        const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
