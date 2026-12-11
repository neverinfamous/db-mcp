/**
 * Parameter & WHERE-Alias Normalization Helpers for Stats Tools
 *
 * Extracted from `helpers.ts` to keep modules concise and functions under 80 lines.
 */

import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { setSafeOwnProp } from "../../../sqlite-helpers.js";
import { normalizeParams } from "../../../../codemode/normalization/index.js";

const STAT_ALIAS_FIELDS = [
  "table",
  "tableName",
  "column",
  "columnName",
  "valueColumn",
  "column1",
  "column2",
  "col1",
  "col2",
  "xColumn",
  "yColumn",
  "groupBy",
  "groupByColumn",
  "stat",
  "statistic",
  "orderBy",
  "orderDirection",
  "direction",
  "n",
  "limit",
  "buckets",
  "schema",
  "database",
  "db",
  "alias",
  "distinct",
  "whereClause",
] as const;

const isSetVal = (v: unknown): v is Iterable<unknown> =>
  v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";

const isMapVal = (v: unknown): v is Map<unknown, unknown> =>
  v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";

function copyWithoutKey(
  obj: Record<string, unknown>,
  excludedKey: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k in obj) {
    if (Object.hasOwn(obj, k) && k !== excludedKey) setSafeOwnProp(out, k, obj[k]);
  }
  return out;
}

export function unwrapStatsTupleOrMapParams(
  params: unknown,
  methodName: string,
): unknown {
  if (isMapVal(params)) {
    return Object.fromEntries(params.entries());
  }
  let tupleArr: unknown[] | undefined;
  if (Array.isArray(params)) {
    tupleArr = params;
  } else if (isSetVal(params)) {
    tupleArr = Array.from(params);
  } else if (isRecord(params) && "table" in params) {
    const tblVal = params["table"];
    const restKeys = Object.keys(params).filter((k) => k !== "table");
    if (restKeys.length === 0) {
      if (Array.isArray(tblVal)) tupleArr = tblVal;
      else if (isSetVal(tblVal)) tupleArr = Array.from(tblVal);
      else if (isMapVal(tblVal)) return Object.fromEntries(tblVal.entries());
    } else if (isMapVal(tblVal)) {
      return { ...Object.fromEntries(tblVal.entries()), ...copyWithoutKey(params, "table") };
    } else if (Array.isArray(tblVal) || isSetVal(tblVal)) {
      const arr = Array.isArray(tblVal) ? tblVal : Array.from(tblVal);
      if (
        arr.length >= 3 ||
        (arr.length === 2 && !arr.every((x) => typeof x === "string"))
      ) {
        const unwrapped = unwrapStatsTupleOrMapParams(arr, methodName);
        if (isRecord(unwrapped)) {
          return { ...unwrapped, ...copyWithoutKey(params, "table") };
        }
      }
    }
  }
  if (tupleArr === undefined) return params;
  if (tupleArr.length === 0) return {};
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapVal(single)) return Object.fromEntries(single.entries());
    if (Array.isArray(single) || isSetVal(single)) {
      return unwrapStatsTupleOrMapParams(single, methodName);
    }
    if (isRecord(single)) {
      return single;
    }
    return { table: single };
  }
  return normalizeParams(methodName, tupleArr, "stats");
}

function normalizeStatAliasContainers(obj: Record<string, unknown>): void {
  const unpackedTbl = isSetVal(obj["table"])
    ? Array.from(obj["table"])
    : obj["table"];
  if (
    obj["schema"] === undefined &&
    obj["database"] === undefined &&
    obj["db"] === undefined &&
    obj["alias"] === undefined &&
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    obj["schema"] = unpackedTbl[0];
    obj["table"] = unpackedTbl[1];
  }
  for (const k of STAT_ALIAS_FIELDS) {
    const val = isSetVal(obj[k]) ? Array.from(obj[k]) : obj[k];
    if (Array.isArray(val) && val.length === 1) {
      obj[k] = val[0];
    }
    if (
      (k === "schema" || k === "database" || k === "db" || k === "alias") &&
      typeof obj[k] === "string" &&
      unquoteIdentifier(obj[k].trim()).trim() === ""
    ) {
      obj[k] = undefined;
    }
  }
}

function promoteStatWhereAndConditionFields(
  obj: Record<string, unknown>,
): void {
  if (obj["condition"] !== undefined && obj["conditions"] === undefined) {
    obj["conditions"] = obj["condition"];
  }
  if (obj["filter"] !== undefined && obj["conditions"] === undefined) {
    obj["conditions"] = obj["filter"];
  }
  if (obj["where"] !== undefined) {
    if (typeof obj["where"] === "string" && obj["whereClause"] === undefined) {
      obj["whereClause"] = obj["where"];
    } else if (obj["conditions"] === undefined) {
      obj["conditions"] = obj["where"];
    }
  }
  const rawWhereObj =
    typeof obj["whereClause"] === "object" && obj["whereClause"] !== null
      ? obj["whereClause"]
      : undefined;
  if (rawWhereObj !== undefined) {
    obj["whereClause"] = undefined;
  }
  if (
    typeof obj["conditions"] === "string" &&
    obj["whereClause"] === undefined
  ) {
    try {
      const parsed: unknown = JSON.parse(obj["conditions"]);
      if (typeof parsed !== "object" || parsed === null) {
        obj["whereClause"] = obj["conditions"];
        obj["conditions"] = undefined;
      }
    } catch {
      obj["whereClause"] = obj["conditions"];
      obj["conditions"] = undefined;
    }
  }
  if (rawWhereObj !== undefined) {
    obj["conditions"] = rawWhereObj;
  }
}

function applySchemaPrefixToTable(obj: Record<string, unknown>): void {
  const schemaCandidate =
    obj["schema"] ?? obj["database"] ?? obj["db"] ?? obj["alias"];
  if (
    typeof schemaCandidate !== "string" ||
    schemaCandidate.trim() === "" ||
    typeof obj["table"] !== "string" ||
    obj["table"].trim() === ""
  ) {
    return;
  }
  const cleanSchemaForTbl = unquoteIdentifier(schemaCandidate.trim());
  const schemaPartForTbl = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchemaForTbl)
    ? cleanSchemaForTbl
    : quoteSingleIdentifier(cleanSchemaForTbl);
  const rawTblForSchema = obj["table"].trim();
  const parsedTbl = parseTableReference(rawTblForSchema);
  if (
    parsedTbl.schema !== undefined &&
    parsedTbl.schema !== "" &&
    parsedTbl.schema.toLowerCase() !== cleanSchemaForTbl.toLowerCase()
  ) {
    obj["table"] =
      `${schemaPartForTbl}.${quoteSingleIdentifier(unquoteIdentifier(rawTblForSchema))}`;
    return;
  }
  if (parsedTbl.schema === undefined || parsedTbl.schema === "") {
    const tblPart = rawTblForSchema.startsWith(".")
      ? quoteSingleIdentifier(unquoteIdentifier(rawTblForSchema))
      : rawTblForSchema;
    obj["table"] = `${schemaPartForTbl}.${tblPart}`;
  }
}

export function resolveStatWhereAliases(raw: unknown): unknown {
  if (!isRecord(raw)) {
    return raw;
  }
  const obj: Record<string, unknown> = { ...raw };
  normalizeStatAliasContainers(obj);
  promoteStatWhereAndConditionFields(obj);
  applySchemaPrefixToTable(obj);
  return obj;
}
