import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { normalizeCoreConditionalUpdate } from "./conditional-update.js";
import { isConditionString } from "./conditional-update-helpers.js";

const isSetCollection = (v: unknown): v is Iterable<unknown> =>
  v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";

const combineVersionSchemaTable = (schemaToken: string, rawTbl: string): string =>
  /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) || /^["'`[].*["'`\]]$/.test(rawTbl)
    ? `${schemaToken}.${rawTbl}`
    : `"${schemaToken}"."${rawTbl.replace(/"/g, '""')}"`;

const hasCheckVersionOptionKey = (r: Record<string, unknown>): boolean =>
  "rowId" in r ||
  "row_id" in r ||
  "idColumn" in r ||
  "id_column" in r ||
  "column" in r ||
  "columnName" in r ||
  "pk" in r ||
  "primaryKey" in r ||
  "conditions" in r ||
  "condition" in r ||
  "filter" in r ||
  "where" in r ||
  "whereClause" in r ||
  "where_clause" in r;

const combineCheckVersionPrefix = (
  args: unknown[],
): { args: unknown[]; combinedSchemaTable: boolean } => {
  if (
    args.length < 3 ||
    typeof args[0] !== "string" ||
    typeof args[1] !== "string"
  ) {
    return { args, combinedSchemaTable: false };
  }
  const cleanArg0 = args[0]
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim();
  const rawTbl = args[1].trim();
  const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
  const isThirdArgConditions =
    Array.isArray(args[2]) ||
    (isRecord(args[2]) &&
      !(
        "rowId" in args[2] ||
        "row_id" in args[2] ||
        "idColumn" in args[2] ||
        "id_column" in args[2] ||
        "column" in args[2] ||
        "columnName" in args[2] ||
        "pk" in args[2] ||
        "primaryKey" in args[2]
      ));
  if (
    (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
      args.length >= 4 ||
      (args.length === 3 && isThirdArgConditions)) &&
    cleanArg0 !== "" &&
    cleanArg1 !== "" &&
    !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
    !isConditionString(args[1]) &&
    isNaN(Number(args[1].trim()))
  ) {
    return {
      args: [combineVersionSchemaTable(cleanArg0, rawTbl), ...args.slice(2)],
      combinedSchemaTable: true,
    };
  }
  if (
    ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
    !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
    (args.length >= 4 || (args.length === 3 && isThirdArgConditions)) &&
    cleanArg0 !== "" &&
    !isConditionString(args[0]) &&
    isNaN(Number(args[0].trim()))
  ) {
    return {
      args: [
        combineVersionSchemaTable(cleanArg1, args[0].trim()),
        ...args.slice(2),
      ],
      combinedSchemaTable: true,
    };
  }
  return { args, combinedSchemaTable: false };
};

const resolveCheckVersionArgsAndMapping = (
  initialArgs: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  const { args, combinedSchemaTable } =
    combineCheckVersionPrefix(initialArgs);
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
      ("name" in args[1] &&
        (hasCheckVersionOptionKey(args[1]) ||
          ("id" in args[1] &&
            ["main", "temp"].includes(
              args[0]
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim()
                .toLowerCase(),
            )))))
  ) {
    return { args, effectiveParamMapping: ["schema"] };
  }
  if (
    args.length >= 2 &&
    (Array.isArray(args[1]) ||
      (typeof args[1] === "object" && args[1] !== null) ||
      (args.length === 2 && isConditionString(args[1])))
  ) {
    return { args, effectiveParamMapping: ["table", "conditions"] };
  }
  if (
    args.length >= 3 &&
    typeof args[1] === "string" &&
    args[1].trim() !== "" &&
    isNaN(Number(args[1].trim())) &&
    !isConditionString(args[1]) &&
    (typeof args[2] === "number" ||
      typeof args[2] === "bigint" ||
      (typeof args[2] === "string" && args[2].trim() !== "") ||
      (isRecord(args[2]) &&
        ("rowId" in args[2] || "row_id" in args[2] || "id" in args[2])))
  ) {
    return { args, effectiveParamMapping: ["table", "idColumn", "rowId"] };
  }
  return { args, effectiveParamMapping };
};

export function normalizeCoreVersioning(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (
    methodName === "enableVersioning" ||
    scopedKey === "core.enableVersioning" ||
    methodName === "disableVersioning" ||
    scopedKey === "core.disableVersioning" ||
    methodName === "checkVersion" ||
    scopedKey === "core.checkVersion" ||
    methodName === "conditionalUpdate" ||
    scopedKey === "core.conditionalUpdate"
  ) {
    const unpackedArg0 = isSetCollection(args[0])
      ? Array.from(args[0])
      : args[0];
    if (
      args.length >= 2 &&
      Array.isArray(unpackedArg0) &&
      (unpackedArg0.length === 1 || unpackedArg0.length === 2) &&
      unpackedArg0.every((el) => typeof el === "string")
    ) {
      args = [...unpackedArg0, ...args.slice(1)];
    }
  }
  if (
    (methodName === "disableVersioning" ||
      scopedKey === "core.disableVersioning") &&
    args.length >= 2 &&
    typeof args[0] === "boolean" &&
    typeof args[1] === "string"
  ) {
    effectiveParamMapping = ["ifExists", "table"];
  }

  if (methodName === "checkVersion" || scopedKey === "core.checkVersion") {
    const resolved = resolveCheckVersionArgsAndMapping(
      args,
      effectiveParamMapping,
    );
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;

  if (
    methodName === "conditionalUpdate" ||
    scopedKey === "core.conditionalUpdate"
  ) {
    normalizeCoreConditionalUpdate(state);
  }
  return undefined;
}
