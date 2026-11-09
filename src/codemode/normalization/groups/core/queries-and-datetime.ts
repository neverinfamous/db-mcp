import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isQualifiedDateColRef,
  hasCol1InObj,
  hasCol2InObj,
  resolveDateTimePositionalMapping,
} from "./datetime-positional.js";

export function normalizeCoreQueries(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (
    (methodName === "readQuery" ||
      scopedKey === "core.readQuery" ||
      scopedKey === "core.query" ||
      scopedKey === "core.select" ||
      methodName === "spatialiteQuery" ||
      scopedKey === "geo.spatialiteQuery" ||
      scopedKey === "geo.query") &&
    args.length >= 2
  ) {
    if (
      isRecord(args[0]) &&
      !Array.isArray(args[0]) &&
      typeof args[1] === "string" &&
      !(
        "query" in args[0] ||
        "sql" in args[0] ||
        "statement" in args[0] ||
        "q" in args[0] ||
        "sqlQuery" in args[0] ||
        "sql_query" in args[0]
      )
    ) {
      args = [...args.slice(1), args[0]];
    } else if (
      (args[0] === null ||
        args[0] === undefined ||
        (typeof args[0] === "string" && args[0].trim() === "")) &&
      typeof args[1] === "string" &&
      args[1].trim() !== ""
    ) {
      args = args.slice(1);
    }
    const isCollectionOrJsonParamsArg = (v: unknown): boolean =>
      Array.isArray(v) ||
      v instanceof Set ||
      v instanceof Map ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      Object.prototype.toString.call(v) === "[object Map]" ||
      (ArrayBuffer.isView(v) &&
        !(v instanceof DataView) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(v)) &&
        !(v instanceof Uint8Array)) ||
      (isRecord(v) && !Array.isArray(v)) ||
      (typeof v === "string" && /^(\[[\s\S]*\]|\{[\s\S]*\})$/.test(v.trim()));
    if (typeof args[0] === "string" && args.length >= 2) {
      const unquotedSql = args[0].replace(
        /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|\/\*[\s\S]*?\*\/|--[^\r\n]*/g,
        " ",
      );
      const qCount = (unquotedSql.match(/\?/g) ?? []).length;
      const restArgs = args.slice(1);
      if (
        qCount >= 2 &&
        restArgs.length >= qCount &&
        !restArgs.slice(0, qCount).some(isCollectionOrJsonParamsArg)
      ) {
        args = [
          args[0],
          restArgs.slice(0, qCount),
          ...restArgs.slice(qCount),
        ];
      } else if (
        qCount === 1 &&
        restArgs.length === 1 &&
        typeof restArgs[0] === "number" &&
        Number.isFinite(restArgs[0]) &&
        !Number.isInteger(restArgs[0])
      ) {
        args = [args[0], [restArgs[0]]];
      }
    }
    const isReadQueryTool =
      methodName === "readQuery" ||
      scopedKey === "core.readQuery" ||
      scopedKey === "core.query" ||
      scopedKey === "core.select";
    const isNumericLimitArg = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" &&
        /^\s*[-+]?\d+\s*$/.test(v.trim().replace(/^([`"'])(.*)\1$/, "$2")));
    const isJsonParamsStringArg = (v: unknown): boolean =>
      typeof v === "string" && /^(\[[\s\S]*\]|\{[\s\S]*\})$/.test(v.trim());
    const isCursorStringArg = (v: unknown): boolean =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !isNumericLimitArg(v) &&
      !isJsonParamsStringArg(v);

    if (args.length >= 2 && isNumericLimitArg(args[1])) {
      if (isReadQueryTool && args.length >= 3 && isCursorStringArg(args[2])) {
        effectiveParamMapping = ["query", "limit", "cursor", "params"];
      } else {
        effectiveParamMapping = ["query", "limit", "params", "cursor"];
      }
    } else if (isReadQueryTool && isCursorStringArg(args[1])) {
      if (args.length >= 3 && !isNumericLimitArg(args[2])) {
        effectiveParamMapping = ["query", "cursor", "params", "limit"];
      } else {
        effectiveParamMapping = ["query", "cursor", "limit", "params"];
      }
    } else if (
      isReadQueryTool &&
      args.length >= 3 &&
      isCursorStringArg(args[2])
    ) {
      effectiveParamMapping = ["query", "params", "cursor", "limit"];
    }
  }

  if (
    (methodName === "writeQuery" ||
      scopedKey === "core.writeQuery" ||
      methodName === "exec" ||
      scopedKey === "core.exec") &&
    args.length >= 2 &&
    (typeof args[1] === "number" ||
      typeof args[1] === "bigint" ||
      (typeof args[1] === "string" &&
        /^\s*[-+]?\d+\s*$/.test(
          args[1].trim().replace(/^([`"'])(.*)\1$/, "$2"),
        )))
  ) {
    effectiveParamMapping = ["query", "expectedVersion", "params"];
  }

  if (
    (methodName === "exists" || scopedKey === "core.exists") &&
    args.length >= 2 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string"
  ) {
    const cleanArg0 = args[0]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim();
    const cleanArg1 = args[1]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim();
    const isWhereOrJson = (s: string): boolean => {
      const trimmed = s.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          (trimmed.includes("{") || trimmed === "[]")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/^["'`[].*["'`\]]$/.test(trimmed) &&
        (/[;]|--|\/\*|(?:[=<>!]+|\b(?:is|not|in|like|glob|between|and|or|null)\b)/i.test(
          trimmed,
        ))
      );
    };
    const isWhereOrJson0 = isWhereOrJson(args[0]);
    const isWhereOrJson1 = isWhereOrJson(args[1]);
    const lastArg = args[args.length - 1];
    const hasExplicitSchemaOrTableInLastArg =
      args.length >= 3 &&
      isRecord(lastArg) &&
      ("schema" in lastArg ||
        "database" in lastArg ||
        "db" in lastArg ||
        "alias" in lastArg ||
        "table" in lastArg ||
        "tableName" in lastArg ||
        "table_name" in lastArg ||
        "tbl" in lastArg);
    if (
      (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
        (args.length >= 3 &&
          !hasExplicitSchemaOrTableInLastArg &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
          !isWhereOrJson0)) &&
      cleanArg1 !== "" &&
      !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      !isWhereOrJson1
    ) {
      effectiveParamMapping = ["schema", "table", "conditions"];
    } else if (
      ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      cleanArg0 !== "" &&
      !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
      !cleanArg0.includes(".")
    ) {
      effectiveParamMapping = ["table", "schema", "conditions"];
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function normalizeCoreExistsAndDateTime(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;
  if (
    methodName === "dateAdd" ||
    scopedKey === "core.dateAdd" ||
    methodName === "addDate" ||
    scopedKey === "core.addDate" ||
    methodName === "dateDiff" ||
    scopedKey === "core.dateDiff" ||
    methodName === "diffDate" ||
    scopedKey === "core.diffDate"
  ) {
    const isDateAdd =
      methodName === "dateAdd" ||
      scopedKey === "core.dateAdd" ||
      methodName === "addDate" ||
      scopedKey === "core.addDate";
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      !Array.isArray(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1])
    ) {
      effectiveParamMapping = ["schema"];
    } else if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isQualifiedDateColRef(args[0]) &&
      isRecord(args[1]) &&
      !Array.isArray(args[1]) &&
      !(
        "table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1] ||
        "columns" in args[1] ||
        (isDateAdd
          ? "column" in args[1] ||
            "col" in args[1] ||
            "columnName" in args[1] ||
            "column_name" in args[1] ||
            "field" in args[1]
          : hasCol1InObj(args[1]) && hasCol2InObj(args[1]))
      ) &&
      ("amount" in args[1] ||
        "unit" in args[1] ||
        (!isDateAdd && (hasCol1InObj(args[1]) || hasCol2InObj(args[1]))))
    ) {
      effectiveParamMapping = isDateAdd
        ? ["column"]
        : hasCol1InObj(args[1])
          ? ["column2"]
          : ["column1"];
    } else if (
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isRecord(args[2]) &&
      !Array.isArray(args[2]) &&
      (isDateAdd
        ? "column" in args[2] ||
          "col" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "field" in args[2] ||
          "columns" in args[2]
        : (hasCol1InObj(args[2]) && hasCol2InObj(args[2])) ||
          "columns" in args[2])
    ) {
      effectiveParamMapping = ["schema", "table"];
    } else if (
      !isDateAdd &&
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isRecord(args[2]) &&
      !Array.isArray(args[2]) &&
      !(
        "table" in args[2] ||
        "tableName" in args[2] ||
        "table_name" in args[2] ||
        "name" in args[2] ||
        "tbl" in args[2] ||
        "columns" in args[2]
      ) &&
      ((hasCol1InObj(args[2]) && !hasCol2InObj(args[2])) ||
        (hasCol2InObj(args[2]) && !hasCol1InObj(args[2])))
    ) {
      const missingColKey = hasCol1InObj(args[2]) ? "column2" : "column1";
      const isArg0SchemaWithQualCol1 =
        isQualifiedDateColRef(args[1]) && !isQualifiedDateColRef(args[0]);
      effectiveParamMapping = isArg0SchemaWithQualCol1
        ? ["schema", missingColKey]
        : ["table", missingColKey];
    } else if (
      !isDateAdd &&
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      isRecord(args[3]) &&
      !Array.isArray(args[3]) &&
      !(
        "table" in args[3] ||
        "tableName" in args[3] ||
        "table_name" in args[3] ||
        "name" in args[3] ||
        "tbl" in args[3] ||
        "columns" in args[3]
      ) &&
      ((hasCol1InObj(args[3]) && !hasCol2InObj(args[3])) ||
        (hasCol2InObj(args[3]) && !hasCol1InObj(args[3])))
    ) {
      const missingColKey = hasCol1InObj(args[3]) ? "column2" : "column1";
      effectiveParamMapping = ["schema", "table", missingColKey];
    } else {
      resolveDateTimePositionalMapping(state, isDateAdd);
      return undefined;
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
