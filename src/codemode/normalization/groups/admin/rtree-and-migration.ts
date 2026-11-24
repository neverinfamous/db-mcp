import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isAdminCreateRtreeMethod,
  normalizeAdminCreateRtreeArgs,
} from "./rtree-series-helpers.js";

const HISTORY_DEFAULT_REST = [
  "status",
  "sourceSystem",
  "limit",
  "offset",
  "compact",
] as const;

const isMigrationBoolLike = (v: unknown): boolean =>
  typeof v === "boolean" ||
  (typeof v === "string" &&
    ["true", "false"].includes(
      v
        .trim()
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim()
        .toLowerCase(),
    ));

const isMigrationStatusLikeStr = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  const clean = v
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  return (
    clean === "applied" ||
    clean === "recorded" ||
    clean === "rolled_back" ||
    clean === "rolledback" ||
    clean === "failed"
  );
};

const pushHistoryFallback = (dynamicMapping: string[]): void => {
  const fallback = HISTORY_DEFAULT_REST.find((k) => !dynamicMapping.includes(k));
  if (fallback !== undefined) {
    dynamicMapping.push(fallback);
  }
};

const isLimitOnlyRecord = (a: unknown): boolean =>
  isRecord(a) &&
  (a["limit"] !== undefined ||
    a["maxResults"] !== undefined ||
    a["max_results"] !== undefined ||
    a["maxRows"] !== undefined ||
    a["max_rows"] !== undefined ||
    a["topK"] !== undefined ||
    a["top_k"] !== undefined ||
    a["pageSize"] !== undefined ||
    a["page_size"] !== undefined) &&
  a["offset"] === undefined &&
  a["pageOffset"] === undefined &&
  a["page_offset"] === undefined &&
  a["skip"] === undefined;

const resolveHistoryNumArg = (
  args: readonly unknown[],
  index: number,
  dynamicMapping: string[],
): void => {
  const laterHasLimitOnly = args.slice(index + 1).some(isLimitOnlyRecord);
  if (laterHasLimitOnly && !dynamicMapping.includes("offset")) {
    dynamicMapping.push("offset");
  } else if (!dynamicMapping.includes("limit")) {
    dynamicMapping.push("limit");
  } else if (!dynamicMapping.includes("offset")) {
    dynamicMapping.push("offset");
  } else {
    pushHistoryFallback(dynamicMapping);
  }
};

const resolveHistoryStringArg = (
  args: readonly unknown[],
  index: number,
  arg: string,
  dynamicMapping: string[],
): void => {
  const laterHasStatus = args
    .slice(index + 1)
    .some(
      (a) =>
        isMigrationStatusLikeStr(a) ||
        (isRecord(a) && a["status"] !== undefined && a["status"] !== null),
    );
  if (
    !isMigrationStatusLikeStr(arg) &&
    laterHasStatus &&
    !dynamicMapping.includes("sourceSystem")
  ) {
    dynamicMapping.push("sourceSystem");
  } else if (!dynamicMapping.includes("status")) {
    dynamicMapping.push("status");
  } else if (!dynamicMapping.includes("sourceSystem")) {
    dynamicMapping.push("sourceSystem");
  } else {
    pushHistoryFallback(dynamicMapping);
  }
};

const normalizeMigrationRollbackMapping = (
  args: readonly unknown[],
  effectiveParamMapping: string[],
): string[] => {
  if (isMigrationBoolLike(args[0]) && !isMigrationBoolLike(args[1])) {
    if (typeof args[1] === "number" || typeof args[1] === "bigint") {
      return ["dryRun", "id", "version"];
    }
    if (typeof args[1] === "string") {
      return ["dryRun", "version", "id"];
    }
    return effectiveParamMapping;
  }
  if (typeof args[0] === "string") {
    if (
      typeof args[1] === "number" ||
      typeof args[1] === "bigint" ||
      ((args[1] === null || args[1] === undefined) && args.length >= 3)
    ) {
      return ["version", "id", "dryRun"];
    }
    return ["version", "dryRun"];
  }
  if (
    (typeof args[0] === "number" || typeof args[0] === "bigint") &&
    isMigrationBoolLike(args[1])
  ) {
    return ["id", "dryRun"];
  }
  return effectiveParamMapping;
};

const normalizeMigrationHistoryMapping = (
  args: readonly unknown[],
  effectiveParamMapping: string[],
): string[] => {
  const dynamicMapping: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const isBoolLike = isMigrationBoolLike(arg);
    const isNumLike =
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" &&
        arg.trim() !== "" &&
        !isBoolLike &&
        /^[+-]?\d+(?:\.\d+)?$/.test(arg.trim()));
    if (isBoolLike && !dynamicMapping.includes("compact")) {
      dynamicMapping.push("compact");
    } else if (isNumLike) {
      resolveHistoryNumArg(args, i, dynamicMapping);
    } else if (typeof arg === "string") {
      resolveHistoryStringArg(args, i, arg, dynamicMapping);
    } else {
      pushHistoryFallback(dynamicMapping);
    }
  }
  return dynamicMapping.length > 0 ? dynamicMapping : effectiveParamMapping;
};

export function normalizeAdminMigration(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (
    methodName === "migrationRollback" ||
    (methodName === "rollback" && groupName !== "transactions") ||
    methodName === "undo" ||
    scopedKey === "migration.migrationRollback" ||
    scopedKey === "migration.rollback" ||
    scopedKey === "migration.undo"
  ) {
    effectiveParamMapping = normalizeMigrationRollbackMapping(
      args,
      effectiveParamMapping,
    );
  }
  if (
    methodName === "migrationHistory" ||
    methodName === "history" ||
    methodName === "log" ||
    scopedKey === "migration.migrationHistory" ||
    scopedKey === "migration.history" ||
    scopedKey === "migration.log"
  ) {
    effectiveParamMapping = normalizeMigrationHistoryMapping(
      args,
      effectiveParamMapping,
    );
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function normalizeAdminRtreeTable(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  if (isAdminCreateRtreeMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminCreateRtreeArgs(state.args);
  }
  return undefined;
}
