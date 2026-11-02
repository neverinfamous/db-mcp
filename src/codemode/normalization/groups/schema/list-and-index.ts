import type { PositionalNormalizationState } from "../../types.js";
import { isSetOrMap } from "../../primitives.js";
import { isRecord } from "../../../../utils/type-guards.js";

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
  if (
    methodName === "getIndexes" ||
    methodName === "listIndexes" ||
    scopedKey === "schema.getIndexes" ||
    scopedKey === "schema.indexes" ||
    scopedKey === "schema.listIndexes" ||
    scopedKey === "core.getIndexes" ||
    scopedKey === "core.indexes" ||
    scopedKey === "core.listIndexes"
  ) {
    const stripQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isBoolLike = (val: unknown): boolean =>
      typeof val === "boolean" ||
      val === 1 ||
      val === 0 ||
      val === 1n ||
      val === 0n ||
      (typeof val === "string" &&
        ["true", "false", "1", "0"].includes(
          val
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    if (args.length === 1 && isBoolLike(args[0])) {
      effectiveParamMapping = ["excludeSystemIndexes", "table", "schema"];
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
      const defaultRest = ["table", "excludeSystemIndexes", "schema"];
      for (const arg of args) {
        if (arg === undefined || arg === null) {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        } else if (
          isBoolLike(arg) &&
          !dynamicMapping.includes("excludeSystemIndexes")
        ) {
          dynamicMapping.push("excludeSystemIndexes");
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
  if (
    methodName === "listTriggers" ||
    methodName === "triggers" ||
    scopedKey === "schema.listTriggers" ||
    scopedKey === "schema.triggers" ||
    scopedKey === "core.listTriggers" ||
    scopedKey === "core.triggers"
  ) {
    const stripQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isBoolLike = (val: unknown): boolean =>
      typeof val === "boolean" ||
      val === 1 ||
      val === 0 ||
      val === 1n ||
      val === 0n ||
      (typeof val === "string" &&
        ["true", "false", "1", "0"].includes(
          val
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));
    if (args.length === 1 && isBoolLike(args[0])) {
      effectiveParamMapping = ["excludeSystemTriggers", "table", "schema"];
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
      const defaultRest = ["table", "excludeSystemTriggers", "schema"];
      for (const arg of args) {
        if (arg === undefined || arg === null) {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        } else if (
          isBoolLike(arg) &&
          !dynamicMapping.includes("excludeSystemTriggers")
        ) {
          dynamicMapping.push("excludeSystemTriggers");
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

export function normalizeSchemaCreateIndex(
  state: PositionalNormalizationState,
  _methodName: string,
  _scopedKey: string | undefined,
  _groupName: string | undefined,
  isCreateIndex: boolean,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (isCreateIndex) {
    const stripOuterQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isColumnListOrExpr = (s: string): boolean =>
      /[(),]|\s+(?:ASC|DESC|COLLATE)\b|^\[.*\]$/i.test(s.trim());
    const isIndexLike = (s: string): boolean => {
      const base =
        stripOuterQuotes(s)
          .split(".")
          .pop()
          ?.replace(/^["'`[]|["'`\]]$/g, "")
          .trim() ?? "";
      return /^(?:idx|ix|uq|uniq|unique|index|fk|pk)[_-]|[_-](?:idx|ix|uq|uniq|unique|index)$/i.test(
        base,
      );
    };
    const isBoolStr = (s: string): boolean =>
      ["true", "false", "1", "0"].includes(stripOuterQuotes(s).toLowerCase());
    const isBoolArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" && isBoolStr(v));
    const isKnownSchemaStr = (s: string): boolean =>
      ["main", "temp"].includes(stripOuterQuotes(s).toLowerCase());
    const isWhereLikeStr = (s: string): boolean =>
      /[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)\b/i.test(s.trim());

    let baseMapping: string[];
    if (
      args.length >= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      (Array.isArray(args[3]) ||
        isSetOrMap(args[3]) ||
        (typeof args[3] === "string" &&
          !isBoolStr(args[3]) &&
          !isKnownSchemaStr(args[3]) &&
          !isWhereLikeStr(args[3]) &&
          (isColumnListOrExpr(args[3]) ||
            (isKnownSchemaStr(args[0]) &&
              (isIndexLike(args[1]) || isIndexLike(args[2]))))))
    ) {
      baseMapping =
        isIndexLike(args[2]) && !isIndexLike(args[1])
          ? ["schema", "table", "indexName", "columns"]
          : ["schema", "indexName", "table", "columns"];
    } else if (
      args.length >= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      (Array.isArray(args[2]) ||
        isSetOrMap(args[2]) ||
        (typeof args[2] === "string" && isColumnListOrExpr(args[2]))) &&
      typeof args[3] === "string" &&
      !isBoolStr(args[3]) &&
      !isKnownSchemaStr(args[3]) &&
      !isWhereLikeStr(args[3]) &&
      (isKnownSchemaStr(args[0]) ||
        (!isIndexLike(args[0]) && isIndexLike(args[3])))
    ) {
      baseMapping = ["schema", "table", "columns", "indexName"];
    } else {
      const isTableIndexCols =
        args.length >= 3 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        !isIndexLike(args[0]) &&
        isIndexLike(args[1]) &&
        (Array.isArray(args[2]) ||
          isSetOrMap(args[2]) ||
          (typeof args[2] === "string" &&
            !isBoolStr(args[2]) &&
            !isIndexLike(args[2])));
      const isIndexFirst =
        !isTableIndexCols &&
        args.length >= 3 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        (Array.isArray(args[2]) ||
          isSetOrMap(args[2]) ||
          (typeof args[2] === "string" &&
            ((isIndexLike(args[0]) && !isIndexLike(args[2])) ||
              (isColumnListOrExpr(args[2]) && !isColumnListOrExpr(args[0])))));
      baseMapping = isTableIndexCols
        ? ["table", "indexName", "columns"]
        : isIndexFirst
          ? ["indexName", "table", "columns"]
          : ["table", "columns", "indexName"];
    }
    if (args.length > baseMapping.length) {
      const dynamicMapping = [...baseMapping];
      const boolKeys = ["unique", "ifNotExists"];
      for (let i = baseMapping.length; i < args.length; i++) {
        const arg = args[i];
        const cleanStr =
          typeof arg === "string" ? stripOuterQuotes(arg).toLowerCase() : "";
        if (isBoolArg(arg)) {
          const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
          if (nextBool !== undefined) {
            dynamicMapping.push(nextBool);
          }
        } else if (
          typeof arg === "string" &&
          ["main", "temp"].includes(cleanStr) &&
          !dynamicMapping.includes("schema")
        ) {
          dynamicMapping.push("schema");
        } else if (typeof arg === "string" && !dynamicMapping.includes("condition")) {
          dynamicMapping.push("condition");
        } else if (typeof arg === "string" && !dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        } else {
          const restKeys = ["unique", "ifNotExists", "condition", "schema"];
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    } else {
      effectiveParamMapping = baseMapping;
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
