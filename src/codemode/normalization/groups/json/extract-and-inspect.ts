/**
 * db-mcp - JSON Extract, Type, ArrayLength, Keys, and Each Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeJsonExtractAndInspect(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    (groupName !== "text" &&
      (methodName === "extract" ||
        scopedKey === "json.extract" ||
        (groupName === "json" && methodName === "get") ||
        scopedKey === "json.get")) ||
    methodName === "type" ||
    scopedKey === "json.type" ||
    methodName === "arrayLength" ||
    scopedKey === "json.arrayLength" ||
    methodName === "keys" ||
    scopedKey === "json.keys" ||
    methodName === "each" ||
    scopedKey === "json.each"
  ) {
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
        const rawCol = args[2].trim();
        const isWhereLikeCol =
          /[=<>!]|--|\/\*|;|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(
            rawCol,
          );
        const arg3Array =
          Array.isArray(args[3]) ||
          args[3] instanceof Set ||
          Object.prototype.toString.call(args[3]) === "[object Set]"
            ? Array.from(args[3] as Iterable<unknown>)
            : undefined;
        const hasPathFourthArg =
          args.length >= 4 &&
          (args[3] === null ||
            args[3] === undefined ||
            (typeof args[3] === "string" &&
              (args[3].trim().startsWith("$") ||
                /^\[\s*["']\s*\$/u.test(args[3].trim()))) ||
            (arg3Array !== undefined &&
              arg3Array.length > 0 &&
              typeof arg3Array[0] === "string" &&
              arg3Array[0].trim().startsWith("$")));
        const isSchemaPrefix =
          ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) && hasPathFourthArg);
        const isSwappedMainPrefix =
          (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
            (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1) &&
              hasPathFourthArg)) &&
          cleanArg0 !== "" &&
          !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          !args[0].trim().startsWith("$") &&
          !rawCol.startsWith("$") &&
          !rawCol.startsWith("[") &&
          !rawCol.startsWith("{") &&
          !/^(?:true|false|-?\d+)$/i.test(rawCol) &&
          !isWhereLikeCol;
        if (isSwappedMainPrefix) {
          const rawArg0 = args[0].trim();
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
            /^["'`[].*["'`\]]$/.test(rawArg0)
              ? `${cleanArg1}.${rawArg0}`
              : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        } else if (
          isSchemaPrefix &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !rawTbl.startsWith("$") &&
          !rawCol.startsWith("$") &&
          !rawCol.startsWith("[") &&
          !rawCol.startsWith("{") &&
          !/^(?:true|false|-?\d+)$/i.test(rawCol) &&
          !isWhereLikeCol
        ) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
        }
      } else if (
        args.length === 3 &&
        isRecord(args[2]) &&
        !(
          ("operator" in args[2] ||
            "op" in args[2] ||
            "value" in args[2] ||
            "val" in args[2]) &&
          !Object.keys(args[2]).some((k) => k.trim().startsWith("$"))
        ) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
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
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            ("column" in args[2] ||
              "columnName" in args[2] ||
              "column_name" in args[2] ||
              "jsonColumn" in args[2] ||
              "json_column" in args[2] ||
              "dataColumn" in args[2] ||
              "data_column" in args[2]))) &&
          cleanArg1 !== "" &&
          !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          !rawTbl.startsWith("$")) ||
          ((["main", "temp"].includes(cleanArg1.toLowerCase()) ||
            (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
            cleanArg0 !== "" &&
            !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
            !args[0].trim().startsWith("$")))
      ) {
        const isSwapped =
          (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
            (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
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
    const dynamicMapping: string[] = ["table", "column"];
    const restKeys = ["path", "conditions", "limit", "offset"];
    for (let i = 2; i < args.length; i++) {
      const arg = args[i];
      const argStrArray =
        Array.isArray(arg) ||
        arg instanceof Set ||
        Object.prototype.toString.call(arg) === "[object Set]"
          ? Array.from(arg as Iterable<unknown>)
          : undefined;
      if (
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" &&
          /^-?\d+$/.test(
            arg
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim(),
          ))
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
        typeof arg === "string" &&
        !arg.trim().startsWith("$") &&
        (((arg.trim().startsWith("{") && arg.trim().endsWith("}")) ||
          (arg.trim().startsWith("[") &&
            arg.trim().endsWith("]") &&
            !/^\[\s*["']/.test(arg.trim()))) ||
          /(?:[=<>!]|(?:\s+(?:IS|IN|LIKE|GLOB|BETWEEN|AND|OR)\s+))/i.test(
            arg,
          )) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (
        (typeof arg === "string" ||
          arg === undefined ||
          arg === null ||
          (argStrArray !== undefined &&
            argStrArray.length > 0 &&
            argStrArray.every((item) => typeof item === "string"))) &&
        !dynamicMapping.includes("path") &&
        (!dynamicMapping.includes("conditions") ||
          (typeof arg === "string" && arg.trim().startsWith("$")) ||
          (argStrArray !== undefined &&
            argStrArray.length > 0 &&
            typeof argStrArray[0] === "string" &&
            argStrArray[0].trim().startsWith("$")))
      ) {
        dynamicMapping.push("path");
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
    } else if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      isRecord(args[1]) &&
      (("operator" in args[1] ||
        "op" in args[1] ||
        "value" in args[1] ||
        "val" in args[1]) ||
        !(
          "column" in args[1] ||
          "col" in args[1] ||
          "field" in args[1] ||
          "columnName" in args[1] ||
          "jsonColumn" in args[1] ||
          "dataColumn" in args[1]
        ))
    ) {
      effectiveParamMapping = ["table", "conditions"];
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
