/**
 * db-mcp - JSON Collection Positional Helpers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  combineJsonSchemaAndTable,
  hasJsonSchemaKeyInRecord,
  hasJsonTableKeyInRecord,
  isJsonMapLike,
  isJsonSetLike,
  mapToJsonRecord,
  pushJsonFallbackKey,
  stripJsonIdentifierQuotes,
  stripJsonOuterQuotes,
} from "./json-shared-helpers.js";

const COLLECTION_NON_INDEX_KEYS = [
  "tableName",
  "table_name",
  "table",
  "tbl",
  "collection",
  "collectionName",
  "collection_name",
  "idColumn",
  "id_column",
  "idCol",
  "id",
  "pk",
  "primaryKey",
  "primary_key",
  "dataColumn",
  "data_column",
  "dataCol",
  "data",
  "columnName",
  "column_name",
  "jsonColumn",
  "json_column",
  "col",
  "timestamps",
  "timestamp",
  "withTimestamps",
  "with_timestamps",
  "includeTimestamps",
  "include_timestamps",
  "indexes",
  "index",
  "paths",
  "indexPaths",
  "index_paths",
  "indexedPaths",
  "indexed_paths",
] as const;

const isSingleCollectionIndexObj = (obj: Record<string, unknown>): boolean =>
  ("path" in obj ||
    "jsonPath" in obj ||
    "field" in obj ||
    "expr" in obj ||
    "expression" in obj ||
    "column" in obj ||
    (Object.keys(obj).length > 0 &&
      Object.keys(obj).every((k) => k.trim().startsWith("$")))) &&
  !COLLECTION_NON_INDEX_KEYS.some((k) => k in obj);

const isOptionOrPathStr = (s: unknown): boolean => {
  if (typeof s !== "string") return true;
  const trimmed = s.trim();
  const clean = stripJsonIdentifierQuotes(trimmed).toLowerCase();
  return (
    clean === "true" ||
    clean === "false" ||
    clean === "1" ||
    clean === "0" ||
    clean === "yes" ||
    clean === "no" ||
    clean === "on" ||
    clean === "off" ||
    trimmed.startsWith("$") ||
    trimmed.startsWith("[") ||
    trimmed.startsWith("{")
  );
};

const canonicalizeCollectionSchemaTable = (args: unknown[]): unknown[] => {
  if (
    args.length < 2 ||
    typeof args[0] !== "string" ||
    typeof args[1] !== "string"
  ) {
    return args;
  }
  const cleanArg0 = stripJsonIdentifierQuotes(args[0]);
  const rawTbl = args[1].trim();
  const cleanArg1 = stripJsonIdentifierQuotes(rawTbl);
  const isSecondArgOption = isOptionOrPathStr(args[1]);
  const hasFourIdentifierStrings =
    args.length >= 4 &&
    !isOptionOrPathStr(args[2]) &&
    !isOptionOrPathStr(args[3]);
  const third = args[2];
  const hasTrailingIdColumnOption =
    args.length === 3 &&
    isRecord(third) &&
    !isSingleCollectionIndexObj(third) &&
    !hasJsonTableKeyInRecord(third, true) &&
    COLLECTION_NON_INDEX_KEYS.some((k) => k in third);

  if (
    (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
      ((hasFourIdentifierStrings || hasTrailingIdColumnOption) &&
        cleanArg0 !== "" &&
        !cleanArg0.includes("."))) &&
    cleanArg1 !== "" &&
    !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
    !isSecondArgOption
  ) {
    return [combineJsonSchemaAndTable(cleanArg0, rawTbl), ...args.slice(2)];
  }
  if (
    (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
      ((hasFourIdentifierStrings || hasTrailingIdColumnOption) &&
        cleanArg0.includes(".") &&
        !cleanArg1.includes(".") &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
    cleanArg0 !== "" &&
    !["main", "temp"].includes(cleanArg0.toLowerCase())
  ) {
    return [
      combineJsonSchemaAndTable(cleanArg1, args[0].trim()),
      ...args.slice(2),
    ];
  }
  return args;
};

const isCollectionBoolLike = (arg: unknown): boolean =>
  typeof arg === "boolean" ||
  arg === 1 ||
  arg === 0 ||
  arg === 1n ||
  arg === 0n ||
  (typeof arg === "string" &&
    ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
      stripJsonOuterQuotes(arg).toLowerCase(),
    ));

const isCollectionIndexCandidate = (arg: unknown): boolean => {
  if (Array.isArray(arg) || isJsonSetLike(arg)) return true;
  if (
    typeof arg === "string" &&
    (arg.trim().startsWith("$") ||
      arg.trim().startsWith("[") ||
      arg.trim().startsWith("{"))
  ) {
    return true;
  }
  if (isRecord(arg) && isSingleCollectionIndexObj(arg)) return true;
  return (
    isJsonMapLike(arg) && isSingleCollectionIndexObj(mapToJsonRecord(arg))
  );
};

export const normalizeCreateJsonCollectionPositionals = (
  initialArgs: unknown[],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  if (
    initialArgs.length === 2 &&
    typeof initialArgs[0] === "string" &&
    isRecord(initialArgs[1]) &&
    !isSingleCollectionIndexObj(initialArgs[1]) &&
    hasJsonTableKeyInRecord(initialArgs[1], true) &&
    !hasJsonSchemaKeyInRecord(initialArgs[1])
  ) {
    return { args: initialArgs, effectiveParamMapping: ["schema"] };
  }
  const args = canonicalizeCollectionSchemaTable(initialArgs);
  const dynamicMapping: string[] = ["tableName"];
  const stringKeys = ["idColumn", "dataColumn"] as const;
  const restKeys = ["idColumn", "dataColumn", "timestamps", "indexes"] as const;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (isCollectionBoolLike(arg) && !dynamicMapping.includes("timestamps")) {
      dynamicMapping.push("timestamps");
    } else if (
      isCollectionIndexCandidate(arg) &&
      !dynamicMapping.includes("indexes")
    ) {
      dynamicMapping.push("indexes");
    } else if (typeof arg === "string") {
      const nextStr = stringKeys.find((k) => !dynamicMapping.includes(k));
      if (nextStr !== undefined) {
        dynamicMapping.push(nextStr);
      } else if (!dynamicMapping.includes("indexes")) {
        dynamicMapping.push("indexes");
      }
    } else {
      pushJsonFallbackKey(dynamicMapping, restKeys);
    }
  }
  return { args, effectiveParamMapping: dynamicMapping };
};
