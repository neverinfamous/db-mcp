/**
 * db-mcp - JSON arrayAppend Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeJsonArrayAppend(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "arrayAppend" ||
    scopedKey === "json.arrayAppend" ||
    methodName === "append" ||
    scopedKey === "json.append" ||
    methodName === "push" ||
    scopedKey === "json.push"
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
        const arg3Array =
          Array.isArray(args[3]) ||
          args[3] instanceof Set ||
          Object.prototype.toString.call(args[3]) === "[object Set]"
            ? Array.from(args[3] as Iterable<unknown>)
            : undefined;
        const hasPathFourthArg =
          (args.length >= 5 &&
            ((typeof args[3] === "string" && args[3].trim().startsWith("$")) ||
              (arg3Array?.length === 1 &&
                typeof arg3Array[0] === "string" &&
                arg3Array[0].trim().startsWith("$")))) ||
          (args.length === 4 &&
            isRecord(args[3]) &&
            ("value" in args[3] ||
              "newValue" in args[3] ||
              "new_value" in args[3] ||
              "data" in args[3] ||
              "item" in args[3] ||
              "element" in args[3]));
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
          !rawCol.startsWith("{");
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
    const arg2Array =
      Array.isArray(args[2]) ||
      args[2] instanceof Set ||
      Object.prototype.toString.call(args[2]) === "[object Set]"
        ? Array.from(args[2] as Iterable<unknown>)
        : undefined;
    const isStringOrSinglePathArray =
      typeof args[2] === "string" ||
      args[2] === undefined ||
      args[2] === null ||
      (arg2Array?.length === 1 &&
        typeof arg2Array[0] === "string" &&
        arg2Array[0].trim().startsWith("$"));
    const isStructuredConditionsArray =
      Array.isArray(args[3]) &&
      args[3].length > 0 &&
      args[3].every(
        (item) =>
          isRecord(item) &&
          (typeof item["column"] === "string" ||
            typeof item["col"] === "string" ||
            typeof item["field"] === "string") &&
          ("operator" in item ||
            "op" in item ||
            "value" in item ||
            "val" in item),
      );
    const isSqlOrJsonWhereString =
      typeof args[3] === "string" &&
      !args[3].trim().startsWith("$") &&
      (((args[3].trim().startsWith("{") && args[3].trim().endsWith("}")) ||
        (args[3].trim().startsWith("[") &&
          args[3].trim().endsWith("]") &&
          args[3].includes("{"))) ||
        /(?:[=<>!]|(?:\s+(?:IS|IN|LIKE|GLOB|BETWEEN|AND|OR)\s+))/i.test(
          args[3],
        ));
    const hasValidFifthArgForOmittedPath =
      args.length === 4 ||
      (args.length === 5 &&
        (typeof args[4] === "number" ||
          typeof args[4] === "bigint" ||
          (typeof args[4] === "string" &&
            args[4].trim() !== "" &&
            /^-?\d+$/.test(args[4].trim())) ||
          (isRecord(args[4]) &&
            ("expectedVersion" in args[4] ||
              "expected_version" in args[4] ||
              "version" in args[4] ||
              "schema" in args[4] ||
              "database" in args[4] ||
              "db" in args[4] ||
              "alias" in args[4] ||
              "path" in args[4] ||
              "jsonPath" in args[4] ||
              "arrayPath" in args[4] ||
              "targetPath" in args[4]))));
    const isInvalidPathLikeArg2 =
      typeof args[2] === "string" &&
      /invalid|bad|err|malformed/i.test(args[2]);
    const isOmittedPathWithConditionsOrOptions =
      hasValidFifthArgForOmittedPath &&
      ((typeof args[2] === "string" && !args[2].trim().startsWith("$")) ||
        args[2] === null) &&
      (isStructuredConditionsArray ||
        (!isInvalidPathLikeArg2 && isSqlOrJsonWhereString) ||
        (isRecord(args[3]) &&
          (("conditions" in args[3] ||
            "condition" in args[3] ||
            "filter" in args[3] ||
            "where" in args[3] ||
            "whereClause" in args[3] ||
            "where_clause" in args[3] ||
            "expectedVersion" in args[3] ||
            "expected_version" in args[3] ||
            "version" in args[3] ||
            "path" in args[3] ||
            "jsonPath" in args[3] ||
            "arrayPath" in args[3] ||
            "targetPath" in args[3] ||
            "schema" in args[3] ||
            "database" in args[3] ||
            "db" in args[3] ||
            ((typeof args[3]["column"] === "string" ||
              typeof args[3]["col"] === "string" ||
              typeof args[3]["field"] === "string") &&
              ("operator" in args[3] ||
                "op" in args[3] ||
                "value" in args[3] ||
                "val" in args[3])) ||
            (!isInvalidPathLikeArg2 &&
              Object.keys(args[3]).length > 0 &&
              Object.values(args[3]).every(
                (v) =>
                  typeof v === "string" ||
                  typeof v === "number" ||
                  typeof v === "boolean" ||
                  v === null,
              ))) &&
            !(
              "value" in args[3] ||
              "newValue" in args[3] ||
              "new_value" in args[3] ||
              "data" in args[3] ||
              "item" in args[3] ||
              "element" in args[3]
            ))));
    const omitsPath =
      args.length === 3 ||
      !isStringOrSinglePathArray ||
      isOmittedPathWithConditionsOrOptions ||
      (typeof args[0] === "string" &&
        args[0].includes(".") &&
        typeof args[1] === "string" &&
        args[1].trim().startsWith("$"));
    const dynamicMapping: string[] = omitsPath
      ? ["table", "column", "value"]
      : ["table", "column", "path", "value"];
    const startIdx = omitsPath ? 3 : 4;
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
      !(
        "table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1] ||
        "column" in args[1] ||
        "columnName" in args[1] ||
        "column_name" in args[1] ||
        "col" in args[1] ||
        "field" in args[1] ||
        "jsonColumn" in args[1] ||
        "json_column" in args[1] ||
        "dataColumn" in args[1] ||
        "data_column" in args[1] ||
        "value" in args[1] ||
        "newValue" in args[1] ||
        "new_value" in args[1] ||
        "data" in args[1] ||
        "item" in args[1] ||
        "element" in args[1]
      )
    ) {
      effectiveParamMapping = ["table", "value"];
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
