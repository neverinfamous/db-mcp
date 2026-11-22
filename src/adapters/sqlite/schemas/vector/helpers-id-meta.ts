/**
 * Vector Schema ID, Metadata, Table Scope, and Metric Normalization Helpers
 */

import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  isBigIntTypedArray,
  isDecimalNumberString,
  isMapInstance,
  isNumericTypedArray,
  stripOuterQuotes,
} from "./helpers-coercion.js";

const MIN_SQLITE_INT64 = -9223372036854775808n;
const MAX_SQLITE_INT64 = 9223372036854775807n;

const isCollectionOrTypedId = (v: unknown): boolean =>
  Array.isArray(v) ||
  v instanceof Set ||
  Object.prototype.toString.call(v) === "[object Set]" ||
  isUint8IdView(v) ||
  isNumericTypedArray(v) ||
  isBigIntTypedArray(v);

export const coerceVectorId = (val: unknown): unknown => {
  if (isCollectionOrTypedId(val)) {
    const flattened: unknown[] = [];
    flattenDeleteIdItem(val, flattened);
    return flattened.length === 1 ? flattened[0] : val;
  }
  if (typeof val === "number" && Object.is(val, -0)) return 0;
  if (typeof val === "bigint") {
    if (val < MIN_SQLITE_INT64 || val > MAX_SQLITE_INT64) return val;
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return String(val);
  }
  return val;
};

export const toSafeIdNum = (v: unknown): unknown => {
  if (typeof v !== "string" || !isDecimalNumberString(v)) return v;
  const trimmed = v.trim();
  const num = Number(trimmed);
  if (/^[+-]?\d+$/.test(trimmed) && !Number.isSafeInteger(num)) return trimmed;
  return Object.is(num, -0) ? 0 : num;
};

const isUint8IdView = (v: unknown): v is Uint8Array =>
  v instanceof Uint8Array ||
  Object.prototype.toString.call(v) === "[object Uint8Array]";

const coerceUint8DeleteIds = (bytes: Uint8Array): unknown[] => {
  if (bytes.byteLength >= 2) {
    try {
      const str = new TextDecoder().decode(bytes).trim();
      if (str.startsWith("[") && str.endsWith("]")) {
        const parsed = coerceDeleteIds(str);
        if (Array.isArray(parsed)) return parsed as unknown[];
      }
    } catch {
      /* fall through to byte elements */
    }
  }
  return Array.from(bytes).map(coerceVectorId);
};

const flattenDeleteIdItem = (item: unknown, out: unknown[]): void => {
  if (Array.isArray(item)) {
    for (const sub of item as unknown[]) flattenDeleteIdItem(sub, out);
    return;
  }
  if (
    item instanceof Set ||
    Object.prototype.toString.call(item) === "[object Set]"
  ) {
    for (const sub of item as Iterable<unknown>) flattenDeleteIdItem(sub, out);
    return;
  }
  if (isUint8IdView(item)) {
    for (const sub of coerceUint8DeleteIds(item)) out.push(sub);
    return;
  }
  if (isNumericTypedArray(item) || isBigIntTypedArray(item)) {
    for (const sub of Array.from(item as ArrayLike<unknown>)) {
      out.push(coerceVectorId(sub));
    }
    return;
  }
  out.push(coerceVectorId(item));
};

export const coerceGetVectorId = coerceVectorId;

