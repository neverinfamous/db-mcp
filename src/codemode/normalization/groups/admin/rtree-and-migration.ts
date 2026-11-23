import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isAdminCreateRtreeMethod,
  normalizeAdminCreateRtreeArgs,
} from "./rtree-series-helpers.js";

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
    const isBoolLike = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" &&
        ["true", "false"].includes(
          v
            .trim()
            .replace(/^["'`]+|["'`]+$/g, "")
            .trim()
            .toLowerCase(),
        ));
    if (isBoolLike(args[0]) && !isBoolLike(args[1])) {
      if (typeof args[1] === "number" || typeof args[1] === "bigint") {
        effectiveParamMapping = ["dryRun", "id", "version"];
      } else if (typeof args[1] === "string") {
        effectiveParamMapping = ["dryRun", "version", "id"];
      }
    } else if (typeof args[0] === "string") {
      if (
        typeof args[1] === "number" ||
        typeof args[1] === "bigint" ||
        ((args[1] === null || args[1] === undefined) && args.length >= 3)
      ) {
        effectiveParamMapping = ["version", "id", "dryRun"];
      } else {
        effectiveParamMapping = ["version", "dryRun"];
      }
    } else if (
      (typeof args[0] === "number" || typeof args[0] === "bigint") &&
      isBoolLike(args[1])
    ) {
      effectiveParamMapping = ["id", "dryRun"];
    }
  }
  if (
    methodName === "migrationHistory" ||
    methodName === "history" ||
    methodName === "log" ||
    scopedKey === "migration.migrationHistory" ||
    scopedKey === "migration.history" ||
    scopedKey === "migration.log"
  ) {
    const isStatusLikeStr = (v: unknown): boolean => {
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
    const dynamicMapping: string[] = [];
    const defaultRest = [
      "status",
      "sourceSystem",
      "limit",
      "offset",
      "compact",
    ];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      const isBoolLike =
        typeof arg === "boolean" ||
        (typeof arg === "string" &&
          ["true", "false"].includes(
            arg
              .trim()
              .replace(/^["'`]+|["'`]+$/g, "")
              .trim()
              .toLowerCase(),
          ));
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
        const laterHasLimitOnly = args.slice(i + 1).some(
          (a) =>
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
            a["skip"] === undefined,
        );
        if (laterHasLimitOnly && !dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        } else if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (typeof arg === "string") {
        const laterHasStatus = args
          .slice(i + 1)
          .some(
            (a) =>
              isStatusLikeStr(a) ||
              (isRecord(a) && a["status"] !== undefined && a["status"] !== null),
          );
        if (
          !isStatusLikeStr(arg) &&
          laterHasStatus &&
          !dynamicMapping.includes("sourceSystem")
        ) {
          dynamicMapping.push("sourceSystem");
        } else if (!dynamicMapping.includes("status")) {
          dynamicMapping.push("status");
        } else if (!dynamicMapping.includes("sourceSystem")) {
          dynamicMapping.push("sourceSystem");
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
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
