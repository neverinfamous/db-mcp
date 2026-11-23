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
    const existing = normalized[camelKey];
    const nextSkip = isSnakeKeySkippable(camelKey, value);
    const existingSkip = isSnakeKeySkippable(camelKey, existing);
    if (existingSkip && !nextSkip) {
      defineSafeProp(normalized, camelKey, value);
    } else if (existing === undefined) {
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

/** Merge clean attach/detach option records and reject conflicting non-nullish overrides. */
export const mergeAttachOptionRecords = (
  records: readonly Record<string, unknown>[],
  stripUnquotedBlanks: boolean,
): ConflictCheckResult => {
  const merged: Record<string, unknown> = {};
  for (const rec of records) {
    const normalized = normalizeAttachObjectRecord(rec);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) continue;
      if (!(k in merged) || merged[k] === undefined || merged[k] === null) {
        defineSafeProp(merged, k, v);
        continue;
      }
      if (v === null) continue;
      if (stripUnquotedBlanks && isSnakeKeySkippable(k, v)) continue;
      if (stripUnquotedBlanks && isSnakeKeySkippable(k, merged[k])) {
        defineSafeProp(merged, k, v);
        continue;
      }
      if (!valuesEqualForAttachKey(k, merged[k], v)) {
        return {
          ok: false,
          error: `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
        };
      }
    }
  }
  return { ok: true, record: merged };
};

const checkGroupConflict = (
  posVal: unknown,
  opts: Record<string, unknown>,
  keysSet: ReadonlySet<string>,
  label: "filepath" | "alias",
): string | undefined => {
  if (posVal === undefined || posVal === null) return undefined;
  const isPath = label === "filepath";
  const posRaw = unwrapAdminScalarItem(posVal);
  for (const [k, v] of Object.entries(opts)) {
    if (!keysSet.has(k) || v === undefined || v === null) continue;
    if (!isPath && isUnquotedBlankAliasScalar(v)) continue;
    if (isPath && isUnquotedWhitespaceScalar(v)) continue;
    const optRaw = unwrapAdminScalarItem(v);
    if (typeof posRaw !== "string" || typeof optRaw !== "string") {
      if (!Object.is(posRaw, optRaw)) {
        return `Conflicting positional and options '${label}' values: specify only one ${label} or ensure they match`;
      }
      continue;
    }
    const equal = isPath
      ? normalizeAttachPathString(posRaw) === normalizeAttachPathString(optRaw)
      : normalizeAttachAliasCandidate(posRaw) !== "" &&
        normalizeAttachAliasCandidate(posRaw) === normalizeAttachAliasCandidate(optRaw);
    if (!equal) {
      return `Conflicting positional and options '${label}' values: specify only one ${label} or ensure they match`;
    }
  }
  return undefined;
};

const hasPopulatedGroupKey = (
  opts: Record<string, unknown>,
  keysSet: ReadonlySet<string>,
  isPath: boolean,
): boolean => {
  for (const [k, v] of Object.entries(opts)) {
    if (!keysSet.has(k) || v === undefined || v === null) continue;
    if (isPath && isUnquotedWhitespaceScalar(v)) continue;
    if (!isPath && isUnquotedBlankAliasScalar(v)) continue;
    return true;
  }
  return false;
};

const deleteBlankKeysInGroup = (
  opts: Record<string, unknown>,
  keysSet: ReadonlySet<string>,
  isPath: boolean,
): void => {
  for (const k of Object.keys(opts)) {
    if (!keysSet.has(k)) continue;
    const v = opts[k];
    if (v === undefined || v === null) {
      Reflect.deleteProperty(opts, k);
    } else if (!isPath && isUnquotedBlankAliasScalar(v)) {
      Reflect.deleteProperty(opts, k);
    } else if (isPath && isUnquotedWhitespaceScalar(v)) {
      Reflect.deleteProperty(opts, k);
    }
  }
};

/** Resolve positional scalars + merged option record for `attachDatabase`. */
export const resolveAttachPositionalsAndOptions = (
  positionals: readonly unknown[],
  opts: Record<string, unknown>,
): ConflictCheckResult => {
  if (positionals.length > 2) {
    return {
      ok: false,
      error: "Too many positional arguments for method: attachDatabase. Expected at most 'filepath' and 'alias' plus an optional options object.",
    };
  }
  if (positionals.length === 0) {
    return { ok: true, record: opts };
  }
  const hasOptPath = hasPopulatedGroupKey(opts, ATTACH_PATH_KEYS_SET, true);
  const hasOptAlias = hasPopulatedGroupKey(opts, ATTACH_SCHEMA_KEYS_SET, false);
  let posPath: unknown;
  let posAlias: unknown;
  if (positionals.length === 2) {
    const [p0, p1] = positionals;
    if (typeof p0 === "string" && typeof p1 === "string" && isValidAttachIdentifier(p0) && isAttachPathLike(p1)) {
      posAlias = p0;
      posPath = p1;
    } else {
      posPath = p0;
      posAlias = p1;
    }
  } else {
    const p0 = positionals[0];
    const p0IsId = typeof p0 === "string" && isValidAttachIdentifier(p0);
    if (p0IsId && hasOptPath && !hasOptAlias) {
      posAlias = p0;
    } else if (p0IsId && hasOptPath && hasOptAlias) {
      posAlias = p0;
    } else {
      posPath = p0;
    }
  }
  const pathErr = checkGroupConflict(posPath, opts, ATTACH_PATH_KEYS_SET, "filepath");
  if (pathErr !== undefined) return { ok: false, error: pathErr };
  const aliasErr = checkGroupConflict(posAlias, opts, ATTACH_SCHEMA_KEYS_SET, "alias");
  if (aliasErr !== undefined) return { ok: false, error: aliasErr };
  const out: Record<string, unknown> = { ...opts };
  if (posPath !== undefined && !hasOptPath) {
    deleteBlankKeysInGroup(out, ATTACH_PATH_KEYS_SET, true);
    defineSafeProp(out, "filepath", posPath);
  }
  if (posAlias !== undefined && !hasOptAlias) {
    deleteBlankKeysInGroup(out, ATTACH_SCHEMA_KEYS_SET, false);
    defineSafeProp(out, "alias", posAlias);
  }
  return { ok: true, record: out };
};

/** Resolve positional scalars + merged option record for `detachDatabase`. */
export const resolveDetachPositionalsAndOptions = (
  positionals: readonly unknown[],
  opts: Record<string, unknown>,
): ConflictCheckResult => {
  if (positionals.length > 2) {
    return {
      ok: false,
      error: "Too many positional arguments for method: detachDatabase. Expected at most 'alias' (and optional path context) plus an optional options object.",
    };
  }
  const hasOptAlias = hasPopulatedGroupKey(opts, ATTACH_SCHEMA_KEYS_SET, false);
  let posAlias: unknown;
  if (positionals.length === 2) {
    const [p0, p1] = positionals;
    if (typeof p0 !== "string" || typeof p1 !== "string") {
      return { ok: false, error: "Conflicting positional arguments for detachDatabase: expected a single schema alias." };
    }
    const p0Path = isExplicitDetachPathContext(p0) && !isValidAttachIdentifier(p0);
    const p1Path = isExplicitDetachPathContext(p1) && !isValidAttachIdentifier(p1);
    if (p0Path && !p1Path) {
      posAlias = p1;
    } else if (p1Path && !p0Path) {
      posAlias = p0;
    } else {
      return { ok: false, error: "Conflicting positional arguments for detachDatabase: specify only one schema alias." };
    }
  } else if (positionals.length === 1) {
    const p0 = positionals[0];
    if (typeof p0 === "string" && isExplicitDetachPathContext(p0) && !isValidAttachIdentifier(p0) && hasOptAlias) {
      posAlias = undefined;
    } else {
      posAlias = p0;
    }
  }
  const aliasErr = checkGroupConflict(posAlias, opts, ATTACH_SCHEMA_KEYS_SET, "alias");
  if (aliasErr !== undefined) return { ok: false, error: aliasErr };
  const out: Record<string, unknown> = { ...opts };
  if (posAlias !== undefined && !hasOptAlias) {
    deleteBlankKeysInGroup(out, ATTACH_SCHEMA_KEYS_SET, false);
    defineSafeProp(out, "alias", posAlias);
  }
  return { ok: true, record: out };
};
