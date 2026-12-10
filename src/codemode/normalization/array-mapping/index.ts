/**
 * db-mcp - Array Parameter Mapping & Trailing Options Disambiguation
 *
 * Runs the positional phase pipeline, disambiguates trailing options objects
 * from positional object parameters, merges trailing options, and applies
 * condition polymorphism and method alias defaults.
 */

import type { PositionalNormalizationState } from "../types.js";
import { isRecord } from "../../../utils/type-guards.js";
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  applyConditionPolymorphism,
  applyMethodAliasDefaults,
  hasDirtyObjectContainer,
  isBinaryOrDateValue,
  isDirtyMapContainer,
  isDirtySetContainer,
  isMapLikeValue,
  isNonBufferTypedArray,
  isPlainZeroArgObject,
  isSetLikeValue,
  isUnknownArray,
  mapToRecord,
  preserveDirtyObjectKeys,
} from "../primitives.js";
import { getConditionOptionKeys } from "../condition-options/index.js";
import { applyJsonDiffPostMappingPaths } from "../groups/json/diff.js";
import { runPositionalNormalizationPhases } from "./phases.js";
import { shouldBreakSchemaGeoVectorObjectParam } from "./object-param-schema-geo-vector.js";
import { shouldBreakCoreJsonObjectParam } from "./object-param-core-json.js";
import { shouldBreakConditionsOrParamsObjectParam } from "./object-param-conditions-params.js";

const OBJECT_PARAMS = new Set([
  "data", "rows", "value", "sets", "otherColumns", "mergeData", "metadata",
  "json", "filterPaths", "parameters", "params", "additionalData",
  "additionalColumns", "conditions", "baseline", "target", "indexes",
  "geometry1", "geometry2", "defaultValue",
]);

const TABLE_OPT_KEYS = [
  "table", "tableName", "table_name", "tbl", "vtable", "virtualTable",
  "virtual_table", "target", "collection", "collectionName", "collection_name",
] as const;

function extractTrailingOptionsRecord(
  arg: unknown,
): Record<string, unknown> | undefined {
  if (typeof arg !== "object" || arg === null || Array.isArray(arg)) {
    return undefined;
  }
  if (isSetLikeValue(arg) || ArrayBuffer.isView(arg)) return undefined;
  if (isMapLikeValue(arg)) {
    return isDirtyMapContainer(arg) ? undefined : mapToRecord(arg);
  }
  if (isBinaryOrDateValue(arg) || !isRecord(arg) || !isPlainZeroArgObject(arg)) {
    return undefined;
  }
  const copy: Record<string, unknown> = { ...arg };
  preserveDirtyObjectKeys(arg, copy);
  return copy;
}

const MAX_IDS_EXPAND_DEPTH = 16;
const MAX_IDS_EXPAND_ITEMS = 10_000;

function expandIdsArg(
  v: unknown,
  depth = 0,
  out: unknown[] = [],
): unknown[] {
  if (out.length >= MAX_IDS_EXPAND_ITEMS) return out;
  if (depth < MAX_IDS_EXPAND_DEPTH) {
    if (isUnknownArray(v)) {
      for (const item of v) {
        if (out.length >= MAX_IDS_EXPAND_ITEMS) break;
        expandIdsArg(item, depth + 1, out);
      }
      return out;
    }
    if (isSetLikeValue(v)) {
      for (const item of v) {
        if (out.length >= MAX_IDS_EXPAND_ITEMS) break;
        expandIdsArg(item, depth + 1, out);
      }
      return out;
    }
    if (isNonBufferTypedArray(v)) {
      const arr = Array.from(v);
      for (let i = 0; i < arr.length && out.length < MAX_IDS_EXPAND_ITEMS; i++) {
        out.push(arr[i]);
      }
      return out;
    }
  }
  out.push(v);
  return out;
}

function assignMappedPositionalArg(
  result: Record<string, unknown>,
  effectiveParamMapping: string[],
  key: string,
  arg: unknown,
): void {
  if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
    return;
  }
  if (
    (key === "paths" || key === "selectPaths") &&
    typeof arg === "string" &&
    effectiveParamMapping.filter((k) => k === key).length > 1
  ) {
    const existing = result[key];
    if (isUnknownArray(existing)) existing.push(arg);
    else result[key] = [arg];
    return;
  }
  if (
    key === "ids" &&
    effectiveParamMapping.filter((k) => k === "ids").length > 1
  ) {
    const existingIds = result["ids"];
    if (isUnknownArray(existingIds)) expandIdsArg(arg, 0, existingIds);
    else result["ids"] = expandIdsArg(arg);
    return;
  }
  result[key] = arg;
}

