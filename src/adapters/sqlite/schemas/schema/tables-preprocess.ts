import { resolveAliasesMoved } from "../../types.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  normalizeFkAction,
  preprocessCreateColumn,
} from "./tables-create-preprocess.js";
import {
  INVALID_CREATE_TABLE_INPUT,
  hasDirtyCreateTableNode,
  stripBlankTableAliases,
  stripNullFields,
} from "./tables-direct-preprocess.js";
import {
  assignSafeProps,
  cleanSchemaStr,
  isMapLike,
  isSetLike,
  isUnknownArray,
  mapToRecord,
  unwrapListTablesParams,
} from "./tables-list-unwrap.js";

export {
  cleanSchemaStr,
  isMapLike,
  isSetLike,
  isUnknownArray,
  mapToRecord,
  normalizeFkAction,
  preprocessCreateColumn,
  stripBlankTableAliases,
  stripNullFields,
  unwrapListTablesParams,
};

/** Shield raw `Symbol` values on typed Zod slots so Zod never leaks `"received symbol"`. */
export const shieldSymbolInput = (val: unknown): unknown =>
  typeof val === "symbol" ? NaN : val;

export const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "symbol") {
    return NaN;
  }
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on")
      return true;
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    )
      return false;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  return val;
};

export const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : typeof val === "symbol" ? NaN : val;

export const coerceNullBoolean = (val: unknown): unknown =>
  val === null ? undefined : coerceBoolean(val);

export const isNonPlainObject = (val: unknown): boolean =>
  val instanceof Date ||
  Object.prototype.toString.call(val) === "[object Date]" ||
  val instanceof RegExp ||
  Object.prototype.toString.call(val) === "[object RegExp]" ||
  ArrayBuffer.isView(val) ||
  val instanceof ArrayBuffer ||
  Object.prototype.toString.call(val) === "[object ArrayBuffer]";

const extractCreateTableTuple = (val: unknown): unknown[] | undefined => {
  if (isUnknownArray(val)) {
    return val;
  }
  if (isSetLike(val)) {
    return Array.from(val);
  }
  if (isRecord(val) && val["columns"] === undefined && val["table"] !== undefined) {
    const tblVal = val["table"];
    if (isUnknownArray(tblVal)) {
      return tblVal;
    }
    if (isSetLike(tblVal)) {
      return Array.from(tblVal);
    }
  }
  return undefined;
};

