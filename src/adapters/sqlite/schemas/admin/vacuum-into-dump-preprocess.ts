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
import { resolveAliasesMoved } from "../../types.js";
import { hasDirtyAdminValue } from "./admin-input-guards.js";
import {
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isNonBlankAdminVal,
  isSetValue,
  isUnknownArray,
  stripNullAliasFields,
  unwrapAdminPathQuotes,
  unwrapScalarFieldOrRejectObject,
} from "./backup-analyze-preprocess.js";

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

/** Shared validated output file path field for `sqlite_vacuum_into` and `sqlite_dump`. */
export const adminOutputPathField = z.preprocess(
  (val) => unwrapScalarFieldOrRejectObject(val, true),
  z
    .string()
    .trim()
    .min(1, "Output path cannot be empty")
    .max(1024, "Path exceeds maximum allowed length of 1024 characters"),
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
      return { schema: first.value, outputPath: second.value, ...third.value };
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
      const hasSchema = allSchemaKeys.some((k) =>
        isNonBlankAdminVal(second.value[k]),
      );
      const hasPath = allPathKeys.some((k) =>
        isNonBlankAdminVal(second.value[k]),
      );
      if (isSchemaLike(first.value) && !hasSchema && hasPath) {
        return { schema: first.value, ...second.value };
      }
    }
    return { outputPath: first.value, ...second.value };
  }

  if (first.kind === "record" && second.kind === "scalar") {
    if (typeof second.value === "string") {
      const hasSchema = allSchemaKeys.some((k) =>
        isNonBlankAdminVal(first.value[k]),
      );
      return hasSchema || isPathLike(second.value)
        ? { ...first.value, outputPath: second.value }
        : { ...first.value, schema: second.value };
    }
    return { ...first.value, schema: second.value };
  }

  return INVALID_ADMIN_INPUT;
};

const preprocessOutputWithSchemaInput = (
  rawVal: unknown,
  pathAliases: readonly string[],
  schemaAliases: readonly string[],
): unknown => {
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

  const normalized: Record<string, unknown> = { ...candidate };
  if (
    (normalized["outputPath"] === null ||
      normalized["outputPath"] === undefined) &&
    pathAliases.some(
      (k) => normalized[k] !== null && normalized[k] !== undefined,
    )
  ) {
    Reflect.deleteProperty(normalized, "outputPath");
  }

  if (
    typeof normalized["schema"] === "string" &&
    !isNonBlankAdminVal(normalized["schema"]) &&
    schemaAliases.some((k) => isNonBlankAdminVal(normalized[k]))
  ) {
    normalized["schema"] = "";
  }

  const aliasMap: Record<string, string> = {
    ...Object.fromEntries(pathAliases.map((k) => [k, "outputPath"])),
    ...Object.fromEntries(schemaAliases.map((k) => [k, "schema"])),
  };

  const resolved = stripNullAliasFields(
    resolveAliasesMoved(normalized, aliasMap),
    pathAliases,
    "outputPath",
  );
  if (!isRecord(resolved)) {
    return resolved;
  }

  const stripped = stripNullAliasFields(resolved, schemaAliases, "schema");
  if (!isRecord(stripped)) {
    return stripped;
  }

  if (stripped["schema"] === null || stripped["schema"] === undefined) {
    const cleaned = { ...stripped };
    Reflect.deleteProperty(cleaned, "schema");
    return cleaned;
  }

  return stripped;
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
