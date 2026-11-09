/**
 * db-mcp - Array Parameter Mapping & Trailing Options Disambiguation
 *
 * Runs the positional phase pipeline, disambiguates trailing options objects
 * from positional object parameters, merges trailing options, and applies
 * condition polymorphism and method alias defaults.
 */

import type { PositionalNormalizationState } from "../types.js";
import {
  applyConditionPolymorphism,
  applyMethodAliasDefaults,
  isBinaryOrDateValue,
} from "../primitives.js";
import { getConditionOptionKeys } from "../condition-options/index.js";
import { applyJsonDiffPostMappingPaths } from "../groups/json/diff.js";
import { runPositionalNormalizationPhases } from "./phases.js";
import { shouldBreakSchemaGeoVectorObjectParam } from "./object-param-schema-geo-vector.js";
import { shouldBreakCoreJsonObjectParam } from "./object-param-core-json.js";
import { shouldBreakConditionsOrParamsObjectParam } from "./object-param-conditions-params.js";

const OBJECT_PARAMS = new Set([
  "data",
  "rows",
  "value",
  "sets",
  "otherColumns",
  "mergeData",
  "metadata",
  "json",
  "filterPaths",
  "parameters",
  "params",
  "additionalData",
  "additionalColumns",
  "conditions",
  "baseline",
  "target",
  "indexes",
  "geometry1",
  "geometry2",
  "defaultValue",
]);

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
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const posState: PositionalNormalizationState = {
    args: initialArgs,
    effectiveParamMapping: paramMapping,
    result,
  };

  const earlyResult = runPositionalNormalizationPhases(
    posState,
    methodName,
    scopedKey,
    groupName,
    isListTables,
    isCreateIndex,
    isListViews,
    isListVirtualTables,
  );
  if (earlyResult !== undefined) {
    return earlyResult;
  }

  const { args, effectiveParamMapping } = posState;

  let posCount = 0;
  for (let i = 0; i < effectiveParamMapping.length && i < args.length; i++) {
    const key = effectiveParamMapping[i];
    const arg = args[i];

    const isMapArg =
      arg instanceof Map ||
      Object.prototype.toString.call(arg) === "[object Map]";

    // Check if this argument is the last one and is a plain object or Map
    if (
      i === args.length - 1 &&
      typeof arg === "object" &&
      arg !== null &&
      !Array.isArray(arg) &&
      !(
        arg instanceof Set ||
        Object.prototype.toString.call(arg) === "[object Set]"
      ) &&
      !ArrayBuffer.isView(arg) &&
      (!isBinaryOrDateValue(arg) || isMapArg)
    ) {
      // If the expected parameter is not typically an object, treat this as the options object
      if (key === undefined || !OBJECT_PARAMS.has(key)) {
        break; // Stop positional mapping, handle as options
      }
      const argRecord = isMapArg
        ? (Object.fromEntries(
            (arg as Map<unknown, unknown>).entries(),
          ) as Record<string, unknown>)
        : (arg as Record<string, unknown>);
      if (
        shouldBreakSchemaGeoVectorObjectParam(
          key,
          argRecord,
          methodName,
          scopedKey,
          result,
        ) ||
        shouldBreakCoreJsonObjectParam(
          key,
          argRecord,
          methodName,
          scopedKey,
          result,
        ) ||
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
      ) {
        break;
      }
    }

    if (key !== undefined) {
      if (
        (key === "paths" || key === "selectPaths") &&
        typeof arg === "string" &&
        effectiveParamMapping.filter((k) => k === key).length > 1
      ) {
        if (Array.isArray(result[key])) {
          (result[key] as unknown[]).push(arg);
        } else {
          result[key] = [arg];
        }
      } else if (
        key === "ids" &&
        effectiveParamMapping.filter((k) => k === "ids").length > 1
      ) {
        const expandIdsArg = (v: unknown): unknown[] => {
          if (Array.isArray(v)) {
            return (v as unknown[]).flatMap(expandIdsArg);
          }
          if (
            v instanceof Set ||
            Object.prototype.toString.call(v) === "[object Set]"
          ) {
            return Array.from(v as Iterable<unknown>).flatMap(expandIdsArg);
          }
          if (
            ArrayBuffer.isView(v) &&
            !(v instanceof DataView) &&
            !(typeof Buffer !== "undefined" && Buffer.isBuffer(v))
          ) {
            return Array.from(v as unknown as ArrayLike<unknown>);
          }
          return [v];
        };
        if (Array.isArray(result["ids"])) {
          result["ids"].push(...expandIdsArg(arg));
        } else {
          result["ids"] = expandIdsArg(arg);
        }
      } else {
        result[key] = arg;
      }
      posCount++;
    }
  }

  // Merge trailing options object
  if (args.length > posCount) {
    const lastArg = args[args.length - 1];
    if (
      typeof lastArg === "object" &&
      lastArg !== null &&
      !Array.isArray(lastArg) &&
      !(
        lastArg instanceof Set ||
        Object.prototype.toString.call(lastArg) === "[object Set]"
      ) &&
      !ArrayBuffer.isView(lastArg) &&
      (!isBinaryOrDateValue(lastArg) ||
        lastArg instanceof Map ||
        Object.prototype.toString.call(lastArg) === "[object Map]")
    ) {
      const options: Record<string, unknown> =
        lastArg instanceof Map ||
        Object.prototype.toString.call(lastArg) === "[object Map]"
          ? (Object.fromEntries(
              (lastArg as Map<unknown, unknown>).entries(),
            ) as Record<string, unknown>)
          : { ...(lastArg as Record<string, unknown>) };
      const restOptions: Record<string, unknown> = {};
      const mappedKeys = effectiveParamMapping.slice(0, posCount);
      const primaryTableKey =
        mappedKeys[0] === "table" || mappedKeys[0] === "tableName"
          ? mappedKeys[0]
          : undefined;
      const isUnsetSchemaOpt = (v: unknown): boolean =>
        v === undefined ||
        v === null ||
        (typeof v === "string" && v.trim() === "");
      if (
        posCount >= 1 &&
        primaryTableKey !== undefined &&
        typeof result[primaryTableKey] === "string" &&
        result["schema"] === undefined &&
        isUnsetSchemaOpt(options["schema"]) &&
        isUnsetSchemaOpt(options["database"]) &&
        isUnsetSchemaOpt(options["db"]) &&
        isUnsetSchemaOpt(options["alias"])
      ) {
        const optTableVal =
          options["table"] ??
          options["tableName"] ??
          options["table_name"] ??
          options["tbl"] ??
          options["vtable"] ??
          options["virtualTable"] ??
          options["virtual_table"] ??
          options["target"] ??
          options["collection"] ??
          options["collectionName"] ??
          options["collection_name"] ??
          (Object.keys(options).length > 1 &&
          methodName !== "createTrigger" &&
          scopedKey !== "schema.createTrigger"
            ? options["name"]
            : undefined);
        if (typeof optTableVal === "string" && optTableVal.trim() !== "") {
          const cleanPosTbl = result[primaryTableKey]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          const cleanOptTbl = optTableVal
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          if (
            cleanPosTbl !== "" &&
            cleanOptTbl !== "" &&
            cleanPosTbl.toLowerCase() !== cleanOptTbl.toLowerCase()
          ) {
            if (
              cleanPosTbl
                .toLowerCase()
                .endsWith(`.${cleanOptTbl.toLowerCase()}`)
            ) {
              delete options["table"];
              delete options["tableName"];
              delete options["table_name"];
              delete options["tbl"];
              delete options["vtable"];
              delete options["virtualTable"];
              delete options["virtual_table"];
              delete options["target"];
              delete options["collection"];
              delete options["collectionName"];
              delete options["collection_name"];
            } else if (
              cleanOptTbl
                .toLowerCase()
                .endsWith(`.${cleanPosTbl.toLowerCase()}`)
            ) {
              result[primaryTableKey] = optTableVal;
              delete options["table"];
              delete options["tableName"];
              delete options["table_name"];
              delete options["tbl"];
              delete options["vtable"];
              delete options["virtualTable"];
              delete options["virtual_table"];
              delete options["target"];
              delete options["collection"];
              delete options["collectionName"];
              delete options["collection_name"];
            } else {
              result["schema"] = result[primaryTableKey];
              result[primaryTableKey] = optTableVal;
              delete options["table"];
              delete options["tableName"];
              delete options["table_name"];
              delete options["tbl"];
              delete options["vtable"];
              delete options["virtualTable"];
              delete options["virtual_table"];
              delete options["target"];
              delete options["collection"];
              delete options["collectionName"];
              delete options["collection_name"];
            }
          }
        } else if (posCount === 1) {
          const cleanPosTbl = result[primaryTableKey]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          const optQualifiedCoordCol =
            options["latColumn"] ??
            options["lat_column"] ??
            options["latCol"] ??
            options["lat_col"] ??
            options["latitudeColumn"] ??
            options["latitude_column"] ??
            options["lonColumn"] ??
            options["lon_column"] ??
            options["lonCol"] ??
            options["lon_col"] ??
            options["longitudeColumn"] ??
            options["longitude_column"];
          if (
            /^(?:main|temp)$/i.test(cleanPosTbl) &&
            typeof optQualifiedCoordCol === "string" &&
            optQualifiedCoordCol.includes(".")
          ) {
            result["schema"] = result[primaryTableKey];
            delete result["table"];
            delete result["tableName"];
            delete result["vtable"];
            delete result["virtualTable"];
            delete result["target"];
          }
        }
      }
      for (const [key, value] of Object.entries(options)) {
        const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
          letter.toUpperCase(),
        );
        if (
          !mappedKeys.includes(camelKey) ||
          ((result[camelKey] === undefined ||
            result[camelKey] === null ||
            (typeof result[camelKey] === "string" &&
              result[camelKey]
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim() === "")) &&
            value !== undefined &&
            value !== null) ||
          (camelKey === "pattern" &&
            (value instanceof RegExp ||
              Object.prototype.toString.call(value) === "[object RegExp]"))
        ) {
          if (
            restOptions[camelKey] === undefined ||
            (restOptions[camelKey] === null &&
              value !== null &&
              value !== undefined) ||
            (key === camelKey && value !== null && value !== undefined)
          ) {
            restOptions[camelKey] = value;
          }
        }
      }
      Object.assign(result, restOptions);
    }
  }

  applyJsonDiffPostMappingPaths(methodName, scopedKey, result, groupName);

  // Handle polymorphism for conditions vs whereClause
  if (!preserveFilter) {
    applyConditionPolymorphism(result);
  }
  applyMethodAliasDefaults(methodName, result);

  return result;
}