const applyCreateTableTrailingArg = (
  out: Record<string, unknown>,
  a: unknown,
  isLast: boolean,
  boolIdxRef: { idx: number },
): void => {
  const boolKeys = ["ifNotExists", "strict", "withoutRowid", "temporary"];
  if (isLast && !Array.isArray(a) && !isSetLike(a)) {
    if (isMapLike(a)) {
      assignSafeProps(out, mapToRecord(a));
      return;
    }
    if (isRecord(a)) {
      assignSafeProps(out, a);
      return;
    }
  }
  if (
    typeof a === "string" &&
    !/^(?:true|false|1|0|yes|no|on|off)$/i.test(
      a.trim().replace(/^["'`]|["'`]$/g, "").trim(),
    ) &&
    out["schema"] === undefined
  ) {
    out["schema"] = a;
    return;
  }
  if (boolIdxRef.idx < boolKeys.length) {
    out[boolKeys[boolIdxRef.idx] ?? "ifNotExists"] = a;
    boolIdxRef.idx++;
  }
};

export const unwrapCreateTableParams = (val: unknown): unknown => {
  if (isMapLike(val)) {
    return mapToRecord(val);
  }
  if (
    isRecord(val) &&
    val["columns"] === undefined &&
    val["table"] !== undefined &&
    isMapLike(val["table"])
  ) {
    return mapToRecord(val["table"]);
  }
  const tupleArr = extractCreateTableTuple(val);
  if (tupleArr === undefined) {
    return val;
  }
  if (tupleArr.length === 0) return {};
  if (tupleArr.length === 1) {
    return unwrapCreateTableParams(tupleArr[0]);
  }
  const isTwoStringsBeforeCols =
    tupleArr.length >= 3 &&
    typeof tupleArr[0] === "string" &&
    typeof tupleArr[1] === "string";
  const s0 = cleanSchemaStr(tupleArr[0]);
  const s1 = cleanSchemaStr(tupleArr[1]);
  const isTableThenSchema =
    isTwoStringsBeforeCols &&
    (s1 === "main" || s1 === "temp") &&
    s0 !== "main" &&
    s0 !== "temp";
  const out: Record<string, unknown> = isTwoStringsBeforeCols
    ? isTableThenSchema
      ? { table: tupleArr[0], schema: tupleArr[1], columns: tupleArr[2] }
      : { schema: tupleArr[0], table: tupleArr[1], columns: tupleArr[2] }
    : { table: tupleArr[0], columns: tupleArr[1] };
  const startIdx = isTwoStringsBeforeCols ? 3 : 2;
  const boolIdxRef = { idx: 0 };
  for (let i = startIdx; i < tupleArr.length; i++) {
    applyCreateTableTrailingArg(
      out,
      tupleArr[i],
      i === tupleArr.length - 1,
      boolIdxRef,
    );
  }
  return out;
};

const stripCreateTableNullsAndSnakes = (rec: Record<string, unknown>): void => {
  stripNullFields(rec, [
    "table",
    "tableName",
    "table_name",
    "name",
    "tbl",
    "schema",
    "database",
    "db",
    "alias",
    "temporary",
    "temp",
    "foreignKeys",
    "foreign_keys",
    "checkConstraints",
    "check_constraints",
    "checks",
    "primaryKey",
    "primary_key",
    "ifNotExists",
    "if_not_exists",
    "strict",
    "withoutRowid",
    "without_rowid",
  ]);
  for (const snakeAlias of [
    "table_name",
    "if_not_exists",
    "without_rowid",
    "primary_key",
    "foreign_keys",
    "check_constraints",
    "checks",
  ]) {
    if (snakeAlias in rec) {
      Reflect.deleteProperty(rec, snakeAlias);
    }
  }
};

const unwrapCreateTableContainers = (rec: Record<string, unknown>): void => {
  const unpackedTbl = isSetLike(rec["table"])
    ? Array.from(rec["table"])
    : rec["table"];
  if (
    rec["schema"] === undefined &&
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    rec["schema"] = unpackedTbl[0];
    rec["table"] = unpackedTbl[1];
  }
  for (const k of ["schema", "table", "tableName"] as const) {
    const kVal = isSetLike(rec[k]) ? Array.from(rec[k]) : rec[k];
    if (Array.isArray(kVal) && kVal.length === 1 && typeof kVal[0] === "string") {
      rec[k] = kVal[0];
    }
  }
  for (const arrayKey of [
    "columns",
    "foreignKeys",
    "checkConstraints",
    "primaryKey",
  ]) {
    const fieldVal = rec[arrayKey];
    if (isSetLike(fieldVal)) {
      rec[arrayKey] = Array.from(fieldVal);
    }
  }
};

const tryParseCreateTableColumnsJson = (
  rec: Record<string, unknown>,
): boolean => {
  if (typeof rec["columns"] !== "string") {
    return true;
  }
  const trimmedCols = rec["columns"].trim();
  const looksJson =
    (trimmedCols.startsWith("[") && trimmedCols.endsWith("]")) ||
    (trimmedCols.startsWith("{") && trimmedCols.endsWith("}"));
  if (!looksJson) {
    return true;
  }
  try {
    const parsedCols: unknown = JSON.parse(trimmedCols);
    if (hasDirtyCreateTableNode(parsedCols, true, false)) {
      return false;
    }
    rec["columns"] = parsedCols;
  } catch {
    // Leave for Zod validation
  }
  return true;
};

const normalizeCreateTableColumnsRecord = (
  colObj: Record<string, unknown>,
): unknown => {
  const hasColName = [
    "name",
    "col",
    "column",
    "columnName",
    "column_name",
  ].some((k) => typeof colObj[k] === "string");
  const hasColType = [
    "type",
    "dataType",
    "columnType",
    "data_type",
    "column_type",
  ].some((k) => typeof colObj[k] === "string");
  if (hasColName && hasColType) {
    return [colObj];
  }
  if (Object.keys(colObj).length > 0) {
    return Object.entries(colObj).map(([cName, cSpec]) =>
      isRecord(cSpec) ? { name: cName, ...cSpec } : { name: cName, type: cSpec },
    );
  }
  return colObj;
};

const normalizeCreateTableConstraints = (
  rec: Record<string, unknown>,
): void => {
  if (
    typeof rec["primaryKey"] === "string" &&
    rec["primaryKey"].trim() !== ""
  ) {
    rec["primaryKey"] = rec["primaryKey"]
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "");
  }
  if (
    typeof rec["checkConstraints"] === "string" &&
    rec["checkConstraints"].trim() !== ""
  ) {
    rec["checkConstraints"] = [rec["checkConstraints"]];
  }
  if (isMapLike(rec["foreignKeys"])) {
    rec["foreignKeys"] = [mapToRecord(rec["foreignKeys"])];
  } else if (isRecord(rec["foreignKeys"])) {
    rec["foreignKeys"] = [rec["foreignKeys"]];
  }
};

export const preprocessCreateTableInput = (val: unknown): unknown => {
  if (isNonPlainObject(val) || hasDirtyCreateTableNode(val, true)) {
    return INVALID_CREATE_TABLE_INPUT;
  }
  const unwrapped = unwrapCreateTableParams(val);
  if (
    isNonPlainObject(unwrapped) ||
    !isPlainZeroArgObject(unwrapped) ||
    !isRecord(unwrapped)
  ) {
    return INVALID_CREATE_TABLE_INPUT;
  }
  const safeInput: Record<string, unknown> = {};
  assignSafeProps(safeInput, unwrapped);
  const resolved = resolveAliasesMoved(safeInput, {
    tableName: "table",
    table_name: "table",
    name: "table",
    tbl: "table",
    database: "schema",
    db: "schema",
    alias: "schema",
    temp: "temporary",
    if_not_exists: "ifNotExists",
    without_rowid: "withoutRowid",
    primary_key: "primaryKey",
    foreign_keys: "foreignKeys",
    check_constraints: "checkConstraints",
    checks: "checkConstraints",
  });
  if (!isRecord(resolved)) {
    return resolved;
  }
  const rec: Record<string, unknown> = { ...resolved };
  stripCreateTableNullsAndSnakes(rec);
  unwrapCreateTableContainers(rec);
  if (!tryParseCreateTableColumnsJson(rec)) {
    return INVALID_CREATE_TABLE_INPUT;
  }
  if (isMapLike(rec["columns"])) {
    rec["columns"] = mapToRecord(rec["columns"]);
  }
  if (isRecord(rec["columns"])) {
    rec["columns"] = normalizeCreateTableColumnsRecord(rec["columns"]);
  }
  normalizeCreateTableConstraints(rec);
  stripBlankTableAliases(rec);
  return rec;
};
