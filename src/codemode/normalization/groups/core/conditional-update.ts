/**
 * db-mcp - Core Conditional Update Positional Normalization
 */

import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isNumericVersionArg,
  isJsonObjStr,
  isConditionString,
  isRowIdScalarArg,
  hasExpectedVersionKey,
  isDataAndVersionOptionsRecord,
  isIdLookupRecord,
  isExplicitCondArg,
  isDataObjectArg,
  hasConditionalUpdateOptionKey,
  resolveSchemaTablePrefix,
} from "./conditional-update-helpers.js";

export function normalizeCoreConditionalUpdate(
  state: PositionalNormalizationState,
): void {
  const resolvedPrefix = resolveSchemaTablePrefix(state.args);
  let args = resolvedPrefix.args;
  const { combinedSchemaTable } = resolvedPrefix;
  let { effectiveParamMapping } = state;

  if (
    !combinedSchemaTable &&
    args.length === 2 &&
    typeof args[0] === "string" &&
    isRecord(args[1]) &&
    !Array.isArray(args[1]) &&
    ("table" in args[1] ||
      "tableName" in args[1] ||
      "table_name" in args[1] ||
      "tbl" in args[1] ||
      ("name" in args[1] && hasConditionalUpdateOptionKey(args[1])))
  ) {
    effectiveParamMapping = ["schema"];
  } else if (args.length >= 4) {
    const isAnyScalarIdArg = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" && v.trim() !== "");
    if (
      args.length >= 5 &&
      isDataObjectArg(args[1]) &&
      isAnyScalarIdArg(args[2]) &&
      isAnyScalarIdArg(args[3]) &&
      isNumericVersionArg(args[4])
    ) {
      effectiveParamMapping =
        typeof args[2] !== "string" && typeof args[3] === "string"
          ? ["table", "data", "rowId", "idColumn", "expectedVersion"]
          : ["table", "data", "idColumn", "rowId", "expectedVersion"];
    } else if (
      args.length >= 5 &&
      isAnyScalarIdArg(args[1]) &&
      isAnyScalarIdArg(args[2]) &&
      isDataObjectArg(args[3]) &&
      isNumericVersionArg(args[4])
    ) {
      effectiveParamMapping =
        typeof args[1] !== "string" && typeof args[2] === "string"
          ? ["table", "rowId", "idColumn", "data", "expectedVersion"]
          : ["table", "idColumn", "rowId", "data", "expectedVersion"];
    } else if (
      isRowIdScalarArg(args[1]) &&
      isNumericVersionArg(args[3]) &&
      (isDataObjectArg(args[2]) || isJsonObjStr(args[2]))
    ) {
      effectiveParamMapping = [
        "table",
        "rowId",
        "data",
        "expectedVersion",
        "idColumn",
      ];
    } else if (
      isRowIdScalarArg(args[1]) &&
      isNumericVersionArg(args[2]) &&
      (isDataObjectArg(args[3]) || isJsonObjStr(args[3]))
    ) {
      effectiveParamMapping = [
        "table",
        "rowId",
        "expectedVersion",
        "data",
        "idColumn",
      ];
    } else if (
      isRowIdScalarArg(args[2]) &&
      isNumericVersionArg(args[3]) &&
      (isDataObjectArg(args[1]) || isJsonObjStr(args[1]))
    ) {
      effectiveParamMapping = [
        "table",
        "data",
        "rowId",
        "expectedVersion",
        "idColumn",
      ];
    } else if (
      (isDataObjectArg(args[1]) || isJsonObjStr(args[1])) &&
      isNumericVersionArg(args[2]) &&
      isRowIdScalarArg(args[3])
    ) {
      effectiveParamMapping = [
        "table",
        "data",
        "expectedVersion",
        "rowId",
        "idColumn",
      ];
    } else if (
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isConditionString(args[1]) &&
      isNaN(Number(args[1].trim())) &&
      isRowIdScalarArg(args[2]) &&
      isDataAndVersionOptionsRecord(args[3])
    ) {
      effectiveParamMapping = ["table", "idColumn", "rowId", "data"];
    } else if (
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isConditionString(args[1]) &&
      isNaN(Number(args[1].trim())) &&
      isExplicitCondArg(args[2]) &&
      isDataAndVersionOptionsRecord(args[3])
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const combinedTbl =
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
        /^["'`[].*["'`\]]$/.test(rawTbl)
          ? `${cleanArg0}.${rawTbl}`
          : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
      args = [combinedTbl, ...args.slice(2)];
      effectiveParamMapping = ["table", "conditions", "data"];
    } else if (
      isRowIdScalarArg(args[1]) &&
      isDataObjectArg(args[2]) &&
      (!isNumericVersionArg(args[1]) || hasExpectedVersionKey(args[3]))
    ) {
      if (
        args.length === 4 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        isNaN(Number(args[1].trim())) &&
        isRecord(args[3])
      ) {
        if ("rowId" in args[3] || "row_id" in args[3] || "id" in args[3]) {
          effectiveParamMapping = ["table", "idColumn", "data", "conditions"];
        } else if (
          "conditions" in args[3] ||
          "condition" in args[3] ||
          "filter" in args[3] ||
          "where" in args[3] ||
          "whereClause" in args[3] ||
          "where_clause" in args[3]
        ) {
          const cleanArg0 = args[0]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          const rawTbl = args[1].trim();
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, ...args.slice(2)];
          effectiveParamMapping = ["table", "data", "conditions"];
        } else {
          effectiveParamMapping = ["table", "rowId", "data", "conditions"];
        }
      } else {
        effectiveParamMapping = ["table", "rowId", "data", "conditions"];
      }
    } else if (
      isDataObjectArg(args[1]) &&
      isRowIdScalarArg(args[2]) &&
      (!isNumericVersionArg(args[2]) || hasExpectedVersionKey(args[3]))
    ) {
      effectiveParamMapping = ["table", "data", "rowId", "conditions"];
    } else if (isNumericVersionArg(args[2])) {
      effectiveParamMapping =
        isExplicitCondArg(args[3]) ||
        (isIdLookupRecord(args[3]) && !isIdLookupRecord(args[1]))
          ? ["table", "data", "expectedVersion", "conditions"]
          : ["table", "conditions", "expectedVersion", "data"];
    } else if (isNumericVersionArg(args[1])) {
      effectiveParamMapping =
        (isExplicitCondArg(args[2]) &&
          !(isJsonObjStr(args[2]) && isExplicitCondArg(args[3]))) ||
        (isIdLookupRecord(args[2]) && !isIdLookupRecord(args[3]))
          ? ["table", "expectedVersion", "conditions", "data"]
          : ["table", "expectedVersion", "data", "conditions"];
    } else if (
      (isDataObjectArg(args[2]) || isJsonObjStr(args[2])) &&
      isNumericVersionArg(args[3]) &&
      typeof args[1] === "string" &&
      args[1].trim() !== "" &&
      !args[1].trim().startsWith("{") &&
      !args[1].trim().startsWith("[") &&
      args.length === 4
    ) {
      effectiveParamMapping = ["table", "rowId", "data", "expectedVersion"];
    } else if (
      (isDataObjectArg(args[1]) || isJsonObjStr(args[1])) &&
      isNumericVersionArg(args[3]) &&
      typeof args[2] === "string" &&
      args[2].trim() !== "" &&
      !args[2].trim().startsWith("{") &&
      !args[2].trim().startsWith("[") &&
      args.length === 4
    ) {
      effectiveParamMapping = ["table", "data", "rowId", "expectedVersion"];
    } else if (
      (isExplicitCondArg(args[1]) &&
        !(isJsonObjStr(args[1]) && isExplicitCondArg(args[2]))) ||
      (isIdLookupRecord(args[1]) &&
        !isIdLookupRecord(args[2]) &&
        isNumericVersionArg(args[3]))
    ) {
      effectiveParamMapping = [
        "table",
        "conditions",
        "data",
        "expectedVersion",
      ];
    }
  } else if (
    args.length === 3 &&
    ((isExplicitCondArg(args[1]) && !isJsonObjStr(args[1])) ||
      (isRecord(args[1]) &&
        isRecord(args[2]) &&
        ("data" in args[2] ||
          "values" in args[2] ||
          "set" in args[2] ||
          "updates" in args[2])))
  ) {
    effectiveParamMapping = ["table", "conditions", "data"];
  } else if (args.length === 3 && isRowIdScalarArg(args[1])) {
    if (
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isNaN(Number(args[1].trim())) &&
      isRecord(args[2]) &&
      ("rowId" in args[2] ||
        "row_id" in args[2] ||
        "id" in args[2] ||
        "conditions" in args[2] ||
        "condition" in args[2] ||
        "filter" in args[2] ||
        "where" in args[2] ||
        "whereClause" in args[2] ||
        "where_clause" in args[2])
    ) {
      if (
        ("rowId" in args[2] || "row_id" in args[2] || "id" in args[2]) &&
        !(
          "idColumn" in args[2] ||
          "id_column" in args[2] ||
          "pk" in args[2] ||
          "primaryKey" in args[2]
        )
      ) {
        effectiveParamMapping = ["table", "idColumn", "data"];
      } else {
        const cleanArg0 = args[0]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        const rawTbl = args[1].trim();
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, args[2]];
        effectiveParamMapping = ["table", "data"];
      }
    } else {
      effectiveParamMapping = ["table", "rowId", "data"];
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
}
