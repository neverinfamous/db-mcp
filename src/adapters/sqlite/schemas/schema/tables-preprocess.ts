import { resolveAliasesMoved } from "../../types.js";

export const coerceBoolean = (val: unknown): unknown => {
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

export const stripNullFields = (
  rec: Record<string, unknown>,
  keys: readonly string[],
): void => {
  for (const k of keys) {
    if (rec[k] === null) {
      rec[k] = undefined;
    }
  }
};

export const stripBlankTableAliases = (rec: Record<string, unknown>): void => {
  if (typeof rec["table"] === "string" && rec["table"].trim() !== "") {
    for (const k of ["tableName", "name", "tbl"]) {
      if (typeof rec[k] === "string" && rec[k].trim() === "") {
        rec[k] = undefined;
      }
    }
  }
};

export const preprocessCreateColumn = (val: unknown): unknown => {
  const resolved = resolveAliasesMoved(val, {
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
  });
  if (
    typeof resolved === "object" &&
    resolved !== null &&
    !Array.isArray(resolved)
  ) {
    const rec: Record<string, unknown> = { ...resolved };
    stripNullFields(rec, [
      "nullable",
      "primaryKey",
      "autoIncrement",
      "unique",
      "check",
      "generatedAs",
      "generatedType",
    ]);
    if (rec["nullable"] === undefined) {
      const notNullVal = rec["notNull"] ?? rec["not_null"];
      const coerced = coerceBoolean(notNullVal);
      if (typeof coerced === "boolean") {
        rec["nullable"] = !coerced;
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
  if (typeof val === "string") {
    return val.trim().toUpperCase().replace(/[\s_-]+/g, " ");
  }
  return val;
};

export const isSetLike = (v: unknown): v is Iterable<unknown> =>
  v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";

export const isMapLike = (v: unknown): v is Map<unknown, unknown> =>
  v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";

export const mapToRecord = (
  m: Map<unknown, unknown>,
): Record<string, unknown> => {
  const rec: Record<string, unknown> = {};
  for (const [k, v] of m.entries()) {
    rec[String(k)] = v;
  }
  return rec;
};

export const cleanSchemaStr = (v: unknown): string =>
  typeof v === "string"
    ? v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase()
    : "";

export const unwrapCreateTableParams = (val: unknown): unknown => {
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
    !("columns" in val) &&
    "table" in val
  ) {
    const tblVal = (val as Record<string, unknown>)["table"];
    if (isMapLike(tblVal)) {
      return mapToRecord(tblVal);
    }
    if (Array.isArray(tblVal)) {
      tupleArr = tblVal;
    } else if (isSetLike(tblVal)) {
      tupleArr = Array.from(tblVal);
    }
  }
  if (tupleArr !== undefined) {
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
    const boolKeys = ["ifNotExists", "strict", "withoutRowid", "temporary"];
    let boolIdx = 0;
    for (let i = startIdx; i < tupleArr.length; i++) {
      const a = tupleArr[i];
      if (
        i === tupleArr.length - 1 &&
        typeof a === "object" &&
        a !== null &&
        !Array.isArray(a) &&
        !isSetLike(a)
      ) {
        Object.assign(
          out,
          isMapLike(a) ? mapToRecord(a) : (a as Record<string, unknown>),
        );
      } else if (
        typeof a === "string" &&
        !/^(?:true|false|1|0|yes|no|on|off)$/i.test(
          a.trim().replace(/^["'`]|["'`]$/g, "").trim(),
        ) &&
        out["schema"] === undefined
      ) {
        out["schema"] = a;
      } else if (boolIdx < boolKeys.length) {
        out[boolKeys[boolIdx] ?? "ifNotExists"] = a;
        boolIdx++;
      }
    }
    return out;
  }
  return val;
};

export const preprocessCreateTableInput = (val: unknown): unknown => {
  const unwrapped = unwrapCreateTableParams(val);
  const resolved = resolveAliasesMoved(unwrapped, {
    tableName: "table",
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
  if (
    typeof resolved === "object" &&
    resolved !== null &&
    !Array.isArray(resolved)
  ) {
    const rec: Record<string, unknown> = { ...resolved };
    stripNullFields(rec, [
      "tableName",
      "schema",
      "temporary",
      "foreignKeys",
      "checkConstraints",
      "primaryKey",
      "ifNotExists",
      "strict",
      "withoutRowid",
    ]);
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
      if (
        Array.isArray(kVal) &&
        kVal.length === 1 &&
        typeof kVal[0] === "string"
      ) {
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
    if (typeof rec["columns"] === "string") {
      const trimmedCols = rec["columns"].trim();
      if (
        (trimmedCols.startsWith("[") && trimmedCols.endsWith("]")) ||
        (trimmedCols.startsWith("{") && trimmedCols.endsWith("}"))
      ) {
        try {
          rec["columns"] = JSON.parse(trimmedCols) as unknown;
        } catch {
          // Leave for Zod validation
        }
      }
    }
    if (isMapLike(rec["columns"])) {
      rec["columns"] = mapToRecord(rec["columns"]);
    }
    if (
      typeof rec["columns"] === "object" &&
      rec["columns"] !== null &&
      !Array.isArray(rec["columns"])
    ) {
      const colObj = rec["columns"] as Record<string, unknown>;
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
        rec["columns"] = [colObj];
      } else if (Object.keys(colObj).length > 0) {
        rec["columns"] = Object.entries(colObj).map(([cName, cSpec]) =>
          typeof cSpec === "object" && cSpec !== null && !Array.isArray(cSpec)
            ? { name: cName, ...(cSpec as Record<string, unknown>) }
            : { name: cName, type: cSpec },
        );
      }
    }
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
    } else if (
      typeof rec["foreignKeys"] === "object" &&
      rec["foreignKeys"] !== null &&
      !Array.isArray(rec["foreignKeys"])
    ) {
      rec["foreignKeys"] = [rec["foreignKeys"]];
    }
    stripBlankTableAliases(rec);
    return rec;
  }
  return resolved;
};

export const unwrapListTablesParams = (val: unknown): unknown => {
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
    Object.keys(val).length === 1 &&
    "search" in val
  ) {
    const sVal = (val as Record<string, unknown>)["search"];
    if (isMapLike(sVal)) {
      return mapToRecord(sVal);
    }
    if (Array.isArray(sVal)) {
      tupleArr = sVal;
    } else if (isSetLike(sVal)) {
      tupleArr = Array.from(sVal);
    }
  }
  if (tupleArr !== undefined) {
    if (tupleArr.length === 0) return {};
    if (tupleArr.length === 1) {
      const single = tupleArr[0];
      if (isMapLike(single)) return mapToRecord(single);
      if (Array.isArray(single) || isSetLike(single)) {
        return unwrapListTablesParams(single);
      }
      if (typeof single === "object" && single !== null) return single;
      if (typeof single === "boolean") return { excludeSystemTables: single };
      if (typeof single === "number" || typeof single === "bigint") {
        return { limit: single };
      }
      if (typeof single === "string") {
        const clean = cleanSchemaStr(single);
        if (clean === "true" || clean === "false") {
          return { excludeSystemTables: single };
        }
        if (/^-?\d+$/.test(clean)) return { limit: single };
        if (clean === "main" || clean === "temp") return { schema: single };
      }
      return { search: single };
    }
    const out: Record<string, unknown> = {};
    for (let i = 0; i < tupleArr.length; i++) {
      const a = tupleArr[i];
      if (
        i === tupleArr.length - 1 &&
        typeof a === "object" &&
        a !== null &&
        !Array.isArray(a) &&
        !isSetLike(a)
      ) {
        Object.assign(
          out,
          isMapLike(a) ? mapToRecord(a) : (a as Record<string, unknown>),
        );
      } else if (
        typeof a === "boolean" &&
        out["excludeSystemTables"] === undefined
      ) {
        out["excludeSystemTables"] = a;
      } else if (
        (typeof a === "number" || typeof a === "bigint") &&
        out["limit"] === undefined
      ) {
        out["limit"] = a;
      } else if (
        (typeof a === "number" || typeof a === "bigint") &&
        out["offset"] === undefined
      ) {
        out["offset"] = a;
      } else if (typeof a === "string") {
        const clean = cleanSchemaStr(a);
        if (
          (clean === "true" || clean === "false") &&
          out["excludeSystemTables"] === undefined
        ) {
          out["excludeSystemTables"] = a;
        } else if (
          (clean === "main" || clean === "temp") &&
          out["schema"] === undefined
        ) {
          out["schema"] = a;
        } else if (out["search"] === undefined) {
          out["search"] = a;
        } else if (out["schema"] === undefined) {
          out["schema"] = a;
        }
      }
    }
    return out;
  }
  return val;
};