const isUnsetSchemaOpt = (v: unknown): boolean =>
  v === undefined || v === null || (typeof v === "string" && v.trim() === "");

const cleanIdentifierToken = (s: string): string =>
  s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();

function resolveTrailingTableSchemaOverrides(
  result: Record<string, unknown>,
  options: Record<string, unknown>,
  mappedKeys: string[],
  posCount: number,
  methodName: string,
  scopedKey: string | undefined,
): void {
  const primaryTableKey =
    mappedKeys[0] === "table" || mappedKeys[0] === "tableName"
      ? mappedKeys[0]
      : undefined;
  if (
    posCount < 1 ||
    primaryTableKey === undefined ||
    typeof result[primaryTableKey] !== "string" ||
    result["schema"] !== undefined ||
    !isUnsetSchemaOpt(options["schema"]) ||
    !isUnsetSchemaOpt(options["database"]) ||
    !isUnsetSchemaOpt(options["db"]) ||
    !isUnsetSchemaOpt(options["alias"])
  ) {
    return;
  }
  const optTableVal =
    options["table"] ?? options["tableName"] ?? options["table_name"] ??
    options["tbl"] ?? options["vtable"] ?? options["virtualTable"] ??
    options["virtual_table"] ?? options["target"] ?? options["collection"] ??
    options["collectionName"] ?? options["collection_name"] ??
    (Object.keys(options).length > 1 &&
    methodName !== "createTrigger" &&
    scopedKey !== "schema.createTrigger"
      ? options["name"]
      : undefined);
  const cleanPosTbl = cleanIdentifierToken(result[primaryTableKey]);
  if (typeof optTableVal === "string" && optTableVal.trim() !== "") {
    const cleanOptTbl = cleanIdentifierToken(optTableVal);
    if (
      cleanPosTbl === "" ||
      cleanOptTbl === "" ||
      cleanPosTbl.toLowerCase() === cleanOptTbl.toLowerCase()
    ) {
      return;
    }
    if (cleanOptTbl.toLowerCase().endsWith(`.${cleanPosTbl.toLowerCase()}`)) {
      result[primaryTableKey] = optTableVal;
    } else if (
      !cleanPosTbl.toLowerCase().endsWith(`.${cleanOptTbl.toLowerCase()}`)
    ) {
      result["schema"] = result[primaryTableKey];
      result[primaryTableKey] = optTableVal;
    }
    for (const k of TABLE_OPT_KEYS) Reflect.deleteProperty(options, k);
    return;
  }
  if (posCount !== 1 || !/^(?:main|temp)$/i.test(cleanPosTbl)) return;
  const optQualifiedCoordCol =
    options["latColumn"] ?? options["lat_column"] ?? options["latCol"] ??
    options["lat_col"] ?? options["latitudeColumn"] ??
    options["latitude_column"] ?? options["lonColumn"] ??
    options["lon_column"] ?? options["lonCol"] ?? options["lon_col"] ??
    options["longitudeColumn"] ?? options["longitude_column"];
  if (typeof optQualifiedCoordCol === "string" && optQualifiedCoordCol.includes(".")) {
    result["schema"] = result[primaryTableKey];
    delete result["table"];
    delete result["tableName"];
    delete result["vtable"];
    delete result["virtualTable"];
    delete result["target"];
  }
}