export const coerceDeleteIds = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    const flattened: unknown[] = [];
    for (const item of val as unknown[]) flattenDeleteIdItem(item, flattened);
    return flattened;
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const flattened: unknown[] = [];
    for (const item of val as Iterable<unknown>) {
      flattenDeleteIdItem(item, flattened);
    }
    return flattened;
  }
  if (isUint8IdView(val)) return coerceUint8DeleteIds(val);
  if (isNumericTypedArray(val) || isBigIntTypedArray(val)) {
    return Array.from(val as ArrayLike<unknown>).map(coerceVectorId);
  }
  if (typeof val === "bigint") {
    const coerced = coerceVectorId(val);
    return typeof coerced === "bigint" ? val : [coerced];
  }
  if (typeof val === "string") {
    const hasUnsafeIntToken = /(?<!["'\w.-])[+-]?\d{16,}(?!["'\w.-])/.test(val);
    if (!hasUnsafeIntToken) {
      try {
        const parsed = JSON.parse(val) as unknown;
        if (Array.isArray(parsed)) return (parsed as unknown[]).map(coerceVectorId);
      } catch {
        /* ignore */
      }
    }
    const trimmed = val.trim();
    if (/^\[.*\]$/s.test(trimmed)) {
      const inner = trimmed.slice(1, -1).trim();
      if (inner === "") return [];
      const parts = inner
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (parts.length > 0) {
        return parts.map((p) =>
          (p.startsWith('"') && p.endsWith('"')) ||
          (p.startsWith("'") && p.endsWith("'"))
            ? p.slice(1, -1)
            : toSafeIdNum(p),
        );
      }
    }
    if (trimmed.includes(",")) {
      const parts = trimmed
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      const isQuotedPart = (p: string): boolean =>
        (p.startsWith('"') && p.endsWith('"') && p.length >= 2) ||
        (p.startsWith("'") && p.endsWith("'") && p.length >= 2);
      if (
        parts.length > 1 &&
        parts.every((p) => isDecimalNumberString(p) || isQuotedPart(p))
      ) {
        return parts.map((p) =>
          isQuotedPart(p) ? p.slice(1, -1) : toSafeIdNum(p),
        );
      }
    }
    if (trimmed !== "") return [val];
  } else if (typeof val === "number" && !isNaN(val)) {
    return [coerceVectorId(val)];
  }
  return val;
};

export const splitQuoteAwareReturnColumns = (s: string): string[] | null => {
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  let bracketDepth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (ch === quoteChar) {
        if (s[i + 1] === quoteChar) {
          current += s[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      }
      continue;
    }
    if (bracketDepth > 0) {
      current += ch;
      if (ch === "]") bracketDepth--;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quoteChar = ch;
      current += ch;
    } else if (ch === "[") {
      bracketDepth++;
      current += ch;
    } else if (ch === ",") {
      const trimmed = current.trim();
      if (trimmed.length > 0) parts.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }
  if (quoteChar !== null || bracketDepth > 0) return null;
  const finalTrimmed = current.trim();
  if (finalTrimmed.length > 0) parts.push(finalTrimmed);
  return parts;
};

export const coerceReturnColumns = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (Array.isArray(val)) return val;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>);
  }
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    try {
      const parsed = JSON.parse(val) as unknown;
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* ignore */
    }
    if (val.includes(",")) {
      const parts = splitQuoteAwareReturnColumns(val);
      if (parts !== null && parts.length > 1) {
        return parts;
      }
    }
    return [val];
  } else if (typeof val === "number" && !isNaN(val)) {
    return [String(val)];
  }
  return val;
};

export const coerceVectorMetadata = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of (val as Map<unknown, unknown>).entries()) {
      out[String(k)] = v;
    }
    return out;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          !Array.isArray(parsed)
        ) {
          return parsed;
        }
      } catch {
        /* fall through to let Zod report expected record */
      }
    }
  }
  return val;
};

export const scopeVectorTableName = (
  rawTableValue: string,
  rawSchemaTrimmed: string,
): string => {
  const rawTableTrimmed = rawTableValue.trim();
  if (rawSchemaTrimmed === "") return `"".${rawTableTrimmed}`;
  const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
  const rawTable = unquoteIdentifier(rawTableTrimmed);
  if (rawSchema.trim() === "") return `"".${rawTableTrimmed}`;
  const parsed = parseTableReference(rawTableTrimmed);
  if (parsed.schema === undefined) {
    const isSimple =
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema) &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable);
    return isSimple
      ? `${rawSchema}.${rawTable}`
      : `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
  }
  if (
    parsed.schema === "" ||
    parsed.schema.toLowerCase() !== rawSchema.toLowerCase()
  ) {
    return `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
  }
  return rawTableValue;
};

const VECTOR_SCOPE_FIELD_ALIASES: Record<string, string> = {
  tableName: "table", table_name: "table", name: "table", tbl: "table",
  database: "schema", db: "schema", alias: "schema",
  idCol: "idColumn", id_col: "idColumn", id_column: "idColumn", pk: "idColumn", primaryKey: "idColumn", primary_key: "idColumn",
  vectorCol: "vectorColumn", vector_column: "vectorColumn", vecCol: "vectorColumn", vec_col: "vectorColumn",
  embeddingColumn: "vectorColumn", embedding_column: "vectorColumn", embeddingCol: "vectorColumn", embedding_col: "vectorColumn",
  vecColumn: "vectorColumn", vec_column: "vectorColumn", column: "vectorColumn", col: "vectorColumn",
};

