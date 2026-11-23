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

const hasExplicitPathHint = (trimmed: string): boolean =>
  trimmed.includes("/") ||
  trimmed.includes("\\") ||
  trimmed.includes(":") ||
  /\.(db|sqlite|sqlite3|sql|csv|tsv)$/i.test(trimmed);

const isMainOrTempToken = (trimmed: string): boolean => {
  const lower = trimmed.toLowerCase();
  return lower === "main" || lower === "temp";
};

const isSchemaFirstPair = (firstVal: unknown, secondVal: unknown): boolean => {
  const s0 = extractVacuumDumpScalarString(firstVal, true);
  const s1 = extractVacuumDumpScalarString(secondVal, true);
  if (
    s0 === undefined ||
    s1 === undefined ||
    s0 === "" ||
    hasExplicitPathHint(s0)
  ) {
    return false;
  }
  if (hasExplicitPathHint(s1)) {
    return true;
  }
  return isMainOrTempToken(s0) && !isMainOrTempToken(s1);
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
    } else if (!nextSkip && !Object.is(existing, value)) {
      defineSafeVacuumDumpProp(normalized, rawKey, value);
    }
  }

  return normalized;
};

const valuesEqualForVacuumDumpKey = (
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

/** Merge clean vacuum_into/dump option records and reject conflicting non-nullish overrides. */
export const mergeVacuumDumpOptionRecords = (
  records: readonly Record<string, unknown>[],
  isDump: boolean,
  stripUnquotedBlanks: boolean,
): VacuumDumpMergeResult => {
  const pathKeysSet = isDump ? DUMP_PATH_KEYS_SET : VACUUM_INTO_PATH_KEYS_SET;
  const merged: Record<string, unknown> = {};

  for (const rec of records) {
    if (hasForbiddenAdminOwnKeys(rec)) {
      return { ok: false, error: "Invalid options object" };
    }
    const normalized = normalizeVacuumIntoDumpObjectRecord(rec, isDump);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) continue;
      const existing = Object.hasOwn(merged, k) ? merged[k] : undefined;
      if (existing === undefined || existing === null) {
        defineSafeVacuumDumpProp(merged, k, v);
        continue;
      }
      if (v === null) continue;
      if (stripUnquotedBlanks && isSnakeKeySkippable(k, v, pathKeysSet)) {
        continue;
      }
      if (stripUnquotedBlanks && isSnakeKeySkippable(k, existing, pathKeysSet)) {
        defineSafeVacuumDumpProp(merged, k, v);
        continue;
      }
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

const checkPositionalGroupConflict = (
  posVal: unknown,
  opts: Record<string, unknown>,
  keysSet: ReadonlySet<string>,
  label: "outputPath" | "schema",
  pathKeysSet: ReadonlySet<string>,
): string | undefined => {
  if (posVal === undefined || posVal === null) {
    return undefined;
  }
  const groupKey = label === "outputPath" ? "outputPath" : "schema";
  for (const [k, optVal] of Object.entries(opts)) {
    if (!keysSet.has(k) || optVal === undefined || optVal === null) {
      continue;
    }
    if (!valuesEqualForVacuumDumpKey(groupKey, posVal, optVal, pathKeysSet)) {
      return `Conflicting positional and options '${label}' values: specify only one ${label} or ensure they match`;
    }
  }
  return undefined;
};

type PositionalRoleSelection =
  | { ok: true; posOutputPath?: unknown; posSchema?: unknown }
  | { ok: false; error: string };

const selectTwoPositionalRoles = (
  p0: unknown,
  p1: unknown,
): PositionalRoleSelection => {
  const s0 = extractVacuumDumpScalarString(p0, true);
  const s1 = extractVacuumDumpScalarString(p1, true);
  if (
    s0 !== undefined &&
    s1 !== undefined &&
    hasExplicitPathHint(s0) &&
    hasExplicitPathHint(s1)
  ) {
    return {
      ok: false,
      error:
        "Conflicting positional 'outputPath' values: specify only one outputPath",
    };
  }
  return isSchemaFirstPair(p0, p1)
    ? { ok: true, posSchema: p0, posOutputPath: p1 }
    : { ok: true, posOutputPath: p0, posSchema: p1 };
};

const pickVacuumDumpPositionalRoles = (
  positionals: readonly unknown[],
  opts: Record<string, unknown>,
  pathKeysSet: ReadonlySet<string>,
): PositionalRoleSelection => {
  if (positionals.length === 0) {
    return { ok: true };
  }
  if (positionals.length === 1) {
    const p0 = positionals[0];
    const s0 = extractVacuumDumpScalarString(p0, true);
    const hasOptsPath = hasAnyPopulatedVacuumDumpKey(opts, pathKeysSet);
    if (s0 !== undefined && s0 !== "" && !hasExplicitPathHint(s0) && hasOptsPath) {
      return { ok: true, posSchema: p0 };
    }
    return { ok: true, posOutputPath: p0 };
  }
  if (positionals.length === 2) {
    return selectTwoPositionalRoles(positionals[0], positionals[1]);
  }
  return {
    ok: false,
    error:
      "Too many positional arguments: expected at most 2 arguments (outputPath, schema)",
  };
};

/**
 * Resolve 0–2 positional arguments paired with merged options records for
 * `vacuumInto`/`compact` and `dump`/`sqlDump`/`exportSql`/`exportDump`.
 */
export const resolveVacuumDumpPositionalsAndOptions = (
  positionals: readonly unknown[],
  opts: Record<string, unknown>,
  isDump: boolean,
): VacuumDumpMergeResult => {
  const pathKeysSet = isDump ? DUMP_PATH_KEYS_SET : VACUUM_INTO_PATH_KEYS_SET;
  const roles = pickVacuumDumpPositionalRoles(positionals, opts, pathKeysSet);
  if (!roles.ok) {
    return roles;
  }

  const pathConflict = checkPositionalGroupConflict(
    roles.posOutputPath,
    opts,
    pathKeysSet,
    "outputPath",
    pathKeysSet,
  );
  if (pathConflict !== undefined) {
    return { ok: false, error: pathConflict };
  }

  const schemaConflict = checkPositionalGroupConflict(
    roles.posSchema,
    opts,
    OUTPUT_SCHEMA_KEYS_SET,
    "schema",
    pathKeysSet,
  );
  if (schemaConflict !== undefined) {
    return { ok: false, error: schemaConflict };
  }

  const resolved: Record<string, unknown> = { ...opts };
  if (roles.posOutputPath !== undefined) {
    defineSafeVacuumDumpProp(resolved, "outputPath", roles.posOutputPath);
  }
  if (roles.posSchema !== undefined) {
    defineSafeVacuumDumpProp(resolved, "schema", roles.posSchema);
  }
  return { ok: true, record: resolved };
};
