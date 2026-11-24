/**
 * Shared Container, Snake-Case, Blank-Fallback & Conflict Helpers
 * for `sqlite_attach_database` and `sqlite_detach_database`.
 *
 * Used by both `attach-detach-preprocess.ts` (Zod schemas) and
 * `src/codemode/normalization/groups/admin/attach-detach-helpers.ts`
 * so quoted-empty canonical preservation, key-order `snake_case` collision
 * retention, dirty/sparse container guards, and positional-vs-options
 * conflict checks share a single authoritative contract.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { hasForbiddenAdminOwnKeys } from "./admin-input-guards.js";
import {
  INVALID_ADMIN_INPUT,
  unwrapAdminPathQuotes,
  unwrapAdminScalarItem,
} from "./backup-analyze-preprocess.js";

export const ATTACH_PATH_ALIASES = [
  "filePath",
  "file_path",
  "path",
  "file",
  "targetPath",
  "target_path",
  "sourcePath",
  "source_path",
] as const;

export const ATTACH_SCHEMA_ALIASES = [
  "schema",
  "database",
  "db",
  "name",
  "target",
] as const;

export const ATTACH_ALL_PATH_KEYS = [
  "filepath",
  ...ATTACH_PATH_ALIASES,
] as const;

export const ATTACH_ALL_SCHEMA_KEYS = [
  "alias",
  ...ATTACH_SCHEMA_ALIASES,
] as const;

export const ATTACH_ALL_KNOWN_KEYS = [
  ...ATTACH_ALL_PATH_KEYS,
  ...ATTACH_ALL_SCHEMA_KEYS,
] as const;

export const ATTACH_PATH_KEYS_SET = new Set<string>(ATTACH_ALL_PATH_KEYS);
export const ATTACH_SCHEMA_KEYS_SET = new Set<string>(ATTACH_ALL_SCHEMA_KEYS);

export const ATTACH_STRING_CAMEL_KEYS = new Set<string>([
  "filepath",
  "filePath",
  "path",
  "file",
  "targetPath",
  "sourcePath",
  "alias",
  ...ATTACH_SCHEMA_ALIASES,
]);

export const ATTACH_ALIAS_MAP: Record<string, string> = {
  ...Object.fromEntries(ATTACH_PATH_ALIASES.map((k) => [k, "filepath"])),
  ...Object.fromEntries(ATTACH_SCHEMA_ALIASES.map((k) => [k, "alias"])),
};

export const DETACH_ALIAS_MAP: Record<string, string> = Object.fromEntries(
  ATTACH_SCHEMA_ALIASES.map((k) => [k, "alias"]),
);

const FORBIDDEN_RECORD_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export const defineSafeProp = (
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
  for (let i = 0; i < arr.length; i += 1) {
    if (!Object.hasOwn(arr, i)) {
      return true;
    }
  }
  return false;
};

export const normalizeAttachAliasCandidate = (raw: string): string =>
  unquoteIdentifier(String(unwrapAdminPathQuotes(raw)).trim()).trim();

/** Normalize an attach path string for field validation and alias comparison. */
export const normalizeAttachPathString = (val: string): string => {
  if (val === "") {
    return "";
  }
  const trimmed = val.trim();
  if (trimmed === "") {
    return " ";
  }
  const unquoted = String(unwrapAdminPathQuotes(trimmed));
  if (
    unquoted === "" &&
    (trimmed === '""' || trimmed === "''" || trimmed === "``")
  ) {
    return "";
  }
  if (unquoted === "") {
    return " ";
  }
  if (unquoted.toLowerCase() === ":memory:") {
    return ":memory:";
  }
  return unquoted;
};

export const isAttachPathLike = (s: string): boolean => {
  const u = String(unwrapAdminPathQuotes(s));
  return (
    s.trim() === "" ||
    u === "" ||
    u.toLowerCase() === ":memory:" ||
    /[\\/.:]/.test(s)
  );
};

export const isExplicitDetachPathContext = (s: string): boolean => {
  const trimmed = s.trim();
  if (trimmed === "" || ['""', "''", "``"].includes(trimmed)) {
    return false;
  }
  const u = String(unwrapAdminPathQuotes(s));
  return u.toLowerCase() === ":memory:" || /[\\/.:]/.test(s);
};

export const isValidAttachIdentifier = (s: string): boolean =>
  /^[a-zA-Z_]\w*$/.test(normalizeAttachAliasCandidate(s));