function mergeTrailingArrayOptions(
  result: Record<string, unknown>,
  options: Record<string, unknown>,
  mappedKeys: string[],
  posCount: number,
  methodName: string,
  scopedKey: string | undefined,
): void {
  resolveTrailingTableSchemaOverrides(
    result,
    options,
    mappedKeys,
    posCount,
    methodName,
    scopedKey,
  );
  preserveDirtyObjectKeys(options, result);
  const restOptions: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key) || FORBIDDEN_PROTOTYPE_KEYS.has(camelKey)) {
      continue;
    }
    const existing = Object.hasOwn(result, camelKey)
      ? result[camelKey]
      : undefined;
    const isExistingEmpty =
      existing === undefined ||
      existing === null ||
      (typeof existing === "string" && cleanIdentifierToken(existing) === "");
    const shouldInclude =
      !mappedKeys.includes(camelKey) ||
      (isExistingEmpty && value !== undefined && value !== null) ||
      (camelKey === "pattern" &&
        (value instanceof RegExp ||
          Object.prototype.toString.call(value) === "[object RegExp]"));
    if (!shouldInclude) continue;
    const existingRest = Object.hasOwn(restOptions, camelKey)
      ? restOptions[camelKey]
      : undefined;
    if (
      !Object.hasOwn(restOptions, camelKey) ||
      existingRest === undefined ||
      (existingRest === null && value !== null && value !== undefined) ||
      (key === camelKey && value !== null && value !== undefined)
    ) {
      restOptions[camelKey] = value;
    }
  }
  Object.assign(result, restOptions);
}

function shouldTreatObjectAsTrailingOptions(
  key: string | undefined,
  argRecord: Record<string, unknown>,
  args: unknown[],
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
): boolean {
  if (key === undefined || !OBJECT_PARAMS.has(key)) return true;
  return (
    shouldBreakSchemaGeoVectorObjectParam(key, argRecord, methodName, scopedKey, result) ||
    shouldBreakCoreJsonObjectParam(key, argRecord, methodName, scopedKey, result) ||
    shouldBreakConditionsOrParamsObjectParam(
      key,
      argRecord,
      args,
      methodName,
      scopedKey,
      groupName,
      result,
      getConditionOptionKeys,
    )
  );
}

export function normalizeArrayParamMapping(
  methodName: string,
  initialArgs: unknown[],
  groupName: string | undefined,
  scopedKey: string | undefined,
  paramMapping: string[],
  isListTables: boolean,
  isCreateIndex: boolean,
  isListViews: boolean,
  isListVirtualTables: boolean,
  preserveFilter: boolean,
): unknown {
  const result: Record<string, unknown> = {};
  const posState: PositionalNormalizationState = {
    args: initialArgs,
    effectiveParamMapping: paramMapping,
    result,
  };

  const earlyResult = runPositionalNormalizationPhases(
    posState, methodName, scopedKey, groupName,
    isListTables, isCreateIndex, isListViews, isListVirtualTables,
  );
  if (earlyResult !== undefined) return earlyResult;

  const { args, effectiveParamMapping } = posState;
  let posCount = 0;
  for (let i = 0; i < effectiveParamMapping.length && i < args.length; i++) {
    const key = effectiveParamMapping[i];
    const arg = args[i];
    if (i === args.length - 1) {
      const argRecord = extractTrailingOptionsRecord(arg);
      if (
        argRecord !== undefined &&
        shouldTreatObjectAsTrailingOptions(
          key, argRecord, args, methodName, scopedKey, groupName, result,
        )
      ) {
        break;
      }
    }
    if (key !== undefined) {
      assignMappedPositionalArg(result, effectiveParamMapping, key, arg);
      posCount++;
    }
  }

  if (args.length > posCount) {
    const lastArg = args[args.length - 1];
    const options = extractTrailingOptionsRecord(lastArg);
    if (options !== undefined) {
      mergeTrailingArrayOptions(
        result,
        options,
        effectiveParamMapping.slice(0, posCount),
        posCount,
        methodName,
        scopedKey,
      );
    } else if (
      lastArg !== undefined &&
      lastArg !== null &&
      (isDirtyMapContainer(lastArg) ||
        isDirtySetContainer(lastArg) ||
        (typeof lastArg === "object" &&
          !Array.isArray(lastArg) &&
          !isSetLikeValue(lastArg) &&
          !isMapLikeValue(lastArg) &&
          !isBinaryOrDateValue(lastArg) &&
          hasDirtyObjectContainer(lastArg)))
    ) {
      return lastArg;
    }
  }

  applyJsonDiffPostMappingPaths(methodName, scopedKey, result, groupName);
  if (!preserveFilter) applyConditionPolymorphism(result);
  applyMethodAliasDefaults(methodName, result);
  return result;
}
