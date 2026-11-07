/**
 * db-mcp - JSON Remove Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

function splitArg0UnquotedDots(arg0: unknown): string[] {
  if (typeof arg0 !== "string") return [];
  const trimmed = arg0.trim();
  const topDots = trimmed
    .replace(/"[^"]*"|'[^']*'|`[^`]*`|\[[^\]]*\]/g, "x")
    .split(".");
  if (topDots.length > 1) return topDots;
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    const inner = trimmed.slice(1, -1).trim();
    const innerDots = inner
      .replace(/"[^"]*"|'[^']*'|`[^`]*`|\[[^\]]*\]/g, "x")
      .split(".");
    if (innerDots.length > 1) return innerDots;
  }
  return topDots;
}

export function normalizeJsonRemove(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "remove" ||
    scopedKey === "json.remove" ||
    (groupName === "json" && methodName === "delete") ||
    scopedKey === "json.delete"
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
      if (args.length >= 4 && typeof args[2] === "string") {
        const rawCol = args[2].trim();
        const fourthArgList =
          args[3] instanceof Set ||
          Object.prototype.toString.call(args[3]) === "[object Set]"
            ? Array.from(args[3] as Iterable<unknown>)
            : args[3];
        const hasPathFourthArg =
          (typeof fourthArgList === "string" &&
            (fourthArgList.trim().startsWith("$") ||
              fourthArgList.trim().startsWith("["))) ||
          (Array.isArray(fourthArgList) &&
            fourthArgList.length > 0 &&
            typeof fourthArgList[0] === "string" &&
            fourthArgList[0].trim().startsWith("$")) ||
          (args.length === 4 &&
            isRecord(args[3]) &&
            ("path" in args[3] ||
              "jsonPath" in args[3] ||
              "targetPath" in args[3] ||
              "objectPath" in args[3] ||
              "arrayPath" in args[3] ||
              "paths" in args[3] ||
              "jsonPaths" in args[3] ||
              "keys" in args[3]));
        const isSchemaPrefix =
          ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) && hasPathFourthArg);
        const isSwappedMainPrefix =
          (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
            (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
          !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          cleanArg0 !== "" &&
          !args[0].trim().startsWith("$") &&
          !rawCol.startsWith("$") &&
          !rawCol.startsWith("[") &&
          !rawCol.startsWith("{") &&
          hasPathFourthArg;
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
          !rawCol.startsWith("{")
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
          ("operator" in args[2] || "op" in args[2] || "val" in args[2]) &&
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
            !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
            cleanArg0 !== "" &&
            !args[0].trim().startsWith("$")))
      ) {
        const isSwappedMainOpt =
          (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
            (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
          !["main", "temp"].includes(cleanArg0.toLowerCase());
        const schemaPart = isSwappedMainOpt ? cleanArg1 : cleanArg0;
        const tblPart = isSwappedMainOpt ? args[0].trim() : rawTbl;
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tblPart) ||
          /^["'`[].*["'`\]]$/.test(tblPart)
            ? `${schemaPart}.${tblPart}`
            : `"${schemaPart}"."${tblPart.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const arg0UnquotedDots = splitArg0UnquotedDots(args[0]);
    const hasDottedArg0 =
      arg0UnquotedDots.length >= 3 ||
      (arg0UnquotedDots.length === 2 &&
        !["main", "temp"].includes(
          (arg0UnquotedDots[0] ?? "").toLowerCase(),
        ));
    const secondArgList =
      args[1] instanceof Set ||
      Object.prototype.toString.call(args[1]) === "[object Set]"
        ? Array.from(args[1] as Iterable<unknown>)
        : args[1];
    const isDottedMultiPositionalPaths =
      hasDottedArg0 &&
      typeof args[1] === "string" &&
      args[1].trim().startsWith("$") &&
      typeof args[2] === "string" &&
      args[2].trim().startsWith("$");
    const isDottedPathsArray =
      hasDottedArg0 &&
      ((Array.isArray(secondArgList) &&
        secondArgList.length > 0 &&
        typeof secondArgList[0] === "string" &&
        secondArgList[0].trim().startsWith("$")) ||
        isDottedMultiPositionalPaths);
    const isDottedSinglePath =
      hasDottedArg0 &&
      !isDottedPathsArray &&
      typeof args[1] === "string" &&
      /^(\$|\$\.|\$\[)/.test(args[1].trim()) &&
      !(
        args.length >= 3 &&
        (typeof args[2] === "string"
          ? args[2].trim().startsWith("$")
          : Array.isArray(args[2]) &&
            args[2].length > 0 &&
            typeof args[2][0] === "string" &&
            args[2][0].trim().startsWith("$"))
      );
    const isMultiPositionalPaths =
      !isDottedMultiPositionalPaths &&
      typeof args[2] === "string" &&
      args[2].trim().startsWith("$") &&
      typeof args[3] === "string" &&
      args[3].trim().startsWith("$");
    const isPathsArray =
      !isDottedPathsArray &&
      !isDottedSinglePath &&
      (Array.isArray(args[2]) ||
        args[2] instanceof Set ||
        Object.prototype.toString.call(args[2]) === "[object Set]" ||
        isMultiPositionalPaths);
    const isTwoArgRemoveSchemaTableOpts =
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
      );
    const isTwoArgRemoveColumnOpts =
      args.length === 2 &&
      !isTwoArgRemoveSchemaTableOpts &&
      isRecord(args[1]) &&
      ("column" in args[1] ||
        "columnName" in args[1] ||
        "column_name" in args[1] ||
        "col" in args[1] ||
        "field" in args[1] ||
        "jsonColumn" in args[1] ||
        "json_column" in args[1] ||
        "dataColumn" in args[1] ||
        "data_column" in args[1]);
    const isThreeArgRemovePathOpts =
      args.length === 3 &&
      !isDottedPathsArray &&
      !isDottedSinglePath &&
      isRecord(args[2]) &&
      ("path" in args[2] ||
        "jsonPath" in args[2] ||
        "targetPath" in args[2] ||
        "objectPath" in args[2] ||
        "arrayPath" in args[2] ||
        "paths" in args[2] ||
        "jsonPaths" in args[2] ||
        "keys" in args[2]);
    const dynamicMapping: string[] = isTwoArgRemoveSchemaTableOpts
      ? ["schema"]
      : isTwoArgRemoveColumnOpts
        ? ["table", "conditions"]
        : isDottedPathsArray
          ? ["table", "paths"]
          : isDottedSinglePath
            ? ["table", "path"]
            : isThreeArgRemovePathOpts
              ? ["table", "column", "conditions"]
              : ["table", "column", isPathsArray ? "paths" : "path"];
    const restKeys = ["conditions", "expectedVersion"];
    let acceptingMorePaths =
      isMultiPositionalPaths || isDottedMultiPositionalPaths;
    const removeStartIdx =
      isTwoArgRemoveSchemaTableOpts ||
      isTwoArgRemoveColumnOpts ||
      isDottedPathsArray ||
      isDottedSinglePath
        ? 2
        : 3;
    for (let i = removeStartIdx; i < args.length; i++) {
      const arg = args[i];
      if (
        acceptingMorePaths &&
        typeof arg === "string" &&
        arg.trim().startsWith("$")
      ) {
        dynamicMapping.push("paths");
      } else {
        acceptingMorePaths = false;
        if (
          (typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" &&
              arg.trim() !== "" &&
              /^-?\d+$/.test(arg.trim()))) &&
          !dynamicMapping.includes("expectedVersion")
        ) {
          dynamicMapping.push("expectedVersion");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
