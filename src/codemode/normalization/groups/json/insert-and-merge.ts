/**
 * db-mcp - JSON Insert and Merge Positional Normalizers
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

export function normalizeJsonInsertAndMerge(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    ((groupName === "json" || groupName === undefined) &&
      (methodName === "insert" || methodName === "add")) ||
    scopedKey === "json.insert" ||
    scopedKey === "json.add"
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
        const isValidColIdent =
          /^[a-zA-Z_][a-zA-Z0-9_.\- ]*$/.test(
            rawCol.replace(/^["'`[]|["'`\]]$/g, "").trim(),
          ) &&
          !/^(?:true|false|null|-?\d+(?:\.\d+)?)$/i.test(rawCol) &&
          !rawCol.startsWith("{") &&
          !rawCol.startsWith("[") &&
          !rawCol.startsWith('"');
        const isSchemaPrefix =
          ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            (args.length >= 5 || isValidColIdent));
        const isSwappedMainPrefix =
          (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
            (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
          !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          cleanArg0 !== "" &&
          !args[0].trim().startsWith("$") &&
          (args.length >= 5 || isValidColIdent);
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
          !rawTbl.startsWith("$")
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
        ("data" in args[2] ||
          "value" in args[2] ||
          "json" in args[2] ||
          "doc" in args[2] ||
          "document" in args[2]) &&
        !(
          "table" in args[2] ||
          "tableName" in args[2] ||
          "table_name" in args[2] ||
          "name" in args[2] ||
          "tbl" in args[2]
        ) &&
        Object.keys(args[2]).every((k) =>
          new Set([
            "column",
            "columnName",
            "column_name",
            "col",
            "field",
            "jsonColumn",
            "json_column",
            "dataColumn",
            "data_column",
            "data",
            "value",
            "json",
            "doc",
            "document",
            "otherColumns",
            "other_columns",
            "additionalColumns",
            "additional_columns",
            "extraColumns",
            "extra_columns",
            "schema",
            "database",
            "db",
            "alias",
          ]).has(k),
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
    const isArg0DottedTableCol =
      arg0UnquotedDots.length >= 3 ||
      (arg0UnquotedDots.length === 2 &&
        !["main", "temp"].includes((arg0UnquotedDots[0] ?? "").toLowerCase()));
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
      isArg0DottedTableCol &&
      !(
        isRecord(args[1]) &&
        ("column" in args[1] ||
          "columnName" in args[1] ||
          "column_name" in args[1] ||
          "col" in args[1] ||
          "field" in args[1] ||
          "jsonColumn" in args[1] ||
          "json_column" in args[1] ||
          "dataColumn" in args[1] ||
          "data_column" in args[1]) &&
        ("data" in args[1] ||
          "value" in args[1] ||
          "json" in args[1] ||
          "doc" in args[1] ||
          "document" in args[1])
      )
    ) {
      effectiveParamMapping = ["table", "data"];
    } else if (
      args.length === 3 &&
      isArg0DottedTableCol &&
      typeof args[1] !== "string" &&
      isRecord(args[2])
    ) {
      effectiveParamMapping = ["table", "data", "otherColumns"];
    }
  }

  if (
    methodName === "merge" ||
    methodName === "patch" ||
    scopedKey === "json.merge" ||
    scopedKey === "json.patch"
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
        const cleanCol = rawCol.replace(/^["'`[]|["'`\]]$/g, "").trim();
        const hasValidFourthMergeArg =
          isRecord(args[3]) ||
          args[3] instanceof Map ||
          Object.prototype.toString.call(args[3]) === "[object Map]" ||
          (typeof args[3] === "string" &&
            args[3].trim().startsWith("{") &&
            args[3].trim().endsWith("}"));
        const isSchemaPrefix =
          (["main", "temp"].includes(cleanArg0.toLowerCase()) &&
            !rawCol.startsWith("{") &&
            !rawCol.startsWith("[") &&
            !/invalid|bad|err|malformed|not[\s_-]?json/i.test(rawCol)) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            cleanCol !== "" &&
            !/^(?:true|false|null|-?\d+(?:\.\d+)?)$/i.test(rawCol) &&
            !rawCol.startsWith("{") &&
            !rawCol.startsWith("[") &&
            !rawCol.startsWith("$") &&
            !/invalid|bad|err|malformed|not[\s_-]?json/i.test(rawCol) &&
            hasValidFourthMergeArg);
        const isSwappedMainPrefix =
          (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
            (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
          !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          cleanArg0 !== "" &&
          !args[0].trim().startsWith("$") &&
          !rawCol.startsWith("{") &&
          !rawCol.startsWith("[") &&
          !/invalid|bad|err|malformed|not[\s_-]?json/i.test(rawCol) &&
          hasValidFourthMergeArg;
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
          !rawTbl.startsWith("$")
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
        ("mergeData" in args[2] ||
          "merge_data" in args[2] ||
          "data" in args[2] ||
          "patch" in args[2] ||
          "value" in args[2] ||
          "values" in args[2] ||
          "object" in args[2] ||
          "json" in args[2] ||
          "doc" in args[2] ||
          "document" in args[2]) &&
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
    const isArg0DottedTableCol =
      arg0UnquotedDots.length >= 3 ||
      (arg0UnquotedDots.length === 2 &&
        !["main", "temp"].includes((arg0UnquotedDots[0] ?? "").toLowerCase()));
    const isArg1MergeDataPayload =
      args.length >= 2 &&
      ((typeof args[1] === "string" &&
        args[1].trim().startsWith("{") &&
        args[1].trim().endsWith("}")) ||
        args[1] instanceof Map ||
        Object.prototype.toString.call(args[1]) === "[object Map]" ||
        (isRecord(args[1]) &&
          !(
            "column" in args[1] ||
            "columnName" in args[1] ||
            "column_name" in args[1] ||
            "col" in args[1] ||
            "field" in args[1] ||
            "jsonColumn" in args[1] ||
            "json_column" in args[1] ||
            "dataColumn" in args[1] ||
            "data_column" in args[1] ||
            "table" in args[1] ||
            "tableName" in args[1] ||
            "table_name" in args[1] ||
            "name" in args[1] ||
            "tbl" in args[1]
          )));
    const dynamicMapping: string[] =
      isArg0DottedTableCol && isArg1MergeDataPayload
        ? ["table", "mergeData"]
        : ["table", "column", "mergeData"];
    const restKeys = ["conditions", "deep", "expectedVersion"];
    const startIdx = isArg0DottedTableCol && isArg1MergeDataPayload ? 2 : 3;
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      const unquotedStrArg =
        typeof arg === "string"
          ? arg
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
          : "";
      if (
        (typeof arg === "boolean" ||
          (typeof arg === "string" &&
            ["true", "false"].includes(unquotedStrArg.toLowerCase()))) &&
        !dynamicMapping.includes("deep")
      ) {
        dynamicMapping.push("deep");
      } else if (
        (typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" &&
            unquotedStrArg !== "" &&
            !isNaN(Number(unquotedStrArg)))) &&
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
