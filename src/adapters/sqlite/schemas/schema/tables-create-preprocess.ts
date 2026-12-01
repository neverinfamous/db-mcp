import { resolveAliasesMoved } from "../../types.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  coerceBoolean,
  isMapLike,
  isNonPlainObject,
  isSetLike,
  mapToRecord,
  stripNullFields,
} from "./tables-preprocess.js";

export const INVALID_COLUMN_INPUT = Symbol.for(
  "db-mcp.invalid-column-input",
);
export const INVALID_FK_INPUT = Symbol.for("db-mcp.invalid-fk-input");

const COLUMN_ALIAS_MAP: Record<string, string> = {
  col: "name",
  column: "name",
  columnName: "name",
  column_name: "name",
  dataType: "type",
  columnType: "type",
  data_type: "type",
  column_type: "type",
  pk: "primaryKey",
  primary_key: "primaryKey",
  autoincrement: "autoIncrement",
  auto_increment: "autoIncrement",
  default: "defaultValue",
  default_value: "defaultValue",
  as: "generatedAs",
  generated_as: "generatedAs",
  expression: "generatedAs",
  generated_type: "generatedType",
};

const FK_ALIAS_MAP: Record<string, string> = {
  col: "column",
  sourceColumn: "column",
  source_column: "column",
  referencesTable: "targetTable",
  references_table: "targetTable",
  target_table: "targetTable",
  table: "targetTable",
  referencesColumn: "targetColumn",
  references_column: "targetColumn",
  target_column: "targetColumn",
  references: "targetColumn",
  on_delete: "onDelete",
  on_update: "onUpdate",
};

export const preprocessCreateColumn = (val: unknown): unknown => {
  if (
    isNonPlainObject(val) ||
    (!isMapLike(val) && (!isPlainZeroArgObject(val) || !isRecord(val)))
  ) {
    return INVALID_COLUMN_INPUT;
  }
  const normalizedVal = isMapLike(val) ? mapToRecord(val) : val;
  const resolved = resolveAliasesMoved(normalizedVal, COLUMN_ALIAS_MAP);
  if (
    typeof resolved === "object" &&
    resolved !== null &&
    !Array.isArray(resolved)
  ) {
    const rec: Record<string, unknown> = { ...resolved };
    stripNullFields(rec, [
      "nullable",
      "notNull",
      "not_null",
      "primaryKey",
      "autoIncrement",
      "unique",
      "check",
      "generatedAs",
      "generatedType",
      ...Object.keys(COLUMN_ALIAS_MAP),
    ]);
    for (const [alias, canonical] of Object.entries(COLUMN_ALIAS_MAP)) {
      if (alias in rec) {
        const aVal = rec[alias];
        if (aVal === undefined || aVal === null) {
          Reflect.deleteProperty(rec, alias);
        } else if (
          (canonical === "name" ||
            canonical === "type" ||
            canonical === "generatedAs") &&
          typeof aVal === "string" &&
          aVal.trim() !== ""
        ) {
          Reflect.deleteProperty(rec, alias);
        } else if (
          (canonical === "primaryKey" || canonical === "autoIncrement") &&
          typeof coerceBoolean(aVal) === "boolean"
        ) {
          Reflect.deleteProperty(rec, alias);
        } else if (canonical === "defaultValue") {
          Reflect.deleteProperty(rec, alias);
        } else if (
          canonical === "generatedType" &&
          typeof aVal === "string" &&
          /^(?:VIRTUAL|STORED)$/i.test(aVal.trim())
        ) {
          Reflect.deleteProperty(rec, alias);
        }
      }
    }
    const notNullVal = rec["notNull"] ?? rec["not_null"];
    if (notNullVal !== undefined) {
      const coerced = coerceBoolean(notNullVal);
      if (typeof coerced === "boolean") {
        if (rec["nullable"] === undefined) {
          rec["nullable"] = !coerced;
        }
        Reflect.deleteProperty(rec, "notNull");
        Reflect.deleteProperty(rec, "not_null");
      } else if (rec["nullable"] === undefined) {
        rec["nullable"] = notNullVal;
        Reflect.deleteProperty(rec, "notNull");
        Reflect.deleteProperty(rec, "not_null");
      }
    }
    if (typeof rec["generatedType"] === "string") {
      rec["generatedType"] = rec["generatedType"].trim().toUpperCase();
    }
    return rec;
  }
  return resolved;
};

export const normalizeFkAction = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    return val.trim().toUpperCase().replace(/[\s_-]+/g, " ");
  }
  return val;
};