/** True only for unquoted whitespace-only strings (`"   "`, NOT `""` or `'   '`). */
export const isUnquotedWhitespaceScalar = (val: unknown): boolean => {
  const u = unwrapAdminScalarItem(val);
  return typeof u === "string" && u.length > 0 && u.trim().length === 0;
};

/** True only for unquoted blank strings (`""` / `"   "`, never `'""'`/`"[]"`/`[]`/`{}`). */
export const isUnquotedBlankAliasScalar = (val: unknown): boolean => {
  const u = unwrapAdminScalarItem(val);
  return typeof u === "string" && u.trim() === "";
};

/**
 * Strip unquoted blank schema aliases (`""`/`"   "`) when a non-blank schema
 * sibling exists, and strip unquoted whitespace-only path aliases (`"   "`) when
 * a populated path sibling exists. Preserves canonical `""`, `'""'`, `"[]"`, `[]`, `{}`.
 */
export const stripUnquotedBlankAttachFields = (
  val: unknown,
  includeFilepath: boolean,
): unknown => {
  if (!isRecord(val) || hasForbiddenAdminOwnKeys(val)) {
    return INVALID_ADMIN_INPUT;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (FORBIDDEN_RECORD_KEYS.has(k)) {
      return INVALID_ADMIN_INPUT;
    }
    defineSafeProp(copy, k, v);
  }
  const hasNonBlankAlias = ATTACH_ALL_SCHEMA_KEYS.some((k) => {
    const u = unwrapAdminScalarItem(copy[k]);
    return typeof u === "string" && u.trim() !== "";
  });
  if (hasNonBlankAlias) {
    for (const k of ATTACH_ALL_SCHEMA_KEYS) {
      if (
        k in copy &&
        (copy[k] === undefined ||
          copy[k] === null ||
          isUnquotedBlankAliasScalar(copy[k]))
      ) {
        Reflect.deleteProperty(copy, k);
      }
    }
  }
  if (includeFilepath) {
    const hasValidPath = ATTACH_ALL_PATH_KEYS.some(
      (k) =>
        copy[k] !== undefined &&
        copy[k] !== null &&
        !isUnquotedWhitespaceScalar(copy[k]),
    );
    if (hasValidPath) {
      for (const k of ATTACH_ALL_PATH_KEYS) {
        if (
          k in copy &&
          (copy[k] === undefined ||
            copy[k] === null ||
            isUnquotedWhitespaceScalar(copy[k]))
        ) {
          Reflect.deleteProperty(copy, k);
        }
      }
    }
  }
  return copy;
};

const isSnakeKeySkippable = (camelKey: string, value: unknown): boolean => {
  if (value === undefined || value === null) {
    return true;
  }
  if (ATTACH_SCHEMA_KEYS_SET.has(camelKey)) {
    return isUnquotedBlankAliasScalar(value);
  }
  if (ATTACH_PATH_KEYS_SET.has(camelKey)) {
    return isUnquotedWhitespaceScalar(value);
  }
  return false;
};

/**
 * Normalize `snake_case` keys in a clean plain attach/detach record in
 * key-order-independent fashion while retaining conflicting `snake_case` vs
 * `camelCase` entries and preserving canonical `""` / `'""'` / `"[]"` / `[]`.
 */
export const normalizeAttachObjectRecord = (
  arg: Record<string, unknown>,
): Record<string, unknown> => {
  const normalized: Record<string, unknown> = {};
  const snakeEntries: [string, string, unknown][] = [];
  for (const [key, value] of Object.entries(arg)) {
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (key === camelKey) {
      defineSafeProp(normalized, key, value);
    } else {
      snakeEntries.push([key, camelKey, value]);
    }
  }
  for (const [rawKey, camelKey, value] of snakeEntries) {
    const hasExisting = Object.hasOwn(normalized, camelKey);
    const existing = hasExisting ? normalized[camelKey] : undefined;
    const nextSkip = isSnakeKeySkippable(camelKey, value);
    const existingSkip = isSnakeKeySkippable(camelKey, existing);
    if (!hasExisting || existing === undefined) {
      defineSafeProp(normalized, camelKey, value);
    } else if (existingSkip && !nextSkip) {
      defineSafeProp(normalized, camelKey, value);
    } else if (existing === null && nextSkip && typeof value === "string") {
      defineSafeProp(normalized, camelKey, value);
    } else if (!nextSkip && !Object.is(existing, value)) {
      defineSafeProp(normalized, rawKey, value);
    }
  }
  return normalized;
};

