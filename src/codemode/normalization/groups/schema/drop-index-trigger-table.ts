import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

interface DropTargetConfig {
  targetKey: string;
  targetOptKeys: readonly string[];
  singleSchemaMapping: string[];
}

const isBoolLikeDropArg = (v: unknown): boolean =>
  typeof v === "boolean" || v === 1 || v === 0 || v === 1n || v === 0n ||
  (typeof v === "string" &&
    ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
      v.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase(),
    ));

const cleanDropStr = (v: unknown): string =>
  typeof v === "string" ? v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase() : "";

const isSchemaFirstPair = (s0: string, s1: string): boolean =>
  ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
  (!s0.includes(".") && s1.includes("."));

export function resolveDropPositionalMapping(
  args: unknown[],
  currentMapping: string[],
  cfg: DropTargetConfig,
): string[] {
  const lastArg = args[args.length - 1];
  const trailingOpts =
    args.length >= 2 && isRecord(lastArg) && !Array.isArray(lastArg) ? lastArg : undefined;
  const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
  const hasSchemaKey =
    trailingOpts !== undefined &&
    ("schema" in trailingOpts || "database" in trailingOpts || "db" in trailingOpts || "alias" in trailingOpts);
  const hasTargetKey =
    trailingOpts !== undefined && cfg.targetOptKeys.some((k) => k in trailingOpts);
  const hasIfExistsKey =
    trailingOpts !== undefined &&
    ("ifExists" in trailingOpts || "if_exists" in trailingOpts ||
      "ignoreMissing" in trailingOpts || "ignore_missing" in trailingOpts);

  if (posArgs.length >= 3) {
    if (isBoolLikeDropArg(posArgs[0]) && typeof posArgs[1] === "string" && typeof posArgs[2] === "string") {
      return isSchemaFirstPair(cleanDropStr(posArgs[1]), cleanDropStr(posArgs[2]))
        ? ["ifExists", "schema", cfg.targetKey]
        : ["ifExists", cfg.targetKey, "schema"];
    }
    if (typeof posArgs[0] === "string" && isBoolLikeDropArg(posArgs[1]) && typeof posArgs[2] === "string") {
      return isSchemaFirstPair(cleanDropStr(posArgs[0]), cleanDropStr(posArgs[2]))
        ? ["schema", "ifExists", cfg.targetKey]
        : [cfg.targetKey, "ifExists", "schema"];
    }
    if (typeof posArgs[0] === "string" && typeof posArgs[1] === "string") {
      return isSchemaFirstPair(cleanDropStr(posArgs[0]), cleanDropStr(posArgs[1]))
        ? ["schema", cfg.targetKey, "ifExists"]
        : [cfg.targetKey, "schema", "ifExists"];
    }
    return currentMapping;
  }
  if (posArgs.length === 2) {
    if (isBoolLikeDropArg(posArgs[0]) && typeof posArgs[1] === "string") {
      const s1 = cleanDropStr(posArgs[1]);
      return trailingOpts !== undefined && !hasSchemaKey && (s1 === "main" || s1 === "temp" || hasTargetKey)
        ? ["ifExists", "schema", cfg.targetKey]
        : ["ifExists", cfg.targetKey, "schema"];
    }
    if (typeof posArgs[0] === "string" && isBoolLikeDropArg(posArgs[1])) {
      const s0 = cleanDropStr(posArgs[0]);
      return trailingOpts !== undefined && !hasSchemaKey && (s0 === "main" || s0 === "temp" || hasTargetKey)
        ? ["schema", "ifExists", cfg.targetKey]
        : [cfg.targetKey, "ifExists", "schema"];
    }
    if (typeof posArgs[0] === "string" && typeof posArgs[1] === "string" && !isBoolLikeDropArg(posArgs[1])) {
      return isSchemaFirstPair(cleanDropStr(posArgs[0]), cleanDropStr(posArgs[1]))
        ? ["schema", cfg.targetKey, "ifExists"]
        : [cfg.targetKey, "schema", "ifExists"];
    }
    return currentMapping;
  }
  if (posArgs.length === 1 && trailingOpts !== undefined) {
    if (isBoolLikeDropArg(posArgs[0]) && !hasIfExistsKey && hasTargetKey) {
      return ["ifExists", cfg.targetKey, "schema"];
    }
    if (typeof posArgs[0] === "string") {
      const s0 = cleanDropStr(posArgs[0]);
      if (!hasSchemaKey && (s0 === "main" || s0 === "temp" || hasTargetKey)) {
        return cfg.singleSchemaMapping;
      }
    }
  }
  return currentMapping;
}

export function normalizeSchemaDropIndexAndTrigger(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (methodName === "dropIndex" || scopedKey === "schema.dropIndex") {
    effectiveParamMapping = resolveDropPositionalMapping(args, effectiveParamMapping, {
      targetKey: "indexName",
      targetOptKeys: ["indexName", "index_name", "index", "name"],
      singleSchemaMapping: ["schema", "indexName", "ifExists"],
    });
  }
  if (methodName === "dropTrigger" || scopedKey === "schema.dropTrigger") {
    effectiveParamMapping = resolveDropPositionalMapping(args, effectiveParamMapping, {
      targetKey: "name",
      targetOptKeys: ["name", "triggerName", "trigger_name", "trigger"],
      singleSchemaMapping: ["schema", "name", "ifExists"],
    });
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function normalizeSchemaDescribeAndDropTable(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (
    methodName === "describeTable" ||
    scopedKey === "schema.describeTable" ||
    scopedKey === "schema.describe" ||
    methodName === "listConstraints" ||
    scopedKey === "schema.listConstraints" ||
    scopedKey === "schema.constraints" ||
    (methodName === "constraints" &&
      (groupName === "schema" || groupName === "core")) ||
    methodName === "enableVersioning" ||
    methodName === "versioning" ||
    scopedKey === "core.enableVersioning" ||
    scopedKey === "core.versioning"
  ) {
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !Array.isArray(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1])
    ) {
      effectiveParamMapping = ["schema"];
    } else if (typeof args[0] === "string" && typeof args[1] === "string") {
      const firstLower = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      const secondLower = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      if (
        ((firstLower === "main" || firstLower === "temp") &&
          !["main", "temp"].includes(secondLower)) ||
        (!firstLower.includes(".") && secondLower.includes("."))
      ) {
        effectiveParamMapping = ["schema", "table"];
      }
    }
  }

  if (
    methodName === "dropTable" ||
    scopedKey === "schema.dropTable" ||
    scopedKey === "schema.drop" ||
    methodName === "disableVersioning" ||
    scopedKey === "core.disableVersioning"
  ) {
    effectiveParamMapping = resolveDropPositionalMapping(args, effectiveParamMapping, {
      targetKey: "table",
      targetOptKeys: ["table", "tableName", "table_name", "name", "tbl"],
      singleSchemaMapping: ["schema"],
    });
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
