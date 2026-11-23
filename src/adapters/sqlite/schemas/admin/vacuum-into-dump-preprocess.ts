/**
 * Dual-Schema Input Preprocessing & Normalization for VACUUM INTO and SQL Dump
 *
 * Isolates non-plain-object guards, container unwrapping, null/blank alias
 * pruning, and alias resolution so exported MCP registration schemas remain
 * pure `.strict()` `ZodObject` definitions while handler validation schemas
 * preserve positional/container/alias flexibility cleanly.
 */

import { z } from "zod";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  hasDirtyAdminValue,
  isDisallowedAdminPrimitive,
} from "./admin-input-guards.js";
import {
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isNonBlankAdminVal,
  isSetValue,
  isUnknownArray,
  stripBlankAliasGroups,
  unwrapAdminPathQuotes,
  unwrapAdminScalarItem,
  unwrapScalarFieldOrRejectObject,
} from "./backup-analyze-preprocess.js";
import { omitNullAndUndefinedKeys } from "./integrity-optimize-preprocess.js";
import {
  deduplicateMatchingCodeModeStringAliases,
  type PragmaAliasConflictGroup,
} from "./pragma-preprocess.js";

export const VACUUM_INTO_PATH_ALIASES = [
  "output_path",
  "targetPath",
  "target_path",
  "backupPath",
  "backup_path",
  "filePath",
  "file_path",
  "filepath",
  "path",
  "file",
  "destination",
  "dest",
] as const;

export const DUMP_PATH_ALIASES = [
  "output_path",
  "targetPath",
  "target_path",
  "backupPath",
  "backup_path",
  "dumpPath",
  "dump_path",
  "sqlPath",
  "sql_path",
  "exportPath",
  "export_path",
  "filePath",
  "file_path",
  "filepath",
  "path",
  "file",
  "destination",
  "dest",
] as const;

export const OUTPUT_SCHEMA_ALIASES = ["database", "alias", "db"] as const;

export const VACUUM_INTO_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "outputPath",
      aliasKeys: VACUUM_INTO_PATH_ALIASES,
      label: "outputPath",
    },
    {
      canonicalKey: "schema",
      aliasKeys: OUTPUT_SCHEMA_ALIASES,
      label: "schema",
    },
  ];

export const DUMP_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] = [
  {
    canonicalKey: "outputPath",
    aliasKeys: DUMP_PATH_ALIASES,
    label: "outputPath",
  },
  {
    canonicalKey: "schema",
    aliasKeys: OUTPUT_SCHEMA_ALIASES,
    label: "schema",
  },
];

/** Shared validated output file path field for `sqlite_vacuum_into` and `sqlite_dump`. */
export const adminOutputPathField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, true),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Output path cannot be empty")
    .max(1024, "Path exceeds maximum allowed length of 1024 characters"),
  "Invalid output path: expected a non-empty string",
);

type ContainerItem =
  | { kind: "scalar"; value: unknown }
  | { kind: "record"; value: Record<string, unknown> }
  | { kind: "invalid" };

const classifyContainerItem = (item: unknown): ContainerItem => {
  if (typeof item !== "object" || item === null) {
    return { kind: "scalar", value: item };
  }
  if (isUnknownArray(item) || isSetValue(item)) {
    return hasExtraContainerProperties(item, isUnknownArray(item))
      ? { kind: "invalid" }
      : { kind: "scalar", value: item };
  }
  if (isPlainZeroArgObject(item)) {
    const copied = copySafePlainRecord(item);
    return typeof copied === "symbol"
      ? { kind: "invalid" }
      : { kind: "record", value: copied };
  }
  return { kind: "invalid" };
};

const isSchemaLike = (s: string): boolean => {
  const u = String(unwrapAdminPathQuotes(s));
  return (
    u.length > 0 &&
    !u.includes("/") &&
    !u.includes("\\") &&
    !/\.(db|sqlite|sqlite3|sql)$/i.test(u)
  );
};

const isPathLike = (s: string, other?: string): boolean => {
  const u = String(unwrapAdminPathQuotes(s));
  const uOther =
    other !== undefined ? String(unwrapAdminPathQuotes(other)) : "";
  return (
    u.includes("/") ||
    u.includes("\\") ||
    /\.(db|sqlite|sqlite3|sql)$/i.test(u) ||
    (other !== undefined && !uOther.includes(".") && u.includes("."))
  );
};

