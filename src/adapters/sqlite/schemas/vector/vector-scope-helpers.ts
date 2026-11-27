import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isMapLike,
  isSetLike,
  mapLikeToRecord,
} from "../schema-container-guards.js";
import { stripOuterQuotes } from "./helpers-coercion.js";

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

const FORBIDDEN_VECTOR_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const VECTOR_SCOPE_FIELD_ALIASES: ReadonlyMap<string, string> = new Map([
  ["tableName", "table"], ["table_name", "table"], ["name", "table"], ["tbl", "table"],
  ["database", "schema"], ["db", "schema"], ["alias", "schema"],
  ["idCol", "idColumn"], ["id_col", "idColumn"], ["id_column", "idColumn"], ["pk", "idColumn"], ["primaryKey", "idColumn"], ["primary_key", "idColumn"],
  ["vectorCol", "vectorColumn"], ["vector_column", "vectorColumn"], ["vecCol", "vectorColumn"], ["vec_col", "vectorColumn"],
  ["embeddingColumn", "vectorColumn"], ["embedding_column", "vectorColumn"], ["embeddingCol", "vectorColumn"], ["embedding_col", "vectorColumn"],
  ["vecColumn", "vectorColumn"], ["vec_column", "vectorColumn"], ["column", "vectorColumn"], ["col", "vectorColumn"],
]);

const unpackVectorSetOrArray = (v: unknown): unknown =>
  isSetLike(v) ? Array.from(v) : v;

const unwrapRootVectorScopeRecord = (val: unknown): unknown => {
  let rootVal: unknown = isMapLike(val)
    ? mapLikeToRecord(val)
    : unpackVectorSetOrArray(val);
  if (Array.isArray(rootVal) && rootVal.length === 1) {
    const head: unknown = rootVal[0];
    if (isMapLike(head)) {
      rootVal = mapLikeToRecord(head);
    } else if (isRecord(head)) {
      rootVal = head;
    }
  }
  if (typeof rootVal === "string") {
    const trimmed = rootVal.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsedRoot: unknown = JSON.parse(trimmed);
        if (isRecord(parsedRoot)) {
          rootVal = parsedRoot;
        }
      } catch {
        /* leave as-is */
      }
    }
  }
  return rootVal;
};

const mergeWrappedTableRecord = (
  record: Record<string, unknown>,
  wrapKey: "table" | "tableName",
  innerObj: Record<string, unknown>,
): void => {
  Reflect.deleteProperty(record, wrapKey);
  for (const [k, v] of Object.entries(innerObj)) {
    const mapped = VECTOR_SCOPE_FIELD_ALIASES.get(k) ?? k;
    const targetKey =
      wrapKey === "tableName" && mapped === "table" ? "tableName" : mapped;
    if (!FORBIDDEN_VECTOR_KEYS.has(targetKey) && !Object.hasOwn(record, targetKey)) {
      record[targetKey] = v;
    }
  }
};

const unwrapWrappedTableKeys = (
  record: Record<string, unknown>,
  isCodeMode: boolean,
): void => {
  for (const wrapKey of ["table", "tableName"] as const) {
    const slotVal = record[wrapKey];
    if (isMapLike(slotVal)) {
      mergeWrappedTableRecord(record, wrapKey, mapLikeToRecord(slotVal));
      continue;
    }
    if (!isCodeMode || typeof slotVal !== "string") continue;
    const trimmed = slotVal.trim();
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) continue;
    try {
      const parsedInner: unknown = JSON.parse(trimmed);
      if (isRecord(parsedInner)) {
        mergeWrappedTableRecord(record, wrapKey, parsedInner);
      }
    } catch {
      /* leave table string as-is */
    }
  }
};

