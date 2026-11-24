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

const isAnyScalarIdArg = (v: unknown): boolean =>
  typeof v === "number" ||
  typeof v === "bigint" ||
  (typeof v === "string" && v.trim() !== "");

const combineSchemaAndTable = (schemaArg: string, rawTableArg: string): string => {
  const cleanArg0 = schemaArg
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim();
  const rawTbl = rawTableArg.trim();
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
    /^["'`[].*["'`\]]$/.test(rawTbl)
    ? `${cleanArg0}.${rawTbl}`
    : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
};

const resolveFiveArgVersionMapping = (
  args: readonly unknown[],
): string[] | undefined => {
  if (
    args.length >= 5 &&
    isDataObjectArg(args[1]) &&
    isAnyScalarIdArg(args[2]) &&
    isAnyScalarIdArg(args[3]) &&
    isNumericVersionArg(args[4])
  ) {
    return typeof args[2] !== "string" && typeof args[3] === "string"
      ? ["table", "data", "rowId", "idColumn", "expectedVersion"]
      : ["table", "data", "idColumn", "rowId", "expectedVersion"];
  }
  if (
    args.length >= 5 &&
    isAnyScalarIdArg(args[1]) &&
    isAnyScalarIdArg(args[2]) &&
    isDataObjectArg(args[3]) &&
    isNumericVersionArg(args[4])
  ) {
    return typeof args[1] !== "string" && typeof args[2] === "string"
      ? ["table", "rowId", "idColumn", "data", "expectedVersion"]
      : ["table", "idColumn", "rowId", "data", "expectedVersion"];
  }
  if (
    isRowIdScalarArg(args[1]) &&
    isNumericVersionArg(args[3]) &&
    (isDataObjectArg(args[2]) || isJsonObjStr(args[2]))
  ) {
    return ["table", "rowId", "data", "expectedVersion", "idColumn"];
  }
  if (
    isRowIdScalarArg(args[1]) &&
    isNumericVersionArg(args[2]) &&
    (isDataObjectArg(args[3]) || isJsonObjStr(args[3]))
  ) {
    return ["table", "rowId", "expectedVersion", "data", "idColumn"];
  }
  if (
    isRowIdScalarArg(args[2]) &&
    isNumericVersionArg(args[3]) &&
    (isDataObjectArg(args[1]) || isJsonObjStr(args[1]))
  ) {
    return ["table", "data", "rowId", "expectedVersion", "idColumn"];
  }
  if (
    (isDataObjectArg(args[1]) || isJsonObjStr(args[1])) &&
    isNumericVersionArg(args[2]) &&
    isRowIdScalarArg(args[3])
  ) {
    return ["table", "data", "expectedVersion", "rowId", "idColumn"];
  }
  return undefined;
};

const resolveFourArgRowOrVersionMapping = (
  args: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  if (
    isDataObjectArg(args[1]) &&
    isRowIdScalarArg(args[2]) &&
    (!isNumericVersionArg(args[2]) || hasExpectedVersionKey(args[3]))
  ) {
    return {
      args,
      effectiveParamMapping: ["table", "data", "rowId", "conditions"],
    };
  }
  if (isNumericVersionArg(args[2])) {
    return {
      args,
      effectiveParamMapping:
        isExplicitCondArg(args[3]) ||
        (isIdLookupRecord(args[3]) && !isIdLookupRecord(args[1]))
          ? ["table", "data", "expectedVersion", "conditions"]
          : ["table", "conditions", "expectedVersion", "data"],
    };
  }
  if (isNumericVersionArg(args[1])) {
    return {
      args,
      effectiveParamMapping:
        (isExplicitCondArg(args[2]) &&
          !(isJsonObjStr(args[2]) && isExplicitCondArg(args[3]))) ||
        (isIdLookupRecord(args[2]) && !isIdLookupRecord(args[3]))
          ? ["table", "expectedVersion", "conditions", "data"]
          : ["table", "expectedVersion", "data", "conditions"],
    };
  }
  if (
    (isExplicitCondArg(args[1]) &&
      !(isJsonObjStr(args[1]) && isExplicitCondArg(args[2]))) ||
    (isIdLookupRecord(args[1]) &&
      !isIdLookupRecord(args[2]) &&
      isNumericVersionArg(args[3]))
  ) {
    return {
      args,
      effectiveParamMapping: [
        "table",
        "conditions",
        "data",
        "expectedVersion",
      ],
    };
  }
  return { args, effectiveParamMapping };
};

const resolveFourPlusArgConditional = (
  args: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  const ordered = resolveFiveArgVersionMapping(args);
  if (ordered !== undefined) {
    return { args, effectiveParamMapping: ordered };
  }
  if (
    args.length === 4 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    !isConditionString(args[1]) &&
    isNaN(Number(args[1].trim())) &&
    isRowIdScalarArg(args[2]) &&
    isDataAndVersionOptionsRecord(args[3])
  ) {
    return {
      args,
      effectiveParamMapping: ["table", "idColumn", "rowId", "data"],
    };
  }
  if (
    args.length === 4 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    !isConditionString(args[1]) &&
    isNaN(Number(args[1].trim())) &&
    isExplicitCondArg(args[2]) &&
    isDataAndVersionOptionsRecord(args[3])
  ) {
    return {
      args: [combineSchemaAndTable(args[0], args[1]), ...args.slice(2)],
      effectiveParamMapping: ["table", "conditions", "data"],
    };
  }
  if (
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
        return {
          args,
          effectiveParamMapping: ["table", "idColumn", "data", "conditions"],
        };
      }
      if (
        "conditions" in args[3] ||
        "condition" in args[3] ||
        "filter" in args[3] ||
        "where" in args[3] ||
        "whereClause" in args[3] ||
        "where_clause" in args[3]
      ) {
        return {
          args: [combineSchemaAndTable(args[0], args[1]), ...args.slice(2)],
          effectiveParamMapping: ["table", "data", "conditions"],
        };
      }
    }
    return {
      args,
      effectiveParamMapping: ["table", "rowId", "data", "conditions"],
    };
  }
  return resolveFourArgRowOrVersionMapping(args, effectiveParamMapping);
};

const resolveThreeArgConditional = (
  args: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  if (
    (isExplicitCondArg(args[1]) && !isJsonObjStr(args[1])) ||
    (isRecord(args[1]) &&
      isRecord(args[2]) &&
      ("data" in args[2] ||
        "values" in args[2] ||
        "set" in args[2] ||
        "updates" in args[2]))
  ) {
    return { args, effectiveParamMapping: ["table", "conditions", "data"] };
  }
  if (!isRowIdScalarArg(args[1])) {
    return { args, effectiveParamMapping };
  }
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
      return { args, effectiveParamMapping: ["table", "idColumn", "data"] };
    }
    return {
      args: [combineSchemaAndTable(args[0], args[1]), args[2]],
      effectiveParamMapping: ["table", "data"],
    };
  }
  return { args, effectiveParamMapping: ["table", "rowId", "data"] };
};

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
    const resolved = resolveFourPlusArgConditional(args, effectiveParamMapping);
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  } else if (args.length === 3) {
    const resolved = resolveThreeArgConditional(args, effectiveParamMapping);
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
}