const valuesEqualForAttachKey = (key: string, a: unknown, b: unknown): boolean => {
  const ua = unwrapAdminScalarItem(a);
  const ub = unwrapAdminScalarItem(b);
  if (Object.is(ua, ub)) {
    return true;
  }
  if (typeof ua !== "string" || typeof ub !== "string") {
    return false;
  }
  if (ATTACH_PATH_KEYS_SET.has(key)) {
    return normalizeAttachPathString(ua) === normalizeAttachPathString(ub);
  }
  if (ATTACH_SCHEMA_KEYS_SET.has(key)) {
    const na = normalizeAttachAliasCandidate(ua);
    const nb = normalizeAttachAliasCandidate(ub);
    return na !== "" && na === nb;
  }
  return ua.trim() === ub.trim();
};

export type ConflictCheckResult =
  | { ok: true; record: Record<string, unknown> }
  | { ok: false; error: string };

const mergeSingleCleanRecord = (
  normalized: Record<string, unknown>,
  merged: Record<string, unknown>,
): ConflictCheckResult | undefined => {
  for (const [k, v] of Object.entries(normalized)) {
    if (v === undefined) continue;
    const hasPrev = Object.hasOwn(merged, k);
    const prev = hasPrev ? merged[k] : undefined;
    if (!hasPrev || prev === undefined || prev === null) {
      defineSafeProp(merged, k, v);
      continue;
    }
    if (v === null) continue;
    if (!valuesEqualForAttachKey(k, prev, v)) {
      return {
        ok: false,
        error: `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
      };
    }
  }
  return undefined;
};

const validateMultiRecordConflicts = (
  cleaned: Record<string, unknown>,
  includeFilepath: boolean,
  groupSeen: Map<"filepath" | "alias", unknown>,
): ConflictCheckResult | undefined => {
  for (const [k, v] of Object.entries(cleaned)) {
    if (v === undefined || v === null) continue;
    if (ATTACH_SCHEMA_KEYS_SET.has(k) && isUnquotedBlankAliasScalar(v)) {
      return {
        ok: false,
        error: `Conflicting options '${k}' values: blank override is not permitted across multiple options objects`,
      };
    }
    if (
      includeFilepath &&
      ATTACH_PATH_KEYS_SET.has(k) &&
      isUnquotedWhitespaceScalar(v)
    ) {
      return {
        ok: false,
        error: `Conflicting options '${k}' values: blank override is not permitted across multiple options objects`,
      };
    }
    const groupLabel: "filepath" | "alias" | undefined =
      includeFilepath && ATTACH_PATH_KEYS_SET.has(k)
        ? "filepath"
        : ATTACH_SCHEMA_KEYS_SET.has(k)
          ? "alias"
          : undefined;
    if (groupLabel === undefined) continue;
    if (!groupSeen.has(groupLabel)) {
      groupSeen.set(groupLabel, v);
      continue;
    }
    if (!valuesEqualForAttachKey(k, groupSeen.get(groupLabel), v)) {
      return {
        ok: false,
        error: `Conflicting options '${groupLabel}' values: specify only one ${groupLabel} or ensure they match`,
      };
    }
  }
  return undefined;
};

/** Merge clean attach/detach option records and reject conflicting/blank multi-record overrides. */
export const mergeAttachOptionRecords = (
  records: readonly Record<string, unknown>[],
  stripUnquotedBlanks: boolean,
  includeFilepath = true,
): ConflictCheckResult => {
  const merged: Record<string, unknown> = {};
  const isMulti = records.length > 1;
  const groupSeen = new Map<"filepath" | "alias", unknown>();

  for (const rec of records) {
    const normalized = normalizeAttachObjectRecord(rec);
    const cleaned = stripUnquotedBlanks
      ? stripUnquotedBlankAttachFields(normalized, includeFilepath)
      : normalized;
    if (!isRecord(cleaned)) {
      return { ok: false, error: "Invalid options object" };
    }
    if (isMulti) {
      const conflictErr = validateMultiRecordConflicts(
        cleaned,
        includeFilepath,
        groupSeen,
      );
      if (conflictErr !== undefined) {
        return conflictErr;
      }
    }
    const err = mergeSingleCleanRecord(cleaned, merged);
    if (err !== undefined) {
      return err;
    }
  }
  return { ok: true, record: merged };
};

export {
  resolveAttachPositionalsAndOptions,
  resolveDetachPositionalsAndOptions,
} from "./attach-detach-positional.js";
