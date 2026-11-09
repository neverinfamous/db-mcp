import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

export { normalizeSchemaCreateIndex } from "./create-index.js";

export function normalizeSchemaListTablesIndexesTriggers(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  isListTables: boolean,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (isListTables) {
    const restKeys = [
      "search",
      "excludeSystemTables",
      "limit",
      "offset",
      "schema",
    ];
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
    const hasSearchKey =
      trailingOpts !== undefined &&
      ("search" in trailingOpts ||
        "pattern" in trailingOpts ||
        "filter" in trailingOpts ||
        "like" in trailingOpts ||
        "query" in trailingOpts ||
        "name" in trailingOpts ||
        "table" in trailingOpts ||
        "tableName" in trailingOpts ||
        "tbl" in trailingOpts);
    const dynamicMapping: string[] = [];
    for (let i = 0; i < posArgs.length; i++) {
      const arg = posArgs[i];
      if (arg === undefined) {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
        continue;
      }
      const isBoolLike =
        typeof arg === "boolean" ||
        (typeof arg === "string" &&
          ["true", "false"].includes(
            arg
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toLowerCase(),
          ));
      const isNumLike =
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" &&
          arg.trim() !== "" &&
          /^-?\d+$/.test(
            arg
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim(),
          ));
      if (isBoolLike && !dynamicMapping.includes("excludeSystemTables")) {
        dynamicMapping.push("excludeSystemTables");
      } else if (isNumLike && !dynamicMapping.includes("limit")) {
        dynamicMapping.push("limit");
      } else if (isNumLike && !dynamicMapping.includes("offset")) {
        dynamicMapping.push("offset");
      } else if (
        (arg === 0 || arg === 1 || arg === 0n || arg === 1n) &&
        !dynamicMapping.includes("excludeSystemTables")
      ) {
        dynamicMapping.push("excludeSystemTables");
      } else if (typeof arg === "string") {
        const cleaned = arg
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
        const nextStrArg = posArgs
          .slice(i + 1)
          .find(
            (a): a is string =>
              typeof a === "string" &&
              !["true", "false"].includes(
                a
                  .trim()
                  .replace(/^["'`]|["'`]$/g, "")
                  .trim()
                  .toLowerCase(),
              ) &&
              !/^-?\d+$/.test(
                a
                  .trim()
                  .replace(/^["'`]|["'`]$/g, "")
                  .trim(),
              ),
          );
        const thisHasMultiWildcard = arg.includes("%") || arg.includes("*");
        const nextHasMultiWildcard =
          nextStrArg !== undefined &&
          (nextStrArg.includes("%") || nextStrArg.includes("*"));
        const thisHasAnyWildcard = thisHasMultiWildcard || arg.includes("_");
        const nextHasAnyWildcard =
          nextStrArg !== undefined &&
          (nextHasMultiWildcard || nextStrArg.includes("_"));
        if (
          (cleaned === "main" ||
            cleaned === "temp" ||
            (!thisHasMultiWildcard && nextHasMultiWildcard) ||
            (!thisHasAnyWildcard && nextHasAnyWildcard) ||
            (trailingOpts !== undefined &&
              !hasSchemaKey &&
              hasSearchKey)) &&
          !dynamicMapping.includes("schema")
        ) {
          dynamicMapping.push("schema");
        } else if (!dynamicMapping.includes("search")) {
          dynamicMapping.push("search");
        } else if (!dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  const isGetIndexes =
    methodName === "getIndexes" ||
    methodName === "listIndexes" ||
    scopedKey === "schema.getIndexes" ||
    scopedKey === "schema.indexes" ||
    scopedKey === "schema.listIndexes" ||
    scopedKey === "core.getIndexes" ||
    scopedKey === "core.indexes" ||
    scopedKey === "core.listIndexes";
  const isListTriggers =
    methodName === "listTriggers" ||
    methodName === "triggers" ||
    scopedKey === "schema.listTriggers" ||
    scopedKey === "schema.triggers" ||
    scopedKey === "core.listTriggers" ||
    scopedKey === "core.triggers";
  if (isGetIndexes || isListTriggers) {
    const excludeKey = isGetIndexes
      ? "excludeSystemIndexes"
      : "excludeSystemTriggers";
    const stripQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isBoolLike = (val: unknown): boolean =>
      typeof val === "boolean" ||
      val === 1 ||
      val === 0 ||
      val === 1n ||
      val === 0n ||
      (typeof val === "string" &&
        ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
          val
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    if (args.length === 1 && isBoolLike(args[0])) {
      effectiveParamMapping = [excludeKey, "table", "schema"];
    } else if (args.length >= 2) {
      const stringArgs = args.filter(
        (a): a is string => typeof a === "string" && !isBoolLike(a),
      );
      const cleanStr0 = stringArgs[0] !== undefined ? stripQuotes(stringArgs[0]) : "";
      const cleanStr1 = stringArgs[1] !== undefined ? stripQuotes(stringArgs[1]) : "";
      const str0IsSchema = ["main", "temp"].includes(cleanStr0.toLowerCase());
      const str1IsSchema = ["main", "temp"].includes(cleanStr1.toLowerCase());
      const objArg = args.find((a) => isRecord(a));
      const objHasTableOnly =
        objArg !== undefined &&
        isRecord(objArg) &&
        !(
          "schema" in objArg ||
          "database" in objArg ||
          "db" in objArg ||
          "alias" in objArg
        ) &&
        ("table" in objArg ||
          "tableName" in objArg ||
          "table_name" in objArg ||
          "target" in objArg ||
          "name" in objArg ||
          "tbl" in objArg);
      const singleStrIsSchema =
        stringArgs.length === 1 && (str0IsSchema || objHasTableOnly);
      const firstStrIsSchema =
        stringArgs.length >= 2 &&
        ((str0IsSchema && !str1IsSchema) ||
          (!str1IsSchema && !cleanStr0.includes(".") && cleanStr1.includes(".")));

      const dynamicMapping: string[] = [];
      const defaultRest = ["table", excludeKey, "schema"];
      for (const arg of args) {
        if (arg === undefined || arg === null) {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        } else if (isBoolLike(arg) && !dynamicMapping.includes(excludeKey)) {
          dynamicMapping.push(excludeKey);
        } else if (typeof arg === "string") {
          if (singleStrIsSchema && !dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          } else if (firstStrIsSchema) {
            if (!dynamicMapping.includes("schema")) {
              dynamicMapping.push("schema");
            } else if (!dynamicMapping.includes("table")) {
              dynamicMapping.push("table");
            }
          } else {
            if (!dynamicMapping.includes("table")) {
              dynamicMapping.push("table");
            } else if (!dynamicMapping.includes("schema")) {
              dynamicMapping.push("schema");
            }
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
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