export const applyVectorTableScope = (
  val: unknown,
  isCodeMode = true,
): unknown => {
  const unpackSetOrArray = (v: unknown): unknown =>
    v instanceof Set || Object.prototype.toString.call(v) === "[object Set]"
      ? Array.from(v as Iterable<unknown>)
      : v;
  let rootVal: unknown = isMapInstance(val)
    ? Object.fromEntries(val as Iterable<readonly [string, unknown]>)
    : unpackSetOrArray(val);
  if (
    Array.isArray(rootVal) &&
    rootVal.length === 1 &&
    rootVal[0] !== null &&
    typeof rootVal[0] === "object" &&
    !Array.isArray(rootVal[0])
  ) {
    rootVal = isMapInstance(rootVal[0])
      ? Object.fromEntries(rootVal[0] as Iterable<readonly [string, unknown]>)
      : rootVal[0];
  }
  if (typeof rootVal === "string" && rootVal.trim().startsWith("{") && rootVal.trim().endsWith("}")) {
    try {
      const parsedRoot: unknown = JSON.parse(rootVal.trim());
      if (typeof parsedRoot === "object" && parsedRoot !== null && !Array.isArray(parsedRoot)) rootVal = parsedRoot;
    } catch { /* leave as-is */ }
  }
  if (typeof rootVal !== "object" || rootVal === null || Array.isArray(rootVal)) {
    return rootVal;
  }
  const record = { ...(rootVal as Record<string, unknown>) };
  for (const wrapKey of ["table", "tableName"] as const) {
    const mergeInnerMapObj = (innerObj: Record<string, unknown>): void => {
      Reflect.deleteProperty(record, wrapKey);
      for (const [k, v] of Object.entries(innerObj)) {
        const mapped = VECTOR_SCOPE_FIELD_ALIASES[k] ?? k;
        const targetKey = wrapKey === "tableName" && mapped === "table" ? "tableName" : mapped;
        if (record[targetKey] === undefined) record[targetKey] = v;
      }
    };
    if (isMapInstance(record[wrapKey])) {
      mergeInnerMapObj(Object.fromEntries(record[wrapKey] as Iterable<readonly [string, unknown]>));
    } else if (isCodeMode && typeof record[wrapKey] === "string" && record[wrapKey].trim().startsWith("{") && record[wrapKey].trim().endsWith("}")) {
      try {
        const parsedInner: unknown = JSON.parse(record[wrapKey].trim());
        if (typeof parsedInner === "object" && parsedInner !== null && !Array.isArray(parsedInner)) {
          mergeInnerMapObj(parsedInner as Record<string, unknown>);
        }
      } catch { /* leave table string as-is */ }
    }
  }
  const primaryTblKey = record["tableName"] !== undefined && record["table"] === undefined ? "tableName" : "table";
  const unpackedTbl = unpackSetOrArray(record[primaryTblKey]);
  if (Array.isArray(unpackedTbl) && unpackedTbl.length === 2 && typeof unpackedTbl[0] === "string" && typeof unpackedTbl[1] === "string") {
    if (primaryTblKey === "table" && record["vectorColumn"] === undefined && record["schema"] === undefined) {
      record["table"] = `${unpackedTbl[0].trim()}.${unpackedTbl[1].trim()}`;
    } else if (record["schema"] === undefined) {
      record["schema"] = unpackedTbl[0];
      record[primaryTblKey] = unpackedTbl[1];
    }
  }
  for (const k of ["schema", "table", "tableName", "vectorColumn", "idColumn", "idType"] as const) {
    const unpacked = unpackSetOrArray(record[k]);
    if (Array.isArray(unpacked) && unpacked.length === 1 && typeof unpacked[0] === "string") record[k] = unpacked[0];
  }
  const unpackedDims = unpackSetOrArray(record["dimensions"]);
  if (Array.isArray(unpackedDims) && unpackedDims.length === 1 && (typeof unpackedDims[0] === "number" || typeof unpackedDims[0] === "bigint" || typeof unpackedDims[0] === "string")) {
    record["dimensions"] = unpackedDims[0];
  }
  if (
    isCodeMode &&
    (record["table"] === undefined || record["table"] === null) &&
    (record["tableName"] === undefined || record["tableName"] === null)
  ) {
    for (const colKey of ["idColumn", "vectorColumn"] as const) {
      const colVal = record[colKey];
      if (typeof colVal === "string" && colVal.includes(".")) {
        let colParsed = parseTableReference(colVal.trim());
        const wasOuterQuoted = colParsed.schema === undefined && colParsed.table.includes(".");
        if (wasOuterQuoted) colParsed = parseTableReference(colParsed.table);
        if (colParsed.schema !== undefined && colParsed.schema.trim() !== "" && colParsed.table.trim() !== "") {
          const subParsed = parseTableReference(colParsed.table);
          const isThreePart = subParsed.schema !== undefined && subParsed.schema.trim() !== "" && subParsed.table.trim() !== "";
          record["table"] = isThreePart ? `${colParsed.schema}.${subParsed.schema}` : colParsed.schema;
          delete record["tableName"];
          if (wasOuterQuoted) record[colKey] = isThreePart ? subParsed.table : colParsed.table;
          break;
        }
      }
    }
  }
  if (typeof record["schema"] === "string") {
    const rawSchemaTrimmed = record["schema"].trim();
    for (const targetKey of ["table", "tableName"] as const) {
      const currentVal = record[targetKey];
      if (typeof currentVal === "string" && currentVal.trim() !== "") {
        record[targetKey] = scopeVectorTableName(currentVal, rawSchemaTrimmed);
      }
    }
  }
  return record;
};

