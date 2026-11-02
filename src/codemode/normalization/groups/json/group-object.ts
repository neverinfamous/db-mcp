/**
 * db-mcp - JSON groupObject Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeJsonGroupObject(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (methodName === "groupObject" || scopedKey === "json.groupObject") {
    const isAggStr = (val: unknown): boolean =>
      typeof val === "string" &&
      /^(count|sum|avg|min|max|group_concat|total)\s*\(/i.test(val.trim());
    const isBoolLikeStr = (s: string): boolean =>
      ["true", "false"].includes(
        s
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase(),
      );
    const isNumLikeStr = (s: string): boolean =>
      /^-?\d+$/.test(
        s
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim(),
      );
    const isJsonConditionStr = (val: unknown): boolean =>
      typeof val === "string" &&
      ((val.trim().startsWith("{") && val.trim().endsWith("}")) ||
        (val.trim().startsWith("[") &&
          val.trim().endsWith("]") &&
          !/^\[\s*["']/.test(val.trim())));
    const isSqlConditionStr = (val: unknown): boolean => {
      if (typeof val !== "string" || /^\s*case\b[\s\S]*\bend\s*$/i.test(val)) {
        return false;
      }
      const unquoted = val
        .replace(
          /'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/g,
          " ",
        )
        .replace(/->>?/g, " ");
      return /[=<>!;]|--|\/\*|\s+(?:is|in|like|glob|between|and|or|not)\s+|^\s*not\s+/i.test(
        unquoted,
      );
    };
    const hasExplicitValOrAggInObj = (val: unknown): boolean =>
      isRecord(val) &&
      ("valueColumn" in val ||
        "value" in val ||
        "valColumn" in val ||
        "valueCol" in val ||
        "valueColumnName" in val ||
        "aggregateFunction" in val ||
        "aggregate" in val ||
        "agg" in val ||
        "aggFunction" in val ||
        "column" in val ||
        "columnName" in val ||
        "col" in val);
    const hasExplicitKeyInObj = (val: unknown): boolean =>
      isRecord(val) &&
      ("keyColumn" in val ||
        "keyCol" in val ||
        "keyColumnName" in val ||
        "key" in val);

    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (typeof args[2] === "string") {
        const rawSecondCol = args[2].trim();
        const isWhereLikeSecondCol =
          isJsonConditionStr(rawSecondCol) ||
          (isSqlConditionStr(rawSecondCol) && !isAggStr(rawSecondCol));
        const isSchemaPrefix =
          ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            /^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) &&
            !isAggStr(args[2]));
        if (
          isSchemaPrefix &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !rawTbl.startsWith("$") &&
          !rawSecondCol.startsWith("$") &&
          !rawSecondCol.startsWith("[") &&
          !rawSecondCol.startsWith("{") &&
          !isBoolLikeStr(rawSecondCol) &&
          !isNumLikeStr(rawSecondCol) &&
          !isWhereLikeSecondCol
        ) {
          if (
            /^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl)
          ) {
            const dotIdx = rawTbl.indexOf(".");
            const tblPart = rawTbl.slice(0, dotIdx);
            const colPart = rawTbl.slice(dotIdx + 1);
            args = [`${cleanArg0}.${tblPart}`, colPart, ...args.slice(2)];
          } else {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        } else if (
          (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
            (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(
                args[0].trim(),
              ) &&
              !isAggStr(args[2]))) &&
          cleanArg0 !== "" &&
          !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          !args[0].trim().startsWith("$") &&
          !rawSecondCol.startsWith("$") &&
          !rawSecondCol.startsWith("[") &&
          !rawSecondCol.startsWith("{") &&
          !isBoolLikeStr(rawSecondCol) &&
          !isNumLikeStr(rawSecondCol) &&
          !isWhereLikeSecondCol
        ) {
          const rawArg0 = args[0].trim();
          if (
            /^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0)
          ) {
            const dotIdx = rawArg0.indexOf(".");
            const tblPart = rawArg0.slice(0, dotIdx);
            const colPart = rawArg0.slice(dotIdx + 1);
            args = [`${cleanArg1}.${tblPart}`, colPart, ...args.slice(2)];
          } else {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
              /^["'`[].*["'`\]]$/.test(rawArg0)
                ? `${cleanArg1}.${rawArg0}`
                : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        }
      } else if (
        args.length === 3 &&
        isRecord(args[2]) &&
        (hasExplicitValOrAggInObj(args[2]) || hasExplicitKeyInObj(args[2])) &&
        !(
          "table" in args[2] ||
          "tableName" in args[2] ||
          "table_name" in args[2] ||
          "name" in args[2] ||
          "tbl" in args[2]
        ) &&
        (((["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            hasExplicitKeyInObj(args[2]) &&
            hasExplicitValOrAggInObj(args[2]))) &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !rawTbl.startsWith("$")) ||
          (["main", "temp"].includes(cleanArg1.toLowerCase()) &&
            cleanArg0 !== "" &&
            !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
            !args[0].trim().startsWith("$")))
      ) {
        const isSwapped =
          ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !["main", "temp"].includes(cleanArg0.toLowerCase());
        const schemaPart = isSwapped ? cleanArg1 : cleanArg0;
        const tblPart = isSwapped ? args[0].trim() : rawTbl;
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tblPart) ||
          /^["'`[].*["'`\]]$/.test(tblPart)
            ? `${schemaPart}.${tblPart}`
            : `"${schemaPart}"."${tblPart.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    const arg1StrArray =
      Array.isArray(args[1]) ||
      args[1] instanceof Set ||
      Object.prototype.toString.call(args[1]) === "[object Set]"
        ? Array.from(args[1] as Iterable<unknown>)
        : undefined;
    const isArg0DottedWithNonColArg1 =
      args.length >= 2 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      (typeof args[1] === "boolean" ||
        typeof args[1] === "number" ||
        typeof args[1] === "bigint" ||
        (typeof args[1] === "string" &&
          (isBoolLikeStr(args[1]) ||
            isNumLikeStr(args[1]) ||
            (isSqlConditionStr(args[1]) && !isAggStr(args[1])) ||
            isJsonConditionStr(args[1]))) ||
        (typeof args[1] !== "string" &&
          args[1] !== undefined &&
          args[1] !== null &&
          !(arg1StrArray?.length === 1 && typeof arg1StrArray[0] === "string")));

    const omittedKeyColumn =
      typeof args[1] === "string" &&
      (args.length === 2 ||
        isAggStr(args[1]) ||
        isJsonConditionStr(args[2]) ||
        (isSqlConditionStr(args[2]) && !isAggStr(args[2])) ||
        (typeof args[2] !== "string" &&
          args[2] !== undefined &&
          !hasExplicitValOrAggInObj(args[2])));

    const dynamicMapping: string[] = ["table"];
    let restStartIdx: number;
    if (isArg0DottedWithNonColArg1) {
      restStartIdx = 1;
    } else if (omittedKeyColumn) {
      dynamicMapping.push(
        isAggStr(args[1]) ? "aggregateFunction" : "valueColumn",
      );
      restStartIdx = 2;
    } else {
      dynamicMapping.push(
        "keyColumn",
        isAggStr(args[2]) ? "aggregateFunction" : "valueColumn",
      );
      restStartIdx = 3;
    }

    const restKeys = [
      "groupByColumn",
      "conditions",
      "allowExpressions",
      "limit",
      "offset",
    ];
    for (let i = restStartIdx; i < args.length; i++) {
      const arg = args[i];
      const argStrArray =
        Array.isArray(arg) ||
        arg instanceof Set ||
        Object.prototype.toString.call(arg) === "[object Set]"
          ? Array.from(arg as Iterable<unknown>)
          : undefined;
      if (isAggStr(arg) && !dynamicMapping.includes("aggregateFunction")) {
        dynamicMapping.push("aggregateFunction");
      } else if (
        typeof arg === "boolean" ||
        (typeof arg === "string" && isBoolLikeStr(arg))
      ) {
        if (!dynamicMapping.includes("allowExpressions")) {
          dynamicMapping.push("allowExpressions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" && isNumLikeStr(arg))
      ) {
        if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        (typeof arg === "string" ||
          arg === undefined ||
          arg === null ||
          (argStrArray?.length === 1 && typeof argStrArray[0] === "string")) &&
        !dynamicMapping.includes("groupByColumn") &&
        !isJsonConditionStr(arg) &&
        !isSqlConditionStr(arg)
      ) {
        dynamicMapping.push("groupByColumn");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
