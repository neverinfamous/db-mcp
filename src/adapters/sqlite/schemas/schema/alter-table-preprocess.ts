import { isRecord } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  cleanSchemaStr,
  coerceBoolean,
  isMapLike,
  isNonPlainObject,
  isSetLike,
  mapToRecord,
  stripBlankTableAliases,
  stripNullFields,
} from "./tables-preprocess.js";
import { unwrapManageTableFields } from "./tables-manage-preprocess.js";

const VALID_ALTER_OPS = new Set([
  "add_column",
  "add",
  "add_col",
  "addcolumn",
  "rename_column",
  "rename_col",
  "renamecolumn",
  "drop_column",
  "drop",
  "drop_col",
  "dropcolumn",
  "rename_table",
  "rename",
  "rename_tbl",
  "renametable",
]);

const ALTER_TABLE_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  target: "table",
  op: "operation",
  action: "operation",
  columnName: "column",
  column_name: "column",
  col: "column",
  new_name: "newName",
  newColumn: "newName",
  new_column: "newName",
  newColumnName: "newName",
  new_column_name: "newName",
  newTable: "newName",
  new_table: "newName",
  newTableName: "newName",
  new_table_name: "newName",
  to: "newName",
  dataType: "type",
  data_type: "type",
  columnType: "type",
  column_type: "type",
  default: "defaultValue",
  default_value: "defaultValue",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const cleanOpStr = (val: unknown): string =>
  typeof val === "string"
    ? val
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_")
    : "";

export const normalizeOperation = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = cleanOpStr(val);
    if (lower === "add" || lower === "add_col" || lower === "addcolumn") {
      return "add_column";
    }
    if (lower === "rename_col" || lower === "renamecolumn") {
      return "rename_column";
    }
    if (lower === "drop" || lower === "drop_col" || lower === "dropcolumn") {
      return "drop_column";
    }
    if (
      lower === "rename" ||
      lower === "rename_tbl" ||
      lower === "renametable"
    ) {
      return "rename_table";
    }
    return lower;
  }
  return val;
};

export const normalizeNullAlterOperation = (val: unknown): unknown =>
  val === null ? undefined : normalizeOperation(val);

export const unwrapAlterTableParams = (val: unknown): unknown => {
  if (isMapLike(val)) {
    return mapToRecord(val);
  }
  let tupleArr: unknown[] | undefined;
  if (Array.isArray(val)) {
    tupleArr = val;
  } else if (isSetLike(val)) {
    tupleArr = Array.from(val);
  } else if (
    isRecord(val) &&
    !("operation" in val) &&
    !("op" in val) &&
    !("action" in val) &&
    "table" in val
  ) {
    const tVal = val["table"];
    if (isMapLike(tVal)) {
      return mapToRecord(tVal);
    }
    if (Array.isArray(tVal)) {
      tupleArr = tVal;
    } else if (isSetLike(tVal)) {
      tupleArr = Array.from(tVal);
    }
  }
  if (tupleArr !== undefined) {
    if (tupleArr.length === 0) return {};
    if (tupleArr.length === 1) {
      const single = tupleArr[0];
      if (isMapLike(single)) return mapToRecord(single);
      if (Array.isArray(single) || isSetLike(single)) {
        return unwrapAlterTableParams(single);
      }
      if (typeof single === "object" && single !== null) return single;
      return { table: single };
    }
    const last = tupleArr[tupleArr.length - 1];
    const trailingOpts = isMapLike(last)
      ? mapToRecord(last)
      : isRecord(last) && !isSetLike(last) && !isNonPlainObject(last)
        ? last
        : undefined;
    const pos =
      trailingOpts !== undefined ? tupleArr.slice(0, -1) : tupleArr;
    const out: Record<string, unknown> =
      trailingOpts !== undefined ? { ...trailingOpts } : {};
    const op0 = cleanOpStr(pos[0]);
    const op1 = cleanOpStr(pos[1]);
    const op2 = cleanOpStr(pos[2]);
    const isOpFirst =
      !VALID_ALTER_OPS.has(op1) &&
      !VALID_ALTER_OPS.has(op2) &&
      VALID_ALTER_OPS.has(op0);
    const isSchemaAndTable =
      !isOpFirst && !VALID_ALTER_OPS.has(op1) && VALID_ALTER_OPS.has(op2);
    const rawOp = isOpFirst ? op0 : isSchemaAndTable ? op2 : op1;
    const s0 = cleanSchemaStr(pos[0]);
    const s1 = cleanSchemaStr(pos[1]);
    const isSwapped =
      isSchemaAndTable &&
      (s1 === "main" || s1 === "temp") &&
      s0 !== "main" &&
      s0 !== "temp";
    if (isOpFirst) {
      out["operation"] = pos[0];
      if (pos[1] !== undefined) out["table"] = pos[1];
    } else if (isSchemaAndTable) {
      out[isSwapped ? "table" : "schema"] = pos[0];
      out[isSwapped ? "schema" : "table"] = pos[1];
      out["operation"] = pos[2];
    } else {
      if (pos[0] !== undefined) out["table"] = pos[0];
      if (pos[1] !== undefined) out["operation"] = pos[1];
    }
    const opStart = isSchemaAndTable ? 3 : 2;
    const normOp = normalizeOperation(rawOp);
    if (normOp === "add_column") {
      if (pos[opStart] !== undefined) out["column"] = pos[opStart];
      if (pos[opStart + 1] !== undefined) out["type"] = pos[opStart + 1];
      if (pos[opStart + 2] !== undefined) {
        const coerced4 = coerceBoolean(pos[opStart + 2]);
        if (typeof coerced4 === "boolean" && pos[opStart + 3] !== undefined) {
          out["nullable"] = coerced4;
          out["defaultValue"] = pos[opStart + 3];
        } else if (typeof pos[opStart + 2] === "boolean") {
          out["nullable"] = pos[opStart + 2];
        } else {
          out["defaultValue"] = pos[opStart + 2];
        }
      }
    } else if (normOp === "rename_column") {
      if (pos[opStart] !== undefined) out["column"] = pos[opStart];
      if (pos[opStart + 1] !== undefined) out["newName"] = pos[opStart + 1];
    } else if (normOp === "drop_column") {
      if (pos[opStart] !== undefined) out["column"] = pos[opStart];
    } else if (normOp === "rename_table") {
      if (pos[opStart] !== undefined) out["newName"] = pos[opStart];
    }
    return out;
  }
  return val;
};

