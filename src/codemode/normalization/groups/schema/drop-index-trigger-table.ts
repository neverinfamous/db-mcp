import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

export function normalizeSchemaDropIndexAndTrigger(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (methodName === "dropIndex" || scopedKey === "schema.dropIndex") {
    const isBoolLikeArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
          v
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const cleanStr = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const isSchemaFirstPair = (s0: string, s1: string): boolean =>
      ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
      (!s0.includes(".") && s1.includes("."));

    const lastArg = args[args.length - 1];
    const trailingOpts =
      args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
    const hasSchemaKey =
      trailingOpts !== undefined &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const hasIndexKey =
      trailingOpts !== undefined &&
      ("indexName" in trailingOpts ||
        "index_name" in trailingOpts ||
        "index" in trailingOpts ||
        "name" in trailingOpts);
    const hasIfExistsKey =
      trailingOpts !== undefined &&
      ("ifExists" in trailingOpts ||
        "if_exists" in trailingOpts ||
        "ignoreMissing" in trailingOpts ||
        "ignore_missing" in trailingOpts);

    if (posArgs.length >= 3) {
      if (
        isBoolLikeArg(posArgs[0]) &&
        typeof posArgs[1] === "string" &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[1]),
          cleanStr(posArgs[2]),
        )
          ? ["ifExists", "schema", "indexName"]
          : ["ifExists", "indexName", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        isBoolLikeArg(posArgs[1]) &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[2]),
        )
          ? ["schema", "ifExists", "indexName"]
          : ["indexName", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "indexName", "ifExists"]
          : ["indexName", "schema", "ifExists"];
      }
    } else if (posArgs.length === 2) {
      if (isBoolLikeArg(posArgs[0]) && typeof posArgs[1] === "string") {
        const s1 = cleanStr(posArgs[1]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s1 === "main" || s1 === "temp" || hasIndexKey)
            ? ["ifExists", "schema", "indexName"]
            : ["ifExists", "indexName", "schema"];
      } else if (typeof posArgs[0] === "string" && isBoolLikeArg(posArgs[1])) {
        const s0 = cleanStr(posArgs[0]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s0 === "main" || s0 === "temp" || hasIndexKey)
            ? ["schema", "ifExists", "indexName"]
            : ["indexName", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        !isBoolLikeArg(posArgs[1])
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "indexName", "ifExists"]
          : ["indexName", "schema", "ifExists"];
      }
    } else if (posArgs.length === 1 && trailingOpts !== undefined) {
      if (isBoolLikeArg(posArgs[0])) {
        if (!hasIfExistsKey && hasIndexKey) {
          effectiveParamMapping = ["ifExists", "indexName", "schema"];
        }
      } else if (typeof posArgs[0] === "string") {
        const s0 = cleanStr(posArgs[0]);
        if (!hasSchemaKey && (s0 === "main" || s0 === "temp" || hasIndexKey)) {
          effectiveParamMapping = ["schema", "indexName", "ifExists"];
        }
      }
    }
  }

  if (methodName === "dropTrigger" || scopedKey === "schema.dropTrigger") {
    const isBoolLikeArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
          v
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const cleanStr = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const isSchemaFirstPair = (s0: string, s1: string): boolean =>
      ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
      (!s0.includes(".") && s1.includes("."));

    const lastArg = args[args.length - 1];
    const trailingOpts =
      args.length >= 2 && isRecord(lastArg) ? lastArg : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
    const hasSchemaKey =
      trailingOpts !== undefined &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const hasTriggerKey =
      trailingOpts !== undefined &&
      ("name" in trailingOpts ||
        "triggerName" in trailingOpts ||
        "trigger_name" in trailingOpts ||
        "trigger" in trailingOpts);
    const hasIfExistsKey =
      trailingOpts !== undefined &&
      ("ifExists" in trailingOpts ||
        "if_exists" in trailingOpts ||
        "ignoreMissing" in trailingOpts ||
        "ignore_missing" in trailingOpts);

    if (posArgs.length >= 3) {
      if (
        isBoolLikeArg(posArgs[0]) &&
        typeof posArgs[1] === "string" &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[1]),
          cleanStr(posArgs[2]),
        )
          ? ["ifExists", "schema", "name"]
          : ["ifExists", "name", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        isBoolLikeArg(posArgs[1]) &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[2]),
        )
          ? ["schema", "ifExists", "name"]
          : ["name", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "name", "ifExists"]
          : ["name", "schema", "ifExists"];
      }
    } else if (posArgs.length === 2) {
      if (isBoolLikeArg(posArgs[0]) && typeof posArgs[1] === "string") {
        const s1 = cleanStr(posArgs[1]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s1 === "main" || s1 === "temp" || hasTriggerKey)
            ? ["ifExists", "schema", "name"]
            : ["ifExists", "name", "schema"];
      } else if (typeof posArgs[0] === "string" && isBoolLikeArg(posArgs[1])) {
        const s0 = cleanStr(posArgs[0]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s0 === "main" || s0 === "temp" || hasTriggerKey)
            ? ["schema", "ifExists", "name"]
            : ["name", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        !isBoolLikeArg(posArgs[1])
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "name", "ifExists"]
          : ["name", "schema", "ifExists"];
      }
    } else if (posArgs.length === 1 && trailingOpts !== undefined) {
      if (isBoolLikeArg(posArgs[0])) {
        if (!hasIfExistsKey && hasTriggerKey) {
          effectiveParamMapping = ["ifExists", "name", "schema"];
        }
      } else if (typeof posArgs[0] === "string") {
        const s0 = cleanStr(posArgs[0]);
        if (!hasSchemaKey && (s0 === "main" || s0 === "temp" || hasTriggerKey)) {
          effectiveParamMapping = ["schema", "name", "ifExists"];
        }
      }
    }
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
    scopedKey === "core.constraints" ||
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
    const isBoolLikeArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
          v
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const cleanStr = (v: unknown): string =>
      typeof v === "string"
        ? v
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const isSchemaFirstPair = (s0: string, s1: string): boolean =>
      ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
      (!s0.includes(".") && s1.includes("."));

    const lastArg = args[args.length - 1];
    const trailingOpts =
      args.length >= 2 && isRecord(lastArg) && !Array.isArray(lastArg)
        ? lastArg
        : undefined;
    const posArgs = trailingOpts !== undefined ? args.slice(0, -1) : args;
    const hasSchemaKey =
      trailingOpts !== undefined &&
      ("schema" in trailingOpts ||
        "database" in trailingOpts ||
        "db" in trailingOpts ||
        "alias" in trailingOpts);
    const hasTableKey =
      trailingOpts !== undefined &&
      ("table" in trailingOpts ||
        "tableName" in trailingOpts ||
        "table_name" in trailingOpts ||
        "name" in trailingOpts ||
        "tbl" in trailingOpts);
    const hasIfExistsKey =
      trailingOpts !== undefined &&
      ("ifExists" in trailingOpts ||
        "if_exists" in trailingOpts ||
        "ignoreMissing" in trailingOpts ||
        "ignore_missing" in trailingOpts);

    if (posArgs.length >= 3) {
      if (
        isBoolLikeArg(posArgs[0]) &&
        typeof posArgs[1] === "string" &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[1]),
          cleanStr(posArgs[2]),
        )
          ? ["ifExists", "schema", "table"]
          : ["ifExists", "table", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        isBoolLikeArg(posArgs[1]) &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[2]),
        )
          ? ["schema", "ifExists", "table"]
          : ["table", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "table", "ifExists"]
          : ["table", "schema", "ifExists"];
      }
    } else if (posArgs.length === 2) {
      if (isBoolLikeArg(posArgs[0]) && typeof posArgs[1] === "string") {
        const s1 = cleanStr(posArgs[1]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s1 === "main" || s1 === "temp" || hasTableKey)
            ? ["ifExists", "schema", "table"]
            : ["ifExists", "table", "schema"];
      } else if (typeof posArgs[0] === "string" && isBoolLikeArg(posArgs[1])) {
        const s0 = cleanStr(posArgs[0]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s0 === "main" || s0 === "temp" || hasTableKey)
            ? ["schema", "ifExists", "table"]
            : ["table", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        !isBoolLikeArg(posArgs[1])
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "table", "ifExists"]
          : ["table", "schema", "ifExists"];
      }
    } else if (posArgs.length === 1 && trailingOpts !== undefined) {
      if (isBoolLikeArg(posArgs[0])) {
        if (!hasIfExistsKey && hasTableKey) {
          effectiveParamMapping = ["ifExists", "table", "schema"];
        }
      } else if (typeof posArgs[0] === "string") {
        const s0 = cleanStr(posArgs[0]);
        if (!hasSchemaKey && (s0 === "main" || s0 === "temp" || hasTableKey)) {
          effectiveParamMapping = ["schema"];
        }
      }
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
