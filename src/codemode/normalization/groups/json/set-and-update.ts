/**
 * db-mcp - JSON Set and Update Positional Normalizers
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

export function normalizeJsonSetAndUpdate(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "set" ||
    methodName === "put" ||
    scopedKey === "json.set" ||
    scopedKey === "json.put" ||
    (groupName === "json" && methodName === "update") ||
    scopedKey === "json.update"
  ) {
    const isSetMethod =
      methodName === "set" ||
      methodName === "put" ||
      scopedKey === "json.set" ||
      scopedKey === "json.put";
    const allowedSingleSetKeys = new Set([
      "path",
      "jsonPath",
      "value",
      "newValue",
      "data",
    ]);
    const isSetsPayload = (rawCandidate: unknown): boolean => {
      if (!isSetMethod) return false;
      let candidate: unknown = rawCandidate;
      if (
        candidate instanceof Set ||
        Object.prototype.toString.call(candidate) === "[object Set]"
      ) {
        candidate = Array.from(candidate as Iterable<unknown>);
      } else if (
        candidate instanceof Map ||
        Object.prototype.toString.call(candidate) === "[object Map]"
      ) {
        candidate = Object.fromEntries(
          candidate as Iterable<[string, unknown]>,
        );
      } else if (typeof candidate === "string") {
        const trimmedCandidate = candidate.trim();
        if (
          (trimmedCandidate.startsWith("[") &&
            trimmedCandidate.endsWith("]")) ||
          (trimmedCandidate.startsWith("{") && trimmedCandidate.endsWith("}"))
        ) {
          try {
            candidate = JSON.parse(trimmedCandidate);
          } catch {
            // Leave as raw string
          }
        }
      }
      return (
        (Array.isArray(candidate) &&
          candidate.length > 0 &&
          candidate.every(
            (item) =>
              isRecord(item) &&
              (typeof item["path"] === "string" ||
                typeof item["jsonPath"] === "string"),
          )) ||
        (isRecord(candidate) &&
          (((typeof candidate["path"] === "string" ||
            typeof candidate["jsonPath"] === "string") &&
            ("value" in candidate ||
              "newValue" in candidate ||
              "data" in candidate) &&
            Object.keys(candidate).every((k) => allowedSingleSetKeys.has(k))) ||
            (Object.keys(candidate).length > 0 &&
              Object.keys(candidate).every((k) => k.trim().startsWith("$")))))
      );
    };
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
        const hasPathFourthArg =
          (args.length >= 5 &&
            ((typeof args[3] === "string" && args[3].trim().startsWith("$")) ||
              (Array.isArray(args[3]) &&
                args[3].length === 1 &&
                typeof args[3][0] === "string" &&
                args[3][0].trim().startsWith("$")))) ||
          (args.length === 4 &&
            isRecord(args[3]) &&
            ("path" in args[3] ||
              "jsonPath" in args[3] ||
              "targetPath" in args[3] ||
              "objectPath" in args[3] ||
              "arrayPath" in args[3] ||
              "paths" in args[3] ||
              "sets" in args[3] ||
              "set" in args[3] ||
              "updates" in args[3] ||
              "entries" in args[3])) ||
          isSetsPayload(args[3]);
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
          ("operator" in args[2] ||
            "op" in args[2] ||
            "value" in args[2] ||
            "val" in args[2]) &&
          !(
            "path" in args[2] ||
            "jsonPath" in args[2] ||
            "targetPath" in args[2] ||
            "objectPath" in args[2] ||
            "arrayPath" in args[2] ||
            "paths" in args[2] ||
            "sets" in args[2] ||
            "set" in args[2] ||
            "updates" in args[2] ||
            "entries" in args[2]
          ) &&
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
    const isSetsArg = isSetsPayload(args[2]);
    const isTwoArgSchemaTableOpts =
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
    const isTwoArgColumnOpts =
      args.length === 2 &&
      !isTwoArgSchemaTableOpts &&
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
    const isThreeArgPathOpts =
      args.length === 3 &&
      !isSetsArg &&
      isRecord(args[2]) &&
      ("path" in args[2] ||
        "jsonPath" in args[2] ||
        "targetPath" in args[2] ||
        "objectPath" in args[2] ||
        "arrayPath" in args[2] ||
        "paths" in args[2] ||
        "sets" in args[2] ||
        "set" in args[2] ||
        "updates" in args[2] ||
        "entries" in args[2]);
    const arg0UnquotedDots = splitArg0UnquotedDots(args[0]);
    const isDottedTableColSets =
      args.length >= 2 &&
      !isTwoArgSchemaTableOpts &&
      !isTwoArgColumnOpts &&
      !isThreeArgPathOpts &&
      !isSetsArg &&
      (arg0UnquotedDots.length >= 3 ||
        (arg0UnquotedDots.length === 2 &&
          !["main", "temp"].includes(
            (arg0UnquotedDots[0] ?? "").toLowerCase(),
          ))) &&
      isSetsPayload(args[1]);
    const isDottedTableColUpdate =
      args.length >= 3 &&
      !isSetsArg &&
      !isDottedTableColSets &&
      !isThreeArgPathOpts &&
      (arg0UnquotedDots.length >= 3 ||
        (arg0UnquotedDots.length === 2 &&
          !["main", "temp"].includes(
            (arg0UnquotedDots[0] ?? "").toLowerCase(),
          ))) &&
      typeof args[1] === "string" &&
      /^(\$|\$\.|\$\[)/.test(args[1].trim()) &&
      !(
        args.length >= 4 &&
        typeof args[2] === "string" &&
        /^(\$|\$\.|\$\[)/.test(args[2].trim())
      );
    const dynamicMapping: string[] = isTwoArgSchemaTableOpts
      ? ["schema"]
      : isTwoArgColumnOpts
        ? ["table", "conditions"]
        : isDottedTableColSets
          ? ["table", "sets"]
          : isThreeArgPathOpts
            ? ["table", "column", "conditions"]
            : isSetsArg
              ? ["table", "column", "sets"]
              : isDottedTableColUpdate
                ? ["table", "path", "value"]
                : ["table", "column", "path", "value"];
    const startIdx =
      isTwoArgSchemaTableOpts || isTwoArgColumnOpts || isDottedTableColSets
        ? 2
        : isThreeArgPathOpts || isSetsArg || isDottedTableColUpdate
          ? 3
          : 4;
    const restKeys = ["conditions", "expectedVersion"];
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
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
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
