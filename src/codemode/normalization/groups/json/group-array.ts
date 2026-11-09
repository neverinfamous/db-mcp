/**
 * db-mcp - JSON groupArray Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeJsonGroupArray(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (methodName === "groupArray" || scopedKey === "json.groupArray") {
    const isWhereLikeGroupStr = (s: string): boolean => {
      const trimmed = s.trim();
      if (/^\s*case\b[\s\S]*\bend\s*$/i.test(trimmed)) return false;
      if (
        (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          !/^\[\s*["']/.test(trimmed))
      ) {
        return true;
      }
      const unquoted = trimmed
        .replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/g, " ")
        .replace(/->>?/g, " ");
      return /[=<>!;]|--|\/\*|\s+(?:is|in|like|glob|between|and|or|not)\s+|^\s*not\s+/i.test(
        unquoted,
      );
    };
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
        const rawValCol = args[2].trim();
        const isWhereLikeValCol = isWhereLikeGroupStr(rawValCol);
        const hasFourthColArg =
          args.length >= 4 &&
          typeof args[3] === "string" &&
          !args[3].trim().startsWith("$") &&
          !isBoolLikeStr(args[3]) &&
          !isNumLikeStr(args[3]) &&
          !isWhereLikeGroupStr(args[3]);
        const isSchemaPrefix =
          ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) && hasFourthColArg);
        if (
          isSchemaPrefix &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !rawTbl.startsWith("$") &&
          !rawValCol.startsWith("$") &&
          !rawValCol.startsWith("[") &&
          !rawValCol.startsWith("{") &&
          !isBoolLikeStr(rawValCol) &&
          !isNumLikeStr(rawValCol) &&
          !isWhereLikeValCol
        ) {
          if (
            ["main", "temp"].includes(cleanArg0.toLowerCase()) &&
            /^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl)
          ) {
            const dotIdx = rawTbl.indexOf(".");
            const tblPart = rawTbl.slice(0, dotIdx);
            const colPart = rawTbl.slice(dotIdx + 1);
            args = [`${cleanArg0}.${tblPart}`, colPart, ...args.slice(2)];
          } else {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl) ||
              /^(?:[a-zA-Z_][a-zA-Z0-9_]*|"(?:[^"]|"")+"|'[^']*'|`(?:[^`]|``)+`|\[[^\]]+\])\./.test(
                rawTbl,
              )
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        } else if (
          (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
            (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1) &&
              hasFourthColArg)) &&
          cleanArg0 !== "" &&
          !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          !args[0].trim().startsWith("$") &&
          !rawValCol.startsWith("$") &&
          !rawValCol.startsWith("[") &&
          !rawValCol.startsWith("{") &&
          !isBoolLikeStr(rawValCol) &&
          !isNumLikeStr(rawValCol) &&
          !isWhereLikeValCol
        ) {
          const rawArg0 = args[0].trim();
          if (
            ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
            /^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0)
          ) {
            const dotIdx = rawArg0.indexOf(".");
            const tblPart = rawArg0.slice(0, dotIdx);
            const colPart = rawArg0.slice(dotIdx + 1);
            args = [`${cleanArg1}.${tblPart}`, colPart, ...args.slice(2)];
          } else {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
              /^["'`[].*["'`\]]$/.test(rawArg0) ||
              /^(?:[a-zA-Z_][a-zA-Z0-9_]*|"(?:[^"]|"")+"|'[^']*'|`(?:[^`]|``)+`|\[[^\]]+\])\./.test(
                rawArg0,
              )
                ? `${cleanArg1}.${rawArg0}`
                : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        }
      } else if (
        args.length === 3 &&
        isRecord(args[2]) &&
        !(
          ("operator" in args[2] || "op" in args[2] || "val" in args[2]) &&
          !Object.keys(args[2]).some((k) => k.trim().startsWith("$"))
        ) &&
        ("valueColumn" in args[2] ||
          "valColumn" in args[2] ||
          "valueCol" in args[2] ||
          "valueColumnName" in args[2] ||
          "column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
          "value" in args[2] ||
          "jsonColumn" in args[2] ||
          "json_column" in args[2] ||
          "dataColumn" in args[2] ||
          "data_column" in args[2]) &&
        !(
          "table" in args[2] ||
          "tableName" in args[2] ||
          "table_name" in args[2] ||
          "name" in args[2] ||
          "tbl" in args[2]
        ) &&
        (((["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0)) &&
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
    const isArg0DottedWithNonValueColArg1 =
      args.length >= 2 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      (typeof args[1] === "boolean" ||
        typeof args[1] === "number" ||
        typeof args[1] === "bigint" ||
        (typeof args[1] === "string" &&
          (isBoolLikeStr(args[1]) ||
            isNumLikeStr(args[1]) ||
            isWhereLikeGroupStr(args[1]))) ||
        (typeof args[1] !== "string" &&
          args[1] !== undefined &&
          args[1] !== null &&
          !(arg1StrArray?.length === 1 && typeof arg1StrArray[0] === "string")));
    const dynamicMapping: string[] = isArg0DottedWithNonValueColArg1
      ? ["table"]
      : ["table", "valueColumn"];
    const startIdx = isArg0DottedWithNonValueColArg1 ? 1 : 2;
    const restKeys = [
      "groupByColumn",
      "conditions",
      "allowExpressions",
      "limit",
      "offset",
    ];
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      const argStrArray =
        Array.isArray(arg) ||
        arg instanceof Set ||
        Object.prototype.toString.call(arg) === "[object Set]"
          ? Array.from(arg as Iterable<unknown>)
          : undefined;
      const isJsonConditionStr =
        typeof arg === "string" &&
        ((arg.trim().startsWith("{") && arg.trim().endsWith("}")) ||
          (arg.trim().startsWith("[") &&
            arg.trim().endsWith("]") &&
            !/^\[\s*["']/.test(arg.trim())));
      if (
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
        !isJsonConditionStr &&
        (typeof arg !== "string" || !isWhereLikeGroupStr(arg))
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