export const preprocessAlterTableInput = (val: unknown): unknown => {
  if (isNonPlainObject(val)) {
    return Symbol.for("db-mcp.invalid-alter-table-input");
  }
  const unwrapped = unwrapAlterTableParams(val);
  if (isNonPlainObject(unwrapped)) {
    return Symbol.for("db-mcp.invalid-alter-table-input");
  }
  const resolved = resolveAliasesMoved(unwrapped, ALTER_TABLE_ALIAS_MAP);
  if (
    typeof resolved === "object" &&
    resolved !== null &&
    !Array.isArray(resolved)
  ) {
    const rec: Record<string, unknown> = { ...resolved };
    const hadExplicitNullDefault = rec["defaultValue"] === null;
    stripNullFields(rec, [
      "table",
      "operation",
      "column",
      "newName",
      "type",
      "nullable",
      "notNull",
      "not_null",
      "schema",
      ...Object.keys(ALTER_TABLE_ALIAS_MAP).filter(
        (k) => k !== "default" && k !== "default_value",
      ),
    ]);
    if (!hadExplicitNullDefault) {
      stripNullFields(rec, ["default", "default_value"]);
    } else {
      if (rec["default"] === null) Reflect.deleteProperty(rec, "default");
      if (rec["default_value"] === null) {
        Reflect.deleteProperty(rec, "default_value");
      }
    }
    unwrapManageTableFields(rec, [
      "table",
      "tableName",
      "name",
      "tbl",
      "target",
      "operation",
      "op",
      "action",
      "column",
      "columnName",
      "col",
      "newName",
      "newColumn",
      "newColumnName",
      "newTable",
      "newTableName",
      "to",
      "type",
      "dataType",
      "columnType",
      "nullable",
      "notNull",
      "schema",
      "database",
      "db",
      "alias",
    ]);
    stripBlankTableAliases(rec);
    if (
      typeof rec["table"] === "string" &&
      rec["table"].trim() !== "" &&
      typeof rec["target"] === "string" &&
      rec["target"].trim() === ""
    ) {
      Reflect.deleteProperty(rec, "target");
    }
    if (
      (rec["table"] === undefined ||
        (typeof rec["table"] === "string" && rec["table"].trim() === "")) &&
      typeof rec["column"] === "string"
    ) {
      const rawCol = rec["column"].trim();
      if (
        !rawCol.startsWith('"') &&
        !rawCol.startsWith("'") &&
        !rawCol.startsWith("`") &&
        !rawCol.startsWith("[") &&
        rawCol.includes(".")
      ) {
        const lastDot = rawCol.lastIndexOf(".");
        if (lastDot > 0 && lastDot < rawCol.length - 1) {
          rec["table"] = rawCol.slice(0, lastDot);
          rec["column"] = rawCol.slice(lastDot + 1);
        }
      }
    }
    if (rec["nullable"] === undefined) {
      const notNullVal = rec["notNull"] ?? rec["not_null"];
      const coerced = coerceBoolean(notNullVal);
      if (typeof coerced === "boolean") {
        rec["nullable"] = !coerced;
      } else if (notNullVal !== undefined && rec["notNull"] === undefined) {
        rec["notNull"] = notNullVal;
      }
    }
    for (const snakeAlias of [
      "table_name",
      "column_name",
      "new_name",
      "new_column",
      "new_column_name",
      "new_table",
      "new_table_name",
      "data_type",
      "column_type",
      "default_value",
      "not_null",
    ]) {
      if (snakeAlias in rec) {
        Reflect.deleteProperty(rec, snakeAlias);
      }
    }
    return rec;
  }
  return resolved;
};
