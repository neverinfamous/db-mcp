/**
 * Positional Argument & Options-Override Resolution Helpers
 * for `sqlite_attach_database` and `sqlite_detach_database`.
 *
 * Extracted from `attach-detach-container.ts` to keep modules cohesive
 * and comfortably below the 500-line ceiling.
 */

import {
  ATTACH_PATH_KEYS_SET,
  ATTACH_SCHEMA_KEYS_SET,
  type ConflictCheckResult,
  defineSafeProp,
  isAttachPathLike,
  isExplicitDetachPathContext,
  isUnquotedBlankAliasScalar,
  isUnquotedWhitespaceScalar,
  isValidAttachIdentifier,
  normalizeAttachAliasCandidate,
  normalizeAttachPathString,
} from "./attach-detach-container.js";
import { unwrapAdminScalarItem } from "./backup-analyze-preprocess.js";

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
        normalizeAttachAliasCandidate(posRaw) ===
          normalizeAttachAliasCandidate(optRaw);
    if (!equal) {
      return `Conflicting positional and options '${label}' values: specify only one ${label} or ensure they match`;
    }
  }
  return undefined;
};

const hasAnyNonNullishGroupKey = (
  opts: Record<string, unknown>,
  keysSet: ReadonlySet<string>,
): boolean => {
  for (const [k, v] of Object.entries(opts)) {
    if (keysSet.has(k) && v !== undefined && v !== null) {
      return true;
    }
  }
  return false;
};

const hasBlankOptionOverride = (
  opts: Record<string, unknown>,
  includeFilepath: boolean,
): string | undefined => {
  for (const [k, v] of Object.entries(opts)) {
    if (v === undefined || v === null) continue;
    if (ATTACH_SCHEMA_KEYS_SET.has(k) && isUnquotedBlankAliasScalar(v)) {
      return `Conflicting positional and options 'alias' values: blank '${k}' override is not permitted with positional arguments`;
    }
    if (
      includeFilepath &&
      ATTACH_PATH_KEYS_SET.has(k) &&
      isUnquotedWhitespaceScalar(v)
    ) {
      return `Conflicting positional and options 'filepath' values: blank '${k}' override is not permitted with positional arguments`;
    }
  }
  return undefined;
};

/** Resolve positional scalars + merged option record for `attachDatabase`. */
export const resolveAttachPositionalsAndOptions = (
  positionals: readonly unknown[],
  opts: Record<string, unknown>,
): ConflictCheckResult => {
  if (positionals.length > 2) {
    return {
      ok: false,
      error:
        "Too many positional arguments for method: attachDatabase. Expected at most 'filepath' and 'alias' plus an optional options object.",
    };
  }
  if (positionals.length === 0) {
    return { ok: true, record: opts };
  }
  const blankOptErr = hasBlankOptionOverride(opts, true);
  if (blankOptErr !== undefined) {
    return { ok: false, error: blankOptErr };
  }
  const hasOptPath = hasAnyNonNullishGroupKey(opts, ATTACH_PATH_KEYS_SET);
  const hasOptAlias = hasAnyNonNullishGroupKey(opts, ATTACH_SCHEMA_KEYS_SET);
  let posPath: unknown;
  let posAlias: unknown;
  if (positionals.length === 2) {
    const [p0, p1] = positionals;
    if (
      typeof p0 === "string" &&
      typeof p1 === "string" &&
      isValidAttachIdentifier(p0) &&
      isAttachPathLike(p1)
    ) {
      posAlias = p0;
      posPath = p1;
    } else {
      posPath = p0;
      posAlias = p1;
    }
  } else {
    const p0 = positionals[0];
    const p0IsId = typeof p0 === "string" && isValidAttachIdentifier(p0);
    if (p0IsId && hasOptPath) {
      posAlias = p0;
    } else {
      posPath = p0;
    }
  }
  const pathErr = checkGroupConflict(
    posPath,
    opts,
    ATTACH_PATH_KEYS_SET,
    "filepath",
  );
  if (pathErr !== undefined) return { ok: false, error: pathErr };
  const aliasErr = checkGroupConflict(
    posAlias,
    opts,
    ATTACH_SCHEMA_KEYS_SET,
    "alias",
  );
  if (aliasErr !== undefined) return { ok: false, error: aliasErr };
  const out: Record<string, unknown> = { ...opts };
  if (posPath !== undefined && !hasOptPath) {
    defineSafeProp(out, "filepath", posPath);
  }
  if (posAlias !== undefined && !hasOptAlias) {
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
      error:
        "Too many positional arguments for method: detachDatabase. Expected at most 'alias' (and optional path context) plus an optional options object.",
    };
  }
  if (positionals.length > 0) {
    const blankOptErr = hasBlankOptionOverride(opts, false);
    if (blankOptErr !== undefined) {
      return { ok: false, error: blankOptErr };
    }
  }
  const hasOptAlias = hasAnyNonNullishGroupKey(opts, ATTACH_SCHEMA_KEYS_SET);
  let posAlias: unknown;
  if (positionals.length === 2) {
    const [p0, p1] = positionals;
    if (typeof p0 !== "string" || typeof p1 !== "string") {
      return {
        ok: false,
        error:
          "Conflicting positional arguments for detachDatabase: expected a single schema alias.",
      };
    }
    const p0Path =
      isExplicitDetachPathContext(p0) && !isValidAttachIdentifier(p0);
    const p1Path =
      isExplicitDetachPathContext(p1) && !isValidAttachIdentifier(p1);
    if (p0Path && !p1Path) {
      posAlias = p1;
    } else if (p1Path && !p0Path) {
      posAlias = p0;
    } else {
      return {
        ok: false,
        error:
          "Conflicting positional arguments for detachDatabase: specify only one schema alias.",
      };
    }
  } else if (positionals.length === 1) {
    const p0 = positionals[0];
    if (
      typeof p0 === "string" &&
      isExplicitDetachPathContext(p0) &&
      !isValidAttachIdentifier(p0) &&
      hasOptAlias
    ) {
      posAlias = undefined;
    } else {
      posAlias = p0;
    }
  }
  const aliasErr = checkGroupConflict(
    posAlias,
    opts,
    ATTACH_SCHEMA_KEYS_SET,
    "alias",
  );
  if (aliasErr !== undefined) return { ok: false, error: aliasErr };
  const out: Record<string, unknown> = { ...opts };
  if (posAlias !== undefined && !hasOptAlias) {
    defineSafeProp(out, "alias", posAlias);
  }
  return { ok: true, record: out };
};
