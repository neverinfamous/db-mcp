/**
 * Virtual Table & DBStat Output Schemas and Coercion Helpers
 */

import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { isRecord } from "../../../../utils/type-guards.js";

export const unwrapSingleCollectionItem = (val: unknown): unknown => {
  if (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") {
    const arr = Array.from(val as Iterable<unknown>);
    return arr.length === 1 ? arr[0] : val;
  }
  return Array.isArray(val) && val.length === 1 ? (val as unknown[])[0] : val;
};

export const coerceNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleCollectionItem(rawVal);
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim();
    if (trimmed === "" || /^0[xXbBoO]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    if (isNaN(num)) return val;
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

export const coerceBoolean = (rawVal: unknown): unknown => {
  const val = unwrapSingleCollectionItem(rawVal);
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") return true;
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off") return false;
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

export const stripNullOptionalFields = (
  val: unknown,
  keys: readonly string[],
): unknown => {
  if (!isRecord(val)) return val;
  const copy: Record<string, unknown> = { ...val };
  for (const k of keys) {
    if (copy[k] === null) {
      copy[k] = undefined;
    }
  }
  return copy;
};

export const vtableTableAliasKeys = [
  "table_name", "table", "tbl", "name",
  "vtable", "virtualTable", "virtual_table", "target",
] as const;

export const stripBlankVtableOptionalAliases = (
  val: unknown,
  tableAliasKeys: readonly string[] = vtableTableAliasKeys,
  primaryTableKey = "tableName",
): unknown => {
  if (!isRecord(val)) return val;
  const copy: Record<string, unknown> = { ...val };
  const allTableKeys = [primaryTableKey, ...tableAliasKeys];
  const hasValidTable = allTableKeys.some(
    (k) => typeof copy[k] === "string" && copy[k].trim() !== "",
  );
  if (hasValidTable) {
    for (const k of tableAliasKeys) {
      if (typeof copy[k] === "string" && copy[k].trim() === "") {
        Reflect.deleteProperty(copy, k);
      }
    }
  }
  const hasValidSchema = ["schema", "database", "db", "alias"].some(
    (k) => typeof copy[k] === "string" && copy[k].trim() !== "",
  );
  if (hasValidSchema || (hasValidTable && copy["schema"] === undefined)) {
    for (const k of ["database", "db", "alias"]) {
      if (typeof copy[k] === "string" && copy[k].trim() === "") {
        Reflect.deleteProperty(copy, k);
      }
    }
  }
  return copy;
};

const isVtableSchemaFirstPair = (s0: string, s1: string): boolean =>
  ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
  (!s0.includes(".") && s1.includes("."));

const cleanVtableStr = (v: unknown): string =>
  typeof v === "string"
    ? v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase()
    : "";

const isVtableBoolLike = (v: unknown): boolean =>
  typeof v === "boolean" ||
  v === 1 ||
  v === 0 ||
  v === 1n ||
  v === 0n ||
  (typeof v === "string" &&
    ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
      v.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase(),
    ));

export const unwrapListVtableInput = (val: unknown): unknown => {
  if (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]") {
    return Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  const listVal =
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
      ? Array.from(val as Iterable<unknown>)
      : Array.isArray(val)
        ? (val as unknown[])
        : undefined;
  if (listVal !== undefined) {
    if (listVal.length === 0) return {};
    if (listVal.length === 1) {
      if (isRecord(listVal[0])) return listVal[0];
      if (typeof listVal[0] === "string" && ["main", "temp"].includes(cleanVtableStr(listVal[0]))) {
        return { schema: listVal[0] };
      }
      return { pattern: listVal[0] };
    }
    const s0 = cleanVtableStr(listVal[0]);
    const s1 = cleanVtableStr(listVal[1]);
    const isSchemaFirst =
      typeof listVal[0] === "string" &&
      typeof listVal[1] === "string" &&
      (((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
        (!listVal[0].includes("%") && !listVal[0].includes("*") && (listVal[1].includes("%") || listVal[1].includes("*"))) ||
        (!s0.includes(".") && s1.includes(".")));
    if (isSchemaFirst) {
      return { schema: listVal[0], pattern: listVal[1] };
    }
    return { pattern: listVal[0], ...(isRecord(listVal[1]) ? listVal[1] : { schema: listVal[1] }) };
  }
  return val;
};

export const unwrapVtableInfoInput = (val: unknown): unknown => {
  if (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]") {
    return Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  const listVal =
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
      ? Array.from(val as Iterable<unknown>)
      : Array.isArray(val)
        ? (val as unknown[])
        : undefined;
  if (listVal !== undefined) {
    const filtered = listVal.some((a) => a !== undefined && a !== null)
      ? listVal.filter((a) => a !== undefined && a !== null)
      : listVal;
    if (filtered.length === 0) return {};
    if (filtered.length === 1) {
      return isRecord(filtered[0]) ? filtered[0] : { tableName: filtered[0] };
    }
    const first = filtered[0];
    const second = filtered[1];
    if (isRecord(first) && typeof second === "string") {
      return { ...first, tableName: second };
    }
    if (typeof first === "string" && isRecord(second)) {
      const s0 = cleanVtableStr(first);
      const hasSchemaKey = ["schema", "database", "db", "alias"].some(
        (k) => typeof second[k] === "string" && second[k].trim() !== "",
      );
      const hasTableKey = ["tableName", ...vtableTableAliasKeys].some(
        (k) => typeof second[k] === "string" && second[k].trim() !== "",
      );
      return !hasSchemaKey && (s0 === "main" || s0 === "temp" || hasTableKey)
        ? { ...second, schema: first }
        : { ...second, tableName: first };
    }
    if (typeof first === "string" && typeof second === "string") {
      return isVtableSchemaFirstPair(cleanVtableStr(first), cleanVtableStr(second))
        ? { schema: first, tableName: second }
        : { tableName: first, schema: second };
    }
    return { tableName: first, schema: second };
  }
  return val;
};

export const unwrapDropVtableInput = (val: unknown): unknown => {
  if (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]") {
    return Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  const listVal =
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
      ? Array.from(val as Iterable<unknown>)
      : Array.isArray(val)
        ? (val as unknown[])
        : undefined;
  if (listVal !== undefined) {
    const filtered = listVal.some((a) => a !== undefined && a !== null)
      ? listVal.filter((a) => a !== undefined && a !== null)
      : listVal;
    if (filtered.length === 0) return {};
    if (filtered.length === 1) {
      return isRecord(filtered[0]) ? filtered[0] : { tableName: filtered[0] };
    }
    if (filtered.length >= 3) {
      if (isVtableBoolLike(filtered[0]) && typeof filtered[1] === "string" && typeof filtered[2] === "string") {
        return isVtableSchemaFirstPair(cleanVtableStr(filtered[1]), cleanVtableStr(filtered[2]))
          ? { ifExists: filtered[0], schema: filtered[1], tableName: filtered[2] }
          : { ifExists: filtered[0], tableName: filtered[1], schema: filtered[2] };
      }
      if (typeof filtered[0] === "string" && isVtableBoolLike(filtered[1]) && typeof filtered[2] === "string") {
        return isVtableSchemaFirstPair(cleanVtableStr(filtered[0]), cleanVtableStr(filtered[2]))
          ? { schema: filtered[0], ifExists: filtered[1], tableName: filtered[2] }
          : { tableName: filtered[0], ifExists: filtered[1], schema: filtered[2] };
      }
      if (typeof filtered[0] === "string" && typeof filtered[1] === "string") {
        return isVtableSchemaFirstPair(cleanVtableStr(filtered[0]), cleanVtableStr(filtered[1]))
          ? { schema: filtered[0], tableName: filtered[1], ifExists: filtered[2] }
          : { tableName: filtered[0], schema: filtered[1], ifExists: filtered[2] };
      }
    }
    if (isVtableBoolLike(filtered[0]) && typeof filtered[1] === "string") {
      return { ifExists: filtered[0], tableName: filtered[1] };
    }
    if (typeof filtered[0] === "string" && isVtableBoolLike(filtered[1])) {
      return { tableName: filtered[0], ifExists: filtered[1] };
    }
    if (typeof filtered[0] === "string" && typeof filtered[1] === "string") {
      return isVtableSchemaFirstPair(cleanVtableStr(filtered[0]), cleanVtableStr(filtered[1]))
        ? { schema: filtered[0], tableName: filtered[1] }
        : { tableName: filtered[0], schema: filtered[1] };
    }
    if (isRecord(filtered[1])) {
      return { tableName: filtered[0], ...filtered[1] };
    }
    return { tableName: filtered[0], ifExists: filtered[1] };
  }
  return val;
};

/**
 * sqlite_list_virtual_tables output
 */
export const ListVirtualTablesOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    virtualTables: z
      .array(
        z.object({
          schema: z.string().optional().describe("Database schema (e.g., 'main', 'temp', or attached database name)"),
          name: z.string(),
          module: z.string(),
          sql: z.string(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_virtual_table_info output
 */
export const VirtualTableInfoOutputSchema = z
  .object({
    success: z.boolean(),
    name: z.string().optional(),
    module: z.string().optional(),
    moduleAvailable: z.boolean().optional(),
    columns: z
      .array(
        z.object({
          name: z.string(),
          type: z.string(),
        }),
      )
      .optional(),
    sql: z.string().optional(),
    note: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_drop_virtual_table output
 */
export const DropVirtualTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_create_csv_table output
 */
export const CreateCsvTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
    columns: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_analyze_csv_schema output
 */
export const AnalyzeCsvSchemaOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    hasHeader: z.boolean().optional(),
    rowCount: z.number().optional(),
    columns: z
      .array(
        z.object({
          name: z.string(),
          inferredType: z.string(),
          nullCount: z.number(),
          sampleValues: z.array(z.string()),
        }),
      )
      .optional(),
    wasmLimitation: z.boolean().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_create_rtree_table output
 */
export const CreateRtreeTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
    columns: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_create_series_table output
 */
export const CreateSeriesTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowCount: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const DbstatObjectSchema = z.object({
  name: z.string(),
  pageCount: z.number(),
  totalPayload: z.number(),
  totalUnused: z.number(),
  totalCells: z.number(),
  maxPayload: z.number(),
});

export const DbstatOutputSchema = z
  .object({
    success: z.boolean(),
    // Summarized mode
    summarized: z.boolean().optional(),
    objectCount: z.number().optional(),
    objects: z.array(DbstatObjectSchema).optional(),
    // Raw mode
    rowCount: z.number().optional(),
    stats: z.array(z.record(z.string(), z.unknown())).optional(),
    // Fallback mode
    pageCount: z.number().optional(),
    tableCount: z.number().optional(),
    table: z.string().optional(),
    estimatedPages: z.number().optional(),
    totalDatabasePages: z.number().optional(),
    // Shared
    message: z.string().optional(),
    note: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);