const inferVectorTableFromQualifiedCols = (
  record: Record<string, unknown>,
): void => {
  for (const colKey of ["idColumn", "vectorColumn"] as const) {
    const colVal = record[colKey];
    if (typeof colVal !== "string" || !colVal.includes(".")) continue;
    let colParsed = parseTableReference(colVal.trim());
    const wasOuterQuoted =
      colParsed.schema === undefined && colParsed.table.includes(".");
    if (wasOuterQuoted) {
      colParsed = parseTableReference(colParsed.table);
    }
    if (
      colParsed.schema !== undefined &&
      colParsed.schema.trim() !== "" &&
      colParsed.table.trim() !== ""
    ) {
      const subParsed = parseTableReference(colParsed.table);
      const isThreePart =
        subParsed.schema !== undefined &&
        subParsed.schema.trim() !== "" &&
        subParsed.table.trim() !== "";
      record["table"] = isThreePart
        ? `${colParsed.schema}.${subParsed.schema}`
        : colParsed.schema;
      Reflect.deleteProperty(record, "tableName");
      if (wasOuterQuoted) {
        record[colKey] = isThreePart ? subParsed.table : colParsed.table;
      }
      break;
    }
  }
};

export const applyVectorTableScope = (
  val: unknown,
  isCodeMode = false,
): unknown => {
  const rootVal = unwrapRootVectorScopeRecord(val);
  if (!isRecord(rootVal)) {
    return rootVal;
  }
  const record: Record<string, unknown> = { ...rootVal };
  unwrapWrappedTableKeys(record, isCodeMode);

  const primaryTblKey =
    record["tableName"] !== undefined && record["table"] === undefined
      ? "tableName"
      : "table";
  const unpackedTbl = unpackVectorSetOrArray(record[primaryTblKey]);
  if (
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    if (
      primaryTblKey === "table" &&
      record["vectorColumn"] === undefined &&
      record["schema"] === undefined
    ) {
      record["table"] = `${unpackedTbl[0].trim()}.${unpackedTbl[1].trim()}`;
    } else if (record["schema"] === undefined) {
      record["schema"] = unpackedTbl[0];
      record[primaryTblKey] = unpackedTbl[1];
    }
  }
  for (const k of [
    "schema",
    "table",
    "tableName",
    "vectorColumn",
    "idColumn",
    "idType",
  ] as const) {
    const unpacked = unpackVectorSetOrArray(record[k]);
    if (
      Array.isArray(unpacked) &&
      unpacked.length === 1 &&
      typeof unpacked[0] === "string"
    ) {
      record[k] = unpacked[0];
    }
  }
  const unpackedDims = unpackVectorSetOrArray(record["dimensions"]);
  if (
    Array.isArray(unpackedDims) &&
    unpackedDims.length === 1 &&
    (typeof unpackedDims[0] === "number" ||
      typeof unpackedDims[0] === "bigint" ||
      typeof unpackedDims[0] === "string")
  ) {
    record["dimensions"] = unpackedDims[0];
  }
  if (
    isCodeMode &&
    (record["table"] === undefined || record["table"] === null) &&
    (record["tableName"] === undefined || record["tableName"] === null)
  ) {
    inferVectorTableFromQualifiedCols(record);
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

export const normalizeVectorWhereFields = (
  val: unknown,
  isCodeMode = false,
): unknown => {
  const scoped = applyVectorTableScope(val, isCodeMode);
  if (!isRecord(scoped)) {
    return scoped;
  }
  const obj: Record<string, unknown> = { ...scoped };
  if (obj["conditions"] === null) Reflect.deleteProperty(obj, "conditions");
  if (obj["whereClause"] === null) Reflect.deleteProperty(obj, "whereClause");
  if (
    typeof obj["whereClause"] === "object" &&
    obj["whereClause"] !== null &&
    obj["conditions"] === undefined
  ) {
    obj["conditions"] = obj["whereClause"];
    Reflect.deleteProperty(obj, "whereClause");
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
      Reflect.deleteProperty(obj, "conditions");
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
  const unpacked = isSetLike(val) ? Array.from(val) : val;
  if (Array.isArray(unpacked) && unpacked.length === 1) {
    return normalizeVectorMetric(unpacked[0]);
  }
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