export const normalizeVectorWhereFields = (val: unknown, isCodeMode = true): unknown => {
  const scoped = applyVectorTableScope(val, isCodeMode);
  if (typeof scoped !== "object" || scoped === null || Array.isArray(scoped)) {
    return scoped;
  }
  const obj = { ...(scoped as Record<string, unknown>) };
  if (obj["conditions"] === null) delete obj["conditions"];
  if (obj["whereClause"] === null) delete obj["whereClause"];
  if (
    typeof obj["whereClause"] === "object" &&
    obj["whereClause"] !== null &&
    obj["conditions"] === undefined
  ) {
    obj["conditions"] = obj["whereClause"];
    delete obj["whereClause"];
  }
  if (
    typeof obj["conditions"] === "string" &&
    obj["whereClause"] === undefined
  ) {
    const trimmed = obj["conditions"].trim();
    const isJsonCond =
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"));
    if (
      !isJsonCond &&
      trimmed !== "" &&
      /(?:[=<>!]+|\s+(?:is|not|in|like|glob|between|and|or)\s+)/i.test(trimmed)
    ) {
      obj["whereClause"] = obj["conditions"];
      delete obj["conditions"];
    }
  }
  return obj;
};

const COSINE_METRIC_ALIASES = new Set([
  "cosine", "cos", "cosine_similarity", "cosinesimilarity",
  "cosine_distance", "cosinedistance", "cos_sim", "cossim",
  "cos_dist", "cosdist", "cosine_sim", "cosinesim",
  "cosine_dist", "cosinedist",
]);
const EUCLIDEAN_METRIC_ALIASES = new Set([
  "euclidean", "l2", "l2_norm", "l2norm", "l2_distance", "l2distance",
  "l2_dist", "l2dist", "euclidean_distance", "euclideandistance",
  "euclid", "euclidean_norm", "euclideannorm",
]);
const DOT_METRIC_ALIASES = new Set([
  "dot", "dot_product", "dotproduct", "inner_product", "innerproduct",
  "ip", "scalar_product", "scalarproduct", "scalar",
]);

export const normalizeVectorMetric = (val: unknown): unknown => {
  if (val === null) return undefined;
  const unpacked = val instanceof Set || Object.prototype.toString.call(val) === "[object Set]" ? Array.from(val as Iterable<unknown>) : val;
  if (Array.isArray(unpacked) && unpacked.length === 1) return normalizeVectorMetric(unpacked[0]);
  if (typeof val === "string") {
    let unquoted = stripOuterQuotes(val);
    while (
      unquoted.length >= 2 &&
      ((unquoted.startsWith('"') && unquoted.endsWith('"')) ||
        (unquoted.startsWith("'") && unquoted.endsWith("'")) ||
        (unquoted.startsWith("`") && unquoted.endsWith("`")))
    ) {
      unquoted = stripOuterQuotes(unquoted);
    }
    const lower = unquoted.toLowerCase().replace(/[\s-]+/g, "_");
    if (COSINE_METRIC_ALIASES.has(lower)) return "cosine";
    if (EUCLIDEAN_METRIC_ALIASES.has(lower)) return "euclidean";
    if (DOT_METRIC_ALIASES.has(lower)) return "dot";
    return unquoted.toLowerCase();
  }
  return val;
};