const trimCodeModeScalar = (
  val: unknown,
  unwrapQuotes: boolean,
): string | undefined => {
  const unwrapped = unwrapQuotes
    ? unwrapAdminPathQuotes(val)
    : unwrapAdminScalarItem(val);
  return typeof unwrapped === "string" ? unwrapped.trim() : undefined;
};

const mergePositionalOptionValue = (
  record: Record<string, unknown>,
  canonicalKey: string,
  groupKeys: readonly string[],
  posValue: unknown,
  unwrapQuotes: boolean,
): Record<string, unknown> | symbol => {
  const normPos = trimCodeModeScalar(posValue, unwrapQuotes);
  for (const k of groupKeys) {
    const existing = record[k];
    if (existing === undefined || existing === null) {
      continue;
    }
    const rawExisting = unwrapAdminScalarItem(existing);
    if (typeof rawExisting === "string" && rawExisting.trim() === "") {
      continue;
    }
    const normExisting = trimCodeModeScalar(existing, unwrapQuotes);
    if (
      normExisting === undefined ||
      normPos === undefined ||
      normExisting !== normPos
    ) {
      return INVALID_ADMIN_INPUT;
    }
  }
  const next: Record<string, unknown> = { ...record };
  Object.defineProperty(next, canonicalKey, {
    value: posValue,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return next;
};

const deduplicateMatchingCodeModePathAliases = (
  obj: Record<string, unknown>,
  pathAliases: readonly string[],
): void => {
  const canon = unwrapAdminPathQuotes(obj["outputPath"]);
  if (typeof canon !== "string" || canon.trim() === "") {
    return;
  }
  const trimmedCanon = canon.trim();
  for (const k of pathAliases) {
    if (!(k in obj)) {
      continue;
    }
    const aliasVal = unwrapAdminPathQuotes(obj[k]);
    if (typeof aliasVal === "string" && aliasVal.trim() === trimmedCanon) {
      Reflect.deleteProperty(obj, k);
    }
  }
};

const unwrapListCandidate = (
  listVal: readonly unknown[],
  allPathKeys: readonly string[],
  allSchemaKeys: readonly string[],
): Record<string, unknown> | symbol => {
  if (listVal.length === 1) {
    const first = classifyContainerItem(listVal[0]);
    if (first.kind === "invalid") {
      return INVALID_ADMIN_INPUT;
    }
    return first.kind === "record" ? first.value : { outputPath: first.value };
  }

  if (listVal.length < 2 || listVal.length > 3) {
    return INVALID_ADMIN_INPUT;
  }

  const first = classifyContainerItem(listVal[0]);
  const second = classifyContainerItem(listVal[1]);
  if (first.kind === "invalid" || second.kind === "invalid") {
    return INVALID_ADMIN_INPUT;
  }

  if (listVal.length === 3) {
    const third = classifyContainerItem(listVal[2]);
    if (
      first.kind === "scalar" &&
      second.kind === "scalar" &&
      third.kind === "record" &&
      typeof first.value === "string" &&
      typeof second.value === "string" &&
      isSchemaLike(first.value) &&
      isPathLike(second.value, first.value)
    ) {
      const withSchema = mergePositionalOptionValue(
        third.value,
        "schema",
        allSchemaKeys,
        first.value,
        false,
      );
      if (typeof withSchema === "symbol") {
        return withSchema;
      }
      return mergePositionalOptionValue(
        withSchema,
        "outputPath",
        allPathKeys,
        second.value,
        true,
      );
    }
    return INVALID_ADMIN_INPUT;
  }

  if (first.kind === "scalar" && second.kind === "scalar") {
    if (
      typeof first.value === "string" &&
      typeof second.value === "string" &&
      isSchemaLike(first.value) &&
      isPathLike(second.value, first.value)
    ) {
      return { schema: first.value, outputPath: second.value };
    }
    return { outputPath: first.value, schema: second.value };
  }

  if (first.kind === "scalar" && second.kind === "record") {
    if (typeof first.value === "string") {
      const hasPath = allPathKeys.some((k) =>
        isNonBlankAdminVal(second.value[k]),
      );
      if (isSchemaLike(first.value) && hasPath) {
        return mergePositionalOptionValue(
          second.value,
          "schema",
          allSchemaKeys,
          first.value,
          false,
        );
      }
    }
    return mergePositionalOptionValue(
      second.value,
      "outputPath",
      allPathKeys,
      first.value,
      true,
    );
  }

  if (first.kind === "record" && second.kind === "scalar") {
    if (typeof second.value === "string") {
      const hasSchema = allSchemaKeys.some((k) =>
        isNonBlankAdminVal(first.value[k]),
      );
      const hasPath = allPathKeys.some((k) =>
        isNonBlankAdminVal(first.value[k]),
      );
      if (isPathLike(second.value) || (hasSchema && !hasPath)) {
        return mergePositionalOptionValue(
          first.value,
          "outputPath",
          allPathKeys,
          second.value,
          true,
        );
      }
    }
    return mergePositionalOptionValue(
      first.value,
      "schema",
      allSchemaKeys,
      second.value,
      false,
    );
  }

  return INVALID_ADMIN_INPUT;
};

const preprocessOutputWithSchemaInput = (
  rawVal: unknown,
  pathAliases: readonly string[],
  schemaAliases: readonly string[],
): unknown => {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
    return rawVal;
  }
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true)) {
    return INVALID_ADMIN_INPUT;
  }

  const allPathKeys = ["outputPath", ...pathAliases];
  const allSchemaKeys = ["schema", ...schemaAliases];

  let candidate: unknown;
  if (isMapValue(rawVal)) {
    candidate = extractSafeMapRecord(rawVal);
  } else if (isUnknownArray(rawVal) || isSetValue(rawVal)) {
    if (hasExtraContainerProperties(rawVal, isUnknownArray(rawVal))) {
      return INVALID_ADMIN_INPUT;
    }
    const rawList = isUnknownArray(rawVal) ? rawVal : Array.from(rawVal);
    const listVal = rawList.some((x) => x !== null && x !== undefined)
      ? rawList.filter((x) => x !== null && x !== undefined)
      : rawList;
    candidate = unwrapListCandidate(listVal, allPathKeys, allSchemaKeys);
  } else if (isPlainZeroArgObject(rawVal)) {
    candidate = copySafePlainRecord(rawVal);
  } else {
    return INVALID_ADMIN_INPUT;
  }

  if (typeof candidate === "symbol" || !isRecord(candidate)) {
    return candidate;
  }

  const clean = omitNullAndUndefinedKeys(candidate, [
    ...allPathKeys,
    ...allSchemaKeys,
  ]);
  if (!isRecord(clean)) {
    return clean;
  }

  const normalized: Record<string, unknown> = { ...clean };
  if (
    normalized["outputPath"] !== undefined &&
    !isNonBlankAdminVal(normalized["outputPath"]) &&
    pathAliases.some((k) => isNonBlankAdminVal(normalized[k]))
  ) {
    normalized["outputPath"] = "";
  }

  if (
    typeof normalized["schema"] === "string" &&
    !isNonBlankAdminVal(normalized["schema"]) &&
    schemaAliases.some((k) => isNonBlankAdminVal(normalized[k]))
  ) {
    normalized["schema"] = "";
  }

  const pre = stripBlankAliasGroups(normalized, [allPathKeys, allSchemaKeys]);
  const aliasMap: Record<string, string> = {
    ...Object.fromEntries(pathAliases.map((k) => [k, "outputPath"])),
    ...Object.fromEntries(schemaAliases.map((k) => [k, "schema"])),
  };

  const resolved = resolveAliasesMoved(pre, aliasMap);
  if (isRecord(resolved)) {
    deduplicateMatchingCodeModePathAliases(resolved, pathAliases);
    deduplicateMatchingCodeModeStringAliases(resolved, "schema", allSchemaKeys);
  }

  return resolved;
};

/** Preprocess handler input for `sqlite_vacuum_into`. */
export const preprocessVacuumIntoInput = (rawVal: unknown): unknown =>
  preprocessOutputWithSchemaInput(
    rawVal,
    VACUUM_INTO_PATH_ALIASES,
    OUTPUT_SCHEMA_ALIASES,
  );

/** Preprocess handler input for `sqlite_dump`. */
export const preprocessSqlDumpInput = (rawVal: unknown): unknown =>
  preprocessOutputWithSchemaInput(
    rawVal,
    DUMP_PATH_ALIASES,
    OUTPUT_SCHEMA_ALIASES,
  );
