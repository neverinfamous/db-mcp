/**
 * Shared Container, Snake-Case, Blank-Fallback & Conflict Helpers
 * for `sqlite_vacuum_into` and `sqlite_dump`.
 *
 * Used by both `vacuum-into-dump-preprocess.ts` (Zod schemas) and
 * `src/codemode/normalization/groups/admin/vacuum-into-dump-helpers.ts`
 * so quoted-empty canonical preservation, key-order `snake_case` collision
 * retention, dirty/sparse container guards, and positional-vs-options
 * conflict checks share a single authoritative contract without importing Zod.
 */

import { hasForbiddenAdminOwnKeys } from "./admin-input-guards.js";
import {
  unwrapAdminPathQuotes,
  unwrapAdminScalarItem,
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

export const VACUUM_INTO_ALL_PATH_KEYS = [
  "outputPath",
  ...VACUUM_INTO_PATH_ALIASES,
] as const;

export const DUMP_ALL_PATH_KEYS = ["outputPath", ...DUMP_PATH_ALIASES] as const;

export const OUTPUT_ALL_SCHEMA_KEYS = [
  "schema",
  ...OUTPUT_SCHEMA_ALIASES,
] as const;

export const VACUUM_INTO_PATH_KEYS_SET: ReadonlySet<string> = new Set(
  VACUUM_INTO_ALL_PATH_KEYS,
);

export const DUMP_PATH_KEYS_SET: ReadonlySet<string> = new Set(
  DUMP_ALL_PATH_KEYS,
);

export const OUTPUT_SCHEMA_KEYS_SET: ReadonlySet<string> = new Set(
  OUTPUT_ALL_SCHEMA_KEYS,
);

const FORBIDDEN_RECORD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export const defineSafeVacuumDumpProp = (
  obj: Record<string, unknown>,
  key: string,
  value: unknown,
): void => {
  Object.defineProperty(obj, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
};

export const hasSparseArrayHole = (arr: readonly unknown[]): boolean => {
  for (let i = 0; i < arr.length; i++) {
    if (!(i in arr)) {
      return true;
    }
  }
  return false;
};

/** True only for unquoted blank strings (`""` / `"   "`), never `'""'`/`"''"`/`"[]"`/`[]`/`{}`. */
export const isUnquotedBlankAliasScalar = (val: unknown): boolean => {
  const u = unwrapAdminScalarItem(val);
  return typeof u === "string" && u.trim() === "";
};

export const extractVacuumDumpScalarString = (
  val: unknown,
  unwrapQuotes: boolean,
): string | undefined => {
  const u = unwrapQuotes
    ? unwrapAdminPathQuotes(val)
    : unwrapAdminScalarItem(val);
  return typeof u === "string" ? u.trim() : undefined;
};

export const hasAnyPopulatedVacuumDumpKey = (
  rec: Record<string, unknown>,
  keysSet: ReadonlySet<string>,
): boolean => {
  for (const [k, v] of Object.entries(rec)) {
    if (!keysSet.has(k) || v === undefined || v === null) {
      continue;
    }
    if (!isUnquotedBlankAliasScalar(v)) {
      return true;
    }
  }
  return false;
};

const isSnakeKeySkippable = (
  camelKey: string,
  value: unknown,
  pathKeysSet: ReadonlySet<string>,
): boolean => {
  if (value === undefined || value === null) {
    return true;
  }
  if (pathKeysSet.has(camelKey) || OUTPUT_SCHEMA_KEYS_SET.has(camelKey)) {
    return isUnquotedBlankAliasScalar(value);
  }
  return false;
};

/**
 * Normalize `snake_case` keys in a clean plain vacuum_into/dump record in
 * key-order-independent fashion while retaining conflicting `snake_case` vs
 * `camelCase` entries and preserving canonical `'""'` / `"''"` / `"[]"` / `[]` / `{}`.
 */
export const normalizeVacuumIntoDumpObjectRecord = (
  arg: Record<string, unknown>,
  isDump: boolean,
): Record<string, unknown> => {
  const pathKeysSet = isDump ? DUMP_PATH_KEYS_SET : VACUUM_INTO_PATH_KEYS_SET;
  const normalized: Record<string, unknown> = {};
  const snakeEntries: [string, string, unknown][] = [];

  for (const [key, value] of Object.entries(arg)) {
    if (FORBIDDEN_RECORD_KEYS.has(key)) {
      continue;
    }
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (FORBIDDEN_RECORD_KEYS.has(camelKey)) {
      continue;
    }
    if (key === camelKey) {
      defineSafeVacuumDumpProp(normalized, key, value);
    } else {
      snakeEntries.push([key, camelKey, value]);
    }
  }

  for (const [rawKey, camelKey, value] of snakeEntries) {
    const hasExisting = Object.hasOwn(normalized, camelKey);
    const existing = hasExisting ? normalized[camelKey] : undefined;
    const nextSkip = isSnakeKeySkippable(camelKey, value, pathKeysSet);
    const existingSkip = isSnakeKeySkippable(camelKey, existing, pathKeysSet);
    if (!hasExisting || existing === undefined) {
      defineSafeVacuumDumpProp(normalized, camelKey, value);
    } else if (existingSkip && !nextSkip) {
      defineSafeVacuumDumpProp(normalized, camelKey, value);
    } else if (existing === null && nextSkip && typeof value === "string") {
      defineSafeVacuumDumpProp(normalized, camelKey, value);
    } else if (!nextSkip && !Object.is(existing, value)) {
      defineSafeVacuumDumpProp(normalized, rawKey, value);
    }
  }

  return normalized;
};

export const valuesEqualForVacuumDumpKey = (
  key: string,
  a: unknown,
  b: unknown,
  pathKeysSet: ReadonlySet<string>,
): boolean => {
  const ua = unwrapAdminScalarItem(a);
  const ub = unwrapAdminScalarItem(b);
  if (Object.is(ua, ub)) {
    return true;
  }
  if (typeof ua !== "string" || typeof ub !== "string") {
    return false;
  }
  if (pathKeysSet.has(key)) {
    const na = unwrapAdminPathQuotes(ua);
    const nb = unwrapAdminPathQuotes(ub);
    if (typeof na !== "string" || typeof nb !== "string") {
      return false;
    }
    const ta = na.trim();
    const tb = nb.trim();
    return ta !== "" && tb !== "" && ta === tb;
  }
  const ta = ua.trim();
  const tb = ub.trim();
  return ta !== "" && tb !== "" && ta === tb;
};

export type VacuumDumpMergeResult =
  | { ok: true; record: Record<string, unknown> }
  | { ok: false; error: string };

const pruneSingleRecordGroupBlanks = (
  rec: Record<string, unknown>,
  keysSet: ReadonlySet<string>,
): void => {
  const hasNonBlank = hasAnyPopulatedVacuumDumpKey(rec, keysSet);
  if (!hasNonBlank) {
    return;
  }
  for (const k of Object.keys(rec)) {
    if (!keysSet.has(k)) {
      continue;
    }
    const v = rec[k];
    if (v === undefined || v === null || isUnquotedBlankAliasScalar(v)) {
      Reflect.deleteProperty(rec, k);
    }
  }
};

const checkMultiRecordGroupEntry = (
  k: string,
  v: unknown,
  pathKeysSet: ReadonlySet<string>,
  groupSeen: Map<"outputPath" | "schema", unknown>,
): string | undefined => {
  const groupLabel: "outputPath" | "schema" | undefined = pathKeysSet.has(k)
    ? "outputPath"
    : OUTPUT_SCHEMA_KEYS_SET.has(k)
      ? "schema"
      : undefined;
  if (groupLabel === undefined) {
    return undefined;
  }
  if (isUnquotedBlankAliasScalar(v)) {
    return `Conflicting options '${k}' values: blank override is not permitted across multiple options objects`;
  }
  if (groupSeen.has(groupLabel)) {
    if (
      !valuesEqualForVacuumDumpKey(
        groupLabel,
        groupSeen.get(groupLabel),
        v,
        pathKeysSet,
      )
    ) {
      return `Conflicting options '${groupLabel}' values: specify only one ${groupLabel} or ensure they match`;
    }
  } else {
    groupSeen.set(groupLabel, v);
  }
  return undefined;
};

/** Merge clean vacuum_into/dump option records and reject conflicting/blank multi-record overrides. */
export const mergeVacuumDumpOptionRecords = (
  records: readonly Record<string, unknown>[],
  isDump: boolean,
  stripUnquotedBlanks: boolean,
): VacuumDumpMergeResult => {
  const pathKeysSet = isDump ? DUMP_PATH_KEYS_SET : VACUUM_INTO_PATH_KEYS_SET;
  const merged: Record<string, unknown> = {};
  const isMulti = records.length > 1;
  const groupSeen = new Map<"outputPath" | "schema", unknown>();

  for (const rec of records) {
    if (hasForbiddenAdminOwnKeys(rec)) {
      return { ok: false, error: "Invalid options object" };
    }
    const normalized = normalizeVacuumIntoDumpObjectRecord(rec, isDump);
    if (isMulti && stripUnquotedBlanks) {
      pruneSingleRecordGroupBlanks(normalized, pathKeysSet);
      pruneSingleRecordGroupBlanks(normalized, OUTPUT_SCHEMA_KEYS_SET);
    }
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) continue;
      if (isMulti && v !== null) {
        const multiErr = checkMultiRecordGroupEntry(
          k,
          v,
          pathKeysSet,
          groupSeen,
        );
        if (multiErr !== undefined) {
          return { ok: false, error: multiErr };
        }
      }
      const existing = Object.hasOwn(merged, k) ? merged[k] : undefined;
      if (existing === undefined || existing === null) {
        defineSafeVacuumDumpProp(merged, k, v);
        continue;
      }
      if (v === null) continue;
      if (!valuesEqualForVacuumDumpKey(k, existing, v, pathKeysSet)) {
        return {
          ok: false,
          error: `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
        };
      }
    }
  }

  return { ok: true, record: merged };
};