function tryExpandFkReferencesShorthand(
  rawRec: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (
    rawRec["targetTable"] !== undefined ||
    rawRec["referencesTable"] !== undefined ||
    rawRec["references_table"] !== undefined ||
    rawRec["target_table"] !== undefined ||
    rawRec["table"] !== undefined ||
    typeof rawRec["references"] !== "string"
  ) {
    return undefined;
  }
  const rawRef = rawRec["references"].trim();
  const openIdx = rawRef.indexOf("(");
  if (openIdx <= 0 || !rawRef.endsWith(")")) return undefined;
  const beforeOpen = rawRef.slice(0, openIdx).trimEnd();
  const inside = rawRef.slice(openIdx + 1, -1);
  const trimmedInside = inside.trim();
  if (
    beforeOpen.length === 0 ||
    /\s/.test(beforeOpen) ||
    trimmedInside.length === 0 ||
    inside.includes(")")
  ) {
    return undefined;
  }
  const expanded: Record<string, unknown> = {
    ...rawRec,
    targetTable: beforeOpen,
    targetColumn: rawRec["targetColumn"] ?? trimmedInside,
  };
  Reflect.deleteProperty(expanded, "references");
  return expanded;
}

export const preprocessCreateForeignKey = (val: unknown): unknown => {
  if (
    isNonPlainObject(val) ||
    (!isMapLike(val) && (!isPlainZeroArgObject(val) || !isRecord(val)))
  ) {
    return INVALID_FK_INPUT;
  }
  const normalizedVal = isMapLike(val) ? mapToRecord(val) : val;
  if (
    typeof normalizedVal === "object" &&
    normalizedVal !== null &&
    !Array.isArray(normalizedVal)
  ) {
    const expanded = tryExpandFkReferencesShorthand(normalizedVal);
    if (expanded !== undefined) {
      return preprocessCreateForeignKey(expanded);
    }
  }
  const resolved = resolveAliasesMoved(normalizedVal, FK_ALIAS_MAP);
  if (
    typeof resolved === "object" &&
    resolved !== null &&
    !Array.isArray(resolved)
  ) {
    const rec: Record<string, unknown> = { ...resolved };
    stripNullFields(rec, [
      "targetColumn",
      "onDelete",
      "onUpdate",
      ...Object.keys(FK_ALIAS_MAP),
    ]);
    for (const [alias, canonical] of Object.entries(FK_ALIAS_MAP)) {
      if (alias in rec) {
        const aVal = rec[alias];
        if (aVal === undefined || aVal === null) {
          Reflect.deleteProperty(rec, alias);
        } else if (
          (canonical === "column" ||
            canonical === "targetTable" ||
            canonical === "targetColumn") &&
          typeof aVal === "string" &&
          aVal.trim() !== ""
        ) {
          Reflect.deleteProperty(rec, alias);
        } else if (
          (canonical === "onDelete" || canonical === "onUpdate") &&
          typeof normalizeFkAction(aVal) === "string"
        ) {
          Reflect.deleteProperty(rec, alias);
        }
      }
    }
    return rec;
  }
  return resolved;
};

export const coerceColumnsField = (val: unknown): unknown => {
  if (isSetLike(val)) return Array.from(val);
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        return coerceColumnsField(JSON.parse(trimmed));
      } catch {
        return val;
      }
    }
  }
  const mapped = isMapLike(val) ? mapToRecord(val) : val;
  if (isRecord(mapped) && !isNonPlainObject(mapped)) {
    const hasColName = [
      "name",
      "col",
      "column",
      "columnName",
      "column_name",
    ].some((k) => typeof mapped[k] === "string");
    const hasColType = [
      "type",
      "dataType",
      "columnType",
      "data_type",
      "column_type",
    ].some((k) => typeof mapped[k] === "string");
    if (hasColName && hasColType) {
      return [mapped];
    }
    if (Object.keys(mapped).length > 0) {
      return Object.entries(mapped).map(([cName, cSpec]) =>
        isRecord(cSpec)
          ? { name: cName, ...cSpec }
          : { name: cName, type: cSpec },
      );
    }
  }
  return val;
};

export const coerceForeignKeysField = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (isSetLike(val)) return Array.from(val);
  if (isMapLike(val)) return [mapToRecord(val)];
  if (
    typeof val === "object" &&
    val !== null &&
    !Array.isArray(val) &&
    !isNonPlainObject(val)
  ) {
    return [val];
  }
  return val;
};

export const coerceCheckConstraintsField = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (isSetLike(val)) return Array.from(val);
  if (typeof val === "string" && val.trim() !== "") {
    return [val];
  }
  return val;
};

export const coercePrimaryKeyField = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (isSetLike(val)) return Array.from(val);
  if (typeof val === "string" && val.trim() !== "") {
    return val
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "");
  }
  return val;
};
