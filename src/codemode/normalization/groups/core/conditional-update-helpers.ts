/**
 * db-mcp - Core Conditional Update Positional Normalization Helpers
 */

import { isRecord } from "../../../../utils/type-guards.js";

export const isNumericVersionArg = (v: unknown): boolean =>
  typeof v === "number" ||
  typeof v === "bigint" ||
  (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v)));

export const isMapArg = (v: unknown): boolean =>
  v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";

export const isJsonObjStr = (v: unknown): boolean =>
  typeof v === "string" &&
  v.trim().startsWith("{") &&
  v.trim().endsWith("}");

export const isConditionString = (v: unknown): boolean =>
  typeof v === "string" &&
  ((v.trim().startsWith("{") && v.trim().endsWith("}")) ||
    (v.trim().startsWith("[") && v.trim().endsWith("]")) ||
    /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v));

export const isRowIdScalarArg = (v: unknown): boolean =>
  typeof v === "number" ||
  typeof v === "bigint" ||
  (typeof v === "string" && v.trim() !== "" && !isConditionString(v));

export const isCondOptionRecord = (v: unknown): boolean => {
  if (!isRecord(v)) return false;
  const keys = Object.keys(v);
  const condOptKeys = new Set([
    "conditions",
    "condition",
    "filter",
    "where",
    "whereClause",
    "where_clause",
    "rowId",
    "row_id",
    "idColumn",
    "id_column",
    "pk",
    "primaryKey",
    "expectedVersion",
    "expected_version",
    "version",
  ]);
  return keys.length > 0 && keys.every((k) => condOptKeys.has(k));
};

export const hasExpectedVersionKey = (v: unknown): boolean =>
  isRecord(v) &&
  ("expectedVersion" in v || "expected_version" in v || "version" in v);

export const isDataAndVersionOptionsRecord = (v: unknown): boolean =>
  isRecord(v) &&
  ("data" in v || "values" in v || "set" in v || "updates" in v) &&
  hasExpectedVersionKey(v);

export const isIdLookupRecord = (v: unknown): boolean => {
  if (!isRecord(v) || isCondOptionRecord(v)) return false;
  const keys = Object.keys(v);
  return (
    keys.length > 0 &&
    keys.every((k) =>
      /^(?:id|rowid|_rowid_|oid|uuid|code|key|[a-z0-9_]+_id|[a-z0-9]+Id)$/i.test(
        k.replace(/^["'`[]|["'`\]]$/g, ""),
      ),
    )
  );
};

export const isExplicitCondArg = (v: unknown): boolean =>
  Array.isArray(v) ||
  isConditionString(v) ||
  isCondOptionRecord(v) ||
  (isRecord(v) &&
    ("column" in v || "field" in v || "col" in v) &&
    ("operator" in v || "op" in v));

export const isDataObjectArg = (v: unknown): boolean =>
  (isRecord(v) &&
    !isExplicitCondArg(v) &&
    !isDataAndVersionOptionsRecord(v)) ||
  isMapArg(v);

export const hasConditionalUpdateOptionKey = (
  r: Record<string, unknown>,
): boolean =>
  "data" in r ||
  "values" in r ||
  "set" in r ||
  "updates" in r ||
  "expectedVersion" in r ||
  "expected_version" in r ||
  "version" in r ||
  "rowId" in r ||
  "row_id" in r ||
  "conditions" in r ||
  "condition" in r ||
  "filter" in r ||
  "where" in r ||
  "whereClause" in r ||
  "where_clause" in r;

export function resolveSchemaTablePrefix(args: unknown[]): {
  args: unknown[];
  combinedSchemaTable: boolean;
} {
  if (
    args.length >= 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string"
  ) {
    const rawArg0 = args[0].trim();
    const cleanArg0 = rawArg0.replace(/^["'`[]|["'`\]]$/g, "").trim();
    const rawTbl = args[1].trim();
    const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
    const isFiveArgSchemaCall =
      args.length >= 6 ||
      (args.length >= 5 &&
        (typeof args[4] !== "string" || isNumericVersionArg(args[4])) &&
        (isRecord(args[2]) ||
          isMapArg(args[2]) ||
          Array.isArray(args[2]) ||
          (isConditionString(args[2]) &&
            !(
              (isRecord(args[3]) || isMapArg(args[3])) &&
              isNumericVersionArg(args[4]) &&
              typeof args[2] === "string" &&
              !args[2].trim().startsWith("{") &&
              !args[2].trim().startsWith("[")
            )) ||
          (isNumericVersionArg(args[2]) &&
            (isRecord(args[3]) ||
              isMapArg(args[3]) ||
              Array.isArray(args[3]) ||
              isConditionString(args[3])))));
    const isSwappedBuiltinSchema =
      ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
      cleanArg0 !== "" &&
      !isConditionString(args[0]) &&
      isNaN(Number(rawArg0)) &&
      (args.length >= 5 ||
        (args.length === 4 &&
          (Array.isArray(args[2]) ||
            isConditionString(args[2]) ||
            Array.isArray(args[3]) ||
            isConditionString(args[3]))));
    if (isSwappedBuiltinSchema) {
      const combinedTbl =
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
        /^["'`[].*["'`\]]$/.test(rawArg0)
          ? `${cleanArg1}.${rawArg0}`
          : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
      return {
        args: [combinedTbl, ...args.slice(2)],
        combinedSchemaTable: true,
      };
    } else if (
      (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
        isFiveArgSchemaCall) &&
      cleanArg0 !== "" &&
      cleanArg1 !== "" &&
      !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      !isConditionString(args[1]) &&
      isNaN(Number(args[1].trim()))
    ) {
      const combinedTbl =
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
        /^["'`[].*["'`\]]$/.test(rawTbl)
          ? `${cleanArg0}.${rawTbl}`
          : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
      return {
        args: [combinedTbl, ...args.slice(2)],
        combinedSchemaTable: true,
      };
    }
  }
  return { args, combinedSchemaTable: false };
}
