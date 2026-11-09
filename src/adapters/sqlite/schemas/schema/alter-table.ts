import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  cleanSchemaStr,
  coerceBoolean,
  isMapLike,
  isSetLike,
  mapToRecord,
  stripBlankTableAliases,
  stripNullFields,
} from "./tables-preprocess.js";
import { unwrapManageTableFields } from "./tables-manage-preprocess.js";

// ALTER TABLE Schema
// =============================================================================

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

const cleanOpStr = (val: unknown): string =>
  typeof val === "string"
    ? val
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_")
    : "";

const normalizeOperation = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = cleanOpStr(val);
    if (lower === "add" || lower === "add_col" || lower === "addcolumn")
      return "add_column";
    if (lower === "rename_col" || lower === "renamecolumn")
      return "rename_column";
    if (lower === "drop" || lower === "drop_col" || lower === "dropcolumn")
      return "drop_column";
    if (
      lower === "rename" ||
      lower === "rename_tbl" ||
      lower === "renametable"
    )
      return "rename_table";
    return lower;
  }
  return val;
};

const unwrapAlterTableParams = (val: unknown): unknown => {
  if (isMapLike(val)) {
    return mapToRecord(val);
  }
  let tupleArr: unknown[] | undefined;
  if (Array.isArray(val)) {
    tupleArr = val;
  } else if (isSetLike(val)) {
    tupleArr = Array.from(val);
  } else if (
    typeof val === "object" &&
    val !== null &&
    !("operation" in val) &&
    !("op" in val) &&
    !("action" in val) &&
    "table" in val
  ) {
    const tVal = (val as Record<string, unknown>)["table"];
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
      : typeof last === "object" &&
          last !== null &&
          !Array.isArray(last) &&
          !isSetLike(last) &&
          !ArrayBuffer.isView(last) &&
          !(last instanceof Date)
        ? (last as Record<string, unknown>)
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

export const AlterTableSchema = z.preprocess(
  (val) => {
    const unwrapped = unwrapAlterTableParams(val);
    const resolved = resolveAliasesMoved(unwrapped, {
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
    });
    if (
      typeof resolved === "object" &&
      resolved !== null &&
      !Array.isArray(resolved)
    ) {
      const rec: Record<string, unknown> = { ...resolved };
      stripNullFields(rec, [
        "column",
        "newName",
        "type",
        "nullable",
        "schema",
      ]);
      unwrapManageTableFields(rec, [
        "table",
        "operation",
        "column",
        "newName",
        "type",
        "nullable",
        "schema",
      ]);
      stripBlankTableAliases(rec);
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
        }
      }
      return rec;
    }
    return resolved;
  },
  z.object({
    table: z.string().describe("Table name to alter"),
    operation: z.preprocess(
      normalizeOperation,
      z
        .enum(["add_column", "rename_column", "drop_column", "rename_table"])
        .describe("ALTER TABLE operation to perform"),
    ),
    column: z
      .string()
      .optional()
      .describe(
        "Column name (required for add_column, rename_column, drop_column)",
      ),
    newName: z
      .string()
      .optional()
      .describe(
        "New name for the column (rename_column) or table (rename_table)",
      ),
    type: z
      .string()
      .optional()
      .describe("Column type (required for add_column, e.g. 'TEXT', 'INTEGER')"),
    nullable: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(true)
        .describe("Allow NULL values for the new column (add_column only)"),
    ),
    defaultValue: z
      .unknown()
      .optional()
      .describe(
        "Default value for the new column (add_column only). Required when nullable is false.",
      ),
    schema: z
      .string()
      .optional()
      .describe(
        "Database schema name (default: main, or temp/attached alias)",
      ),
  }),
);

export const AlterTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type AlterTableInput = z.infer<typeof AlterTableSchema>;

