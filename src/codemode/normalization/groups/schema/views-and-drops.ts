import type { PositionalNormalizationState } from "../../types.js";
import { isSetOrMap } from "../../primitives.js";
import { isRecord } from "../../../../utils/type-guards.js";

export function normalizeSchemaViewsAndCreateTable(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  isListViews: boolean,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (isListViews) {
    const restKeys = [
      "pattern",
      "excludeSystemViews",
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
    const hasPatternKey =
      trailingOpts !== undefined &&
      ("pattern" in trailingOpts ||
        "filter" in trailingOpts ||
        "like" in trailingOpts ||
        "query" in trailingOpts ||
        "search" in trailingOpts ||
        "name" in trailingOpts ||
        "view" in trailingOpts ||
        "viewName" in trailingOpts ||
        "view_name" in trailingOpts ||
        "table" in trailingOpts ||
        "tableName" in trailingOpts ||
        "table_name" in trailingOpts ||
        "tbl" in trailingOpts ||
        "where" in trailingOpts ||
        "whereClause" in trailingOpts);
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
      if (isBoolLike && !dynamicMapping.includes("excludeSystemViews")) {
        dynamicMapping.push("excludeSystemViews");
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
              hasPatternKey)) &&
          !dynamicMapping.includes("schema")
        ) {
          dynamicMapping.push("schema");
        } else if (!dynamicMapping.includes("pattern")) {
          dynamicMapping.push("pattern");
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

  if (methodName === "createView" || scopedKey === "schema.createView") {
    const looksLikeViewQuery = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/))*\s*(?:SELECT|WITH|VALUES)\b/i.test(
        v,
      );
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
    const hasViewKey =
      trailingOpts !== undefined &&
      ("viewName" in trailingOpts ||
        "view_name" in trailingOpts ||
        "view" in trailingOpts ||
        "name" in trailingOpts ||
        "tableName" in trailingOpts ||
        "table_name" in trailingOpts ||
        "table" in trailingOpts ||
        "tbl" in trailingOpts);
    const hasQueryKey =
      trailingOpts !== undefined &&
      ("selectQuery" in trailingOpts ||
        "select_query" in trailingOpts ||
        "query" in trailingOpts ||
        "sql" in trailingOpts ||
        "select" in trailingOpts);

    const isBuiltinSchemaName = (v: unknown): boolean =>
      typeof v === "string" &&
      ["main", "temp"].includes(
        v
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase(),
      );
    const isBoolString = (v: string): boolean =>
      ["true", "false", "1", "0"].includes(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase(),
      );

    if (
      posArgs.length === 1 &&
      typeof posArgs[0] === "string" &&
      trailingOpts !== undefined &&
      !hasSchemaKey &&
      hasViewKey
    ) {
      effectiveParamMapping = ["schema"];
    } else if (
      posArgs.length === 2 &&
      typeof posArgs[0] === "string" &&
      typeof posArgs[1] === "string" &&
      !looksLikeViewQuery(posArgs[1]) &&
      trailingOpts !== undefined &&
      hasQueryKey
    ) {
      effectiveParamMapping =
        isBuiltinSchemaName(posArgs[1]) && !isBuiltinSchemaName(posArgs[0])
          ? ["viewName", "schema"]
          : ["schema", "viewName"];
    } else {
      const hasThreeNonQueryStrings =
        posArgs.length >= 3 &&
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        typeof posArgs[2] === "string" &&
        !looksLikeViewQuery(posArgs[1]) &&
        looksLikeViewQuery(posArgs[2]);
      const isViewThenSchema =
        hasThreeNonQueryStrings &&
        isBuiltinSchemaName(posArgs[1]) &&
        !isBuiltinSchemaName(posArgs[0]);
      const isSchemaFirst = hasThreeNonQueryStrings && !isViewThenSchema;
      const boolKeys = ["replace", "ifNotExists", "temporary"];
      const dynamicMapping: string[] = isViewThenSchema
        ? ["viewName", "schema", "selectQuery"]
        : isSchemaFirst
          ? ["schema", "viewName", "selectQuery"]
          : ["viewName", "selectQuery"];
      const startIdx = hasThreeNonQueryStrings ? 3 : 2;
      let boolIdx = 0;
      for (let i = startIdx; i < posArgs.length; i++) {
        const arg = posArgs[i];
        if (
          typeof arg === "string" &&
          !isBoolString(arg) &&
          !dynamicMapping.includes("schema")
        ) {
          dynamicMapping.push("schema");
        } else if (boolIdx < boolKeys.length) {
          dynamicMapping.push(boolKeys[boolIdx] ?? "replace");
          boolIdx++;
        } else if (!dynamicMapping.includes("schema")) {
          dynamicMapping.push("schema");
        }
      }
      if (hasThreeNonQueryStrings || posArgs.length > 2) {
        effectiveParamMapping = dynamicMapping;
      }
    }
  }

  if (
    (methodName === "createTable" ||
      methodName === "create" ||
      scopedKey === "schema.createTable" ||
      scopedKey === "schema.create" ||
      scopedKey === "core.createTable" ||
      scopedKey === "core.create") &&
    groupName !== "vector" &&
    scopedKey !== "vector.createTable" &&
    groupName !== "geo" &&
    scopedKey !== "geo.createTable"
  ) {
    const isTwoStringsBeforeCols =
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      (Array.isArray(args[2]) || isRecord(args[2]) || isSetOrMap(args[2]));
    const cleanFirst =
      typeof args[0] === "string"
        ? args[0]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const cleanSecond =
      typeof args[1] === "string"
        ? args[1]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase()
        : "";
    const isTableThenSchema =
      isTwoStringsBeforeCols &&
      (cleanSecond === "main" || cleanSecond === "temp") &&
      cleanFirst !== "main" &&
      cleanFirst !== "temp";
    const boolKeys = ["ifNotExists", "strict", "withoutRowid", "temporary"];
    const dynamicMapping: string[] = isTwoStringsBeforeCols
      ? isTableThenSchema
        ? ["table", "schema", "columns"]
        : ["schema", "table", "columns"]
      : ["table", "columns"];
    const startIdx = isTwoStringsBeforeCols ? 3 : 2;
    const isBoolStr = (v: string): boolean =>
      ["true", "false", "1", "0"].includes(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase(),
      );
    let boolIdx = 0;
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (
        typeof arg === "string" &&
        !isBoolStr(arg) &&
        !dynamicMapping.includes("schema")
      ) {
        dynamicMapping.push("schema");
      } else if (boolIdx < boolKeys.length) {
        dynamicMapping.push(boolKeys[boolIdx] ?? "ifNotExists");
        boolIdx++;
      } else if (!dynamicMapping.includes("schema")) {
        dynamicMapping.push("schema");
      }
    }
    if (isTwoStringsBeforeCols || args.length > 2) {
      effectiveParamMapping = dynamicMapping;
    }
  }

  if (methodName === "dropView" || scopedKey === "schema.dropView") {
    const isBoolLikeArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        ["true", "false", "1", "0"].includes(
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
    const hasViewKey =
      trailingOpts !== undefined &&
      ("viewName" in trailingOpts ||
        "view_name" in trailingOpts ||
        "view" in trailingOpts ||
        "name" in trailingOpts ||
        "tableName" in trailingOpts ||
        "table_name" in trailingOpts ||
        "table" in trailingOpts ||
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
          ? ["ifExists", "schema", "viewName"]
          : ["ifExists", "viewName", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        isBoolLikeArg(posArgs[1]) &&
        typeof posArgs[2] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[2]),
        )
          ? ["schema", "ifExists", "viewName"]
          : ["viewName", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string"
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "viewName", "ifExists"]
          : ["viewName", "schema", "ifExists"];
      }
    } else if (posArgs.length === 2) {
      if (isBoolLikeArg(posArgs[0]) && typeof posArgs[1] === "string") {
        const s1 = cleanStr(posArgs[1]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s1 === "main" || s1 === "temp" || hasViewKey)
            ? ["ifExists", "schema", "viewName"]
            : ["ifExists", "viewName", "schema"];
      } else if (typeof posArgs[0] === "string" && isBoolLikeArg(posArgs[1])) {
        const s0 = cleanStr(posArgs[0]);
        effectiveParamMapping =
          trailingOpts !== undefined &&
          !hasSchemaKey &&
          (s0 === "main" || s0 === "temp" || hasViewKey)
            ? ["schema", "ifExists", "viewName"]
            : ["viewName", "ifExists", "schema"];
      } else if (
        typeof posArgs[0] === "string" &&
        typeof posArgs[1] === "string" &&
        !isBoolLikeArg(posArgs[1])
      ) {
        effectiveParamMapping = isSchemaFirstPair(
          cleanStr(posArgs[0]),
          cleanStr(posArgs[1]),
        )
          ? ["schema", "viewName", "ifExists"]
          : ["viewName", "schema", "ifExists"];
      }
    } else if (posArgs.length === 1 && trailingOpts !== undefined) {
      if (isBoolLikeArg(posArgs[0])) {
        if (!hasIfExistsKey && hasViewKey) {
          effectiveParamMapping = ["ifExists", "viewName", "schema"];
        }
      } else if (typeof posArgs[0] === "string") {
        const s0 = cleanStr(posArgs[0]);
        if (!hasSchemaKey && (s0 === "main" || s0 === "temp" || hasViewKey)) {
          effectiveParamMapping = ["schema", "viewName", "ifExists"];
        }
      }
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
