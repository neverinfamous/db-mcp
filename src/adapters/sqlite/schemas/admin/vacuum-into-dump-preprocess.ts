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
import {
  hasDirtyAdminValue,
  isDisallowedAdminPrimitive,
} from "./admin-input-guards.js";
import { moveCodeModeAliases } from "./backup-analyze-conflict-helpers.js";
import {
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  stripBlankAliasGroups,
  unwrapAdminPathQuotes,
  unwrapScalarFieldOrRejectObject,
} from "./backup-analyze-preprocess.js";
import { omitNullAndUndefinedKeys } from "./integrity-optimize-preprocess.js";
import {
  deduplicateMatchingCodeModeStringAliases,
  type PragmaAliasConflictGroup,
} from "./pragma-preprocess.js";
import {
  DUMP_PATH_ALIASES,
  OUTPUT_SCHEMA_ALIASES,
  VACUUM_INTO_PATH_ALIASES,
  hasSparseArrayHole,
  mergeVacuumDumpOptionRecords,
  normalizeVacuumIntoDumpObjectRecord,
  resolveVacuumDumpPositionalsAndOptions,
} from "./vacuum-into-dump-container.js";

export {
  DUMP_PATH_ALIASES,
  OUTPUT_SCHEMA_ALIASES,
  VACUUM_INTO_PATH_ALIASES,
};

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

const deduplicateMatchingCodeModePathAliases = (
  obj: Record<string, unknown>,
  pathAliases: readonly string[],
): void => {
  if (!Object.hasOwn(obj, "outputPath")) {
    return;
  }
  const canon = unwrapAdminPathQuotes(obj["outputPath"]);
  if (typeof canon !== "string" || canon.trim() === "") {
    return;
  }
  const trimmedCanon = canon.trim();
  for (const k of pathAliases) {
    if (!Object.hasOwn(obj, k)) {
      continue;
    }
    const aliasVal = unwrapAdminPathQuotes(obj[k]);
    if (typeof aliasVal === "string" && aliasVal.trim() === trimmedCanon) {
      Reflect.deleteProperty(obj, k);
    }
  }
};

type ClassifiedContainerItem =
  | { kind: "scalar"; value: unknown }
  | { kind: "record"; value: Record<string, unknown> }
  | { kind: "invalid" };

const classifyVacuumDumpContainerItem = (
  item: unknown,
): ClassifiedContainerItem => {
  if (typeof item !== "object" || item === null) {
    return { kind: "scalar", value: item };
  }
  if (isUnknownArray(item) || isSetValue(item)) {
    const isArr = isUnknownArray(item);
    if (
      hasExtraContainerProperties(item, isArr) ||
      (isArr && hasSparseArrayHole(item))
    ) {
      return { kind: "invalid" };
    }
    return { kind: "scalar", value: item };
  }
  if (isMapValue(item)) {
    const safeMap = extractSafeMapRecord(item);
    return typeof safeMap === "symbol"
      ? { kind: "invalid" }
      : { kind: "record", value: safeMap };
  }
  if (isPlainZeroArgObject(item)) {
    const safeObj = copySafePlainRecord(item);
    return typeof safeObj === "symbol"
      ? { kind: "invalid" }
      : { kind: "record", value: safeObj };
  }
  return { kind: "invalid" };
};

const unwrapVacuumDumpContainer = (
  rawVal: unknown,
  isDump: boolean,
): Record<string, unknown> | symbol => {
  if (isMapValue(rawVal)) {
    const mapRec = extractSafeMapRecord(rawVal);
    return typeof mapRec === "symbol"
      ? mapRec
      : normalizeVacuumIntoDumpObjectRecord(mapRec, isDump);
  }

  if (isUnknownArray(rawVal) || isSetValue(rawVal)) {
    const isArr = isUnknownArray(rawVal);
    if (
      hasExtraContainerProperties(rawVal, isArr) ||
      (isArr && hasSparseArrayHole(rawVal))
    ) {
      return INVALID_ADMIN_INPUT;
    }
    const items = isArr ? rawVal : Array.from(rawVal);
    if (
      items.length === 0 ||
      items.some((item) => item === null || item === undefined)
    ) {
      return INVALID_ADMIN_INPUT;
    }
    const records: Record<string, unknown>[] = [];
    const positionals: unknown[] = [];
    for (const item of items) {
      const classified = classifyVacuumDumpContainerItem(item);
      if (classified.kind === "invalid") {
        return INVALID_ADMIN_INPUT;
      }
      if (classified.kind === "record") {
        records.push(classified.value);
      } else {
        positionals.push(classified.value);
      }
    }
    const merged = mergeVacuumDumpOptionRecords(records, isDump, true);
    if (!merged.ok) {
      return INVALID_ADMIN_INPUT;
    }
    const resolved = resolveVacuumDumpPositionalsAndOptions(
      positionals,
      merged.record,
      isDump,
    );
    return resolved.ok ? resolved.record : INVALID_ADMIN_INPUT;
  }

  if (isPlainZeroArgObject(rawVal)) {
    const safeObj = copySafePlainRecord(rawVal);
    return typeof safeObj === "symbol"
      ? safeObj
      : normalizeVacuumIntoDumpObjectRecord(safeObj, isDump);
  }

  return INVALID_ADMIN_INPUT;
};

const preprocessOutputWithSchemaInput = (
  rawVal: unknown,
  isDump: boolean,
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

  const candidate = unwrapVacuumDumpContainer(rawVal, isDump);
  if (typeof candidate === "symbol" || !isRecord(candidate)) {
    return candidate;
  }

  const allPathKeys = ["outputPath", ...pathAliases];
  const allSchemaKeys = ["schema", ...schemaAliases];
  const clean = omitNullAndUndefinedKeys(candidate, [
    ...allPathKeys,
    ...allSchemaKeys,
  ]);
  if (!isRecord(clean)) {
    return clean;
  }

  const pre = stripBlankAliasGroups(clean, [allPathKeys, allSchemaKeys]);
  const aliasMap: Record<string, string> = {
    ...Object.fromEntries(pathAliases.map((k) => [k, "outputPath"])),
    ...Object.fromEntries(schemaAliases.map((k) => [k, "schema"])),
  };

  const resolved = moveCodeModeAliases(pre, aliasMap);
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
    false,
    VACUUM_INTO_PATH_ALIASES,
    OUTPUT_SCHEMA_ALIASES,
  );

/** Preprocess handler input for `sqlite_dump`. */
export const preprocessSqlDumpInput = (rawVal: unknown): unknown =>
  preprocessOutputWithSchemaInput(
    rawVal,
    true,
    DUMP_PATH_ALIASES,
    OUTPUT_SCHEMA_ALIASES,
  );
