/**
 * Code Mode Single-Arg & Positional-Override Normalizers
 * for `admin.restore` (`load`, `restoreBackup`) and `admin.verifyBackup` (`verify`, `checkBackup`)
 */

import { ValidationError } from "../../../../utils/errors/index.js";
import {
  coerceOptimizeBoolCmp,
  defineProp,
  isBlankLiteral,
} from "./integrity-optimize-shared.js";
import {
  assertPathOptionsMatch,
  isAdminRestoreMethod,
  isAdminVerifyBackupMethod,
  normalizeRestoreVerifySingleContainerOrScalar,
  RESTORE_BOOL_KEYS,
  RESTORE_PATH_KEYS,
  stripOuterQuotesAndTrim,
  validateAndBuildPositionalOptions,
  VERIFY_PATH_KEYS,
} from "./restore-verify-shared.js";

export { isAdminRestoreMethod, isAdminVerifyBackupMethod };

/**
 * Normalize single-argument Code Mode `admin.restore` / `admin.verifyBackup` calls,
 * preserving dirty containers, sparse arrays, non-plain prototypes, forbidden own
 * keys, and `snake_case` collisions for clean schema validation.
 */
export function normalizeAdminRestoreVerifySingleArg(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): unknown {
  return normalizeRestoreVerifySingleContainerOrScalar(
    arg,
    methodName,
    scopedKey,
    normalizeAdminRestoreArgs,
    groupName,
  );
}

const hasAnyOptKey = (
  opts: Record<string, unknown>,
  keys: ReadonlySet<string>,
): boolean =>
  Object.entries(opts).some(
    ([k, v]) =>
      keys.has(k) &&
      v !== undefined &&
      v !== null &&
      !isBlankLiteral(v),
  );

const resolveVerifyPositionalTarget = (
  positionals: readonly unknown[],
  mergedOpts: Record<string, unknown>,
  rawArgs: readonly unknown[],
): { earlyReturn?: Record<string, unknown>; chosenPos?: unknown } => {
  const nonBlankPositionals = positionals.filter((p) => !isBlankLiteral(p));
  if (nonBlankPositionals.length === 0) {
    if (positionals.length === 0) return {};
    if (Object.keys(mergedOpts).length === 0) {
      return { chosenPos: positionals[0] };
    }
    if (
      rawArgs.length >= 2 &&
      typeof rawArgs[0] === "object" &&
      rawArgs[0] !== null &&
      isBlankLiteral(rawArgs[rawArgs.length - 1])
    ) {
      throw new ValidationError(
        "Conflicting positional and options 'backupPath' values: specify only one backupPath or ensure they match",
      );
    }
    return {};
  }

  const chosenPos = nonBlankPositionals[0];
  if (typeof chosenPos !== "string") {
    return { earlyReturn: { ...mergedOpts, backupPath: chosenPos } };
  }
  const normFirst = stripOuterQuotesAndTrim(chosenPos);
  for (let i = 1; i < nonBlankPositionals.length; i++) {
    const other = nonBlankPositionals[i];
    if (
      typeof other !== "string" ||
      stripOuterQuotesAndTrim(other) !== normFirst
    ) {
      throw new ValidationError(
        "Conflicting positional 'backupPath' values: specify only one backupPath or ensure they match",
      );
    }
  }
  if (
    positionals.length > 1 &&
    isBlankLiteral(positionals[positionals.length - 1])
  ) {
    const lastPos = positionals[positionals.length - 1];
    if (positionals.lastIndexOf(lastPos) > positionals.indexOf(chosenPos)) {
      throw new ValidationError(
        "Conflicting positional 'backupPath' values: specify only one backupPath or ensure they match",
      );
    }
  }
  assertPathOptionsMatch(chosenPos, mergedOpts, VERIFY_PATH_KEYS, "backupPath");
  return { chosenPos };
};

/**
 * Normalize multi-argument Code Mode `sqlite.admin.verifyBackup(...)` calls while
 * rejecting conflicting positional paths, leading nullish slots, positional+options
 * overrides, and `snake_case` collisions.
 */
export function normalizeAdminVerifyBackupArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  const parsed = validateAndBuildPositionalOptions(
    rawArgs,
    "backupPath",
    VERIFY_PATH_KEYS,
  );
  if ("earlyReturn" in parsed) {
    return parsed.earlyReturn;
  }
  const { mergedOpts, positionals: rawPositionals } = parsed;
  if (rawPositionals.some((p) => p === null)) {
    return { ...mergedOpts, backupPath: null };
  }
  const hasOptPath = hasAnyOptKey(mergedOpts, VERIFY_PATH_KEYS);
  if (!hasOptPath && rawPositionals.some((p) => p === undefined)) {
    return { ...mergedOpts, backupPath: undefined };
  }
  const positionals = hasOptPath
    ? rawPositionals.filter((p) => p !== undefined)
    : rawPositionals;
  const resolved = resolveVerifyPositionalTarget(
    positionals,
    mergedOpts,
    rawArgs,
  );
  if (resolved.earlyReturn !== undefined) {
    return resolved.earlyReturn;
  }
  if (resolved.chosenPos !== undefined && !hasOptPath) {
    defineProp(mergedOpts, "backupPath", resolved.chosenPos);
  }
  return mergedOpts;
}

const isRestoreBoolPositional = (val: unknown): boolean =>
  typeof coerceOptimizeBoolCmp(val) === "boolean";

const hasAnyOptPath = (opts: Record<string, unknown>): boolean =>
  hasAnyOptKey(opts, RESTORE_PATH_KEYS);

const assertAndApplyRestoreBoolPositional = (
  mergedOpts: Record<string, unknown>,
  posAllow: unknown,
): void => {
  if (posAllow === undefined) return;
  const posBool = coerceOptimizeBoolCmp(posAllow);
  for (const key of RESTORE_BOOL_KEYS) {
    const optVal = mergedOpts[key];
    if (optVal === undefined || optVal === null) continue;
    const optBool = coerceOptimizeBoolCmp(optVal);
    if (
      typeof posBool !== "boolean" ||
      typeof optBool !== "boolean" ||
      optBool !== posBool
    ) {
      throw new ValidationError(
        "Conflicting positional and options 'allowTriggers' values: specify only one allowTriggers or ensure they match",
      );
    }
  }
  if (
    (mergedOpts["allowTriggers"] === undefined ||
      mergedOpts["allowTriggers"] === null) &&
    (mergedOpts["allow_triggers"] === undefined ||
      mergedOpts["allow_triggers"] === null)
  ) {
    defineProp(mergedOpts, "allowTriggers", posAllow);
  }
};

const resolveBlankTrailingRestoreArg = (
  positionals: readonly unknown[],
  posPath: string,
  posAllow: unknown,
): unknown => {
  const firstNonBlankIdx = positionals.indexOf(posPath);
  let resolvedAllow = posAllow;
  for (let i = firstNonBlankIdx + 1; i < positionals.length; i++) {
    if (!isBlankLiteral(positionals[i])) {
      continue;
    }
    if (resolvedAllow !== undefined) {
      throw new ValidationError(
        "Conflicting positional 'sourcePath' values: specify only one sourcePath or ensure they match",
      );
    }
    resolvedAllow = positionals[i];
  }
  return resolvedAllow;
};

const resolveRestorePathAndBoolPositionals = (
  positionals: readonly unknown[],
  mergedOpts: Record<string, unknown>,
  rawArgs: readonly unknown[],
  hasOptPath: boolean,
): { earlyReturn?: Record<string, unknown>; posPath?: unknown; posAllow?: unknown } => {
  const pathCandidates: unknown[] = [];
  const boolCandidates: unknown[] = [];
  for (const pos of positionals) {
    if (isRestoreBoolPositional(pos)) {
      boolCandidates.push(pos);
    } else if (typeof pos === "string") {
      pathCandidates.push(pos);
    } else {
      return { earlyReturn: { ...mergedOpts, sourcePath: pos } };
    }
  }
  if (boolCandidates.length > 1) {
    throw new ValidationError(
      "Too many boolean positional arguments for method: restore. Expected at most 'allowTriggers'.",
    );
  }
  let posAllow: unknown = boolCandidates.length === 1 ? boolCandidates[0] : undefined;
  let posPath: unknown;
  const nonBlankPaths = pathCandidates.filter((p) => !isBlankLiteral(p));
  if (nonBlankPaths.length > 1) {
    throw new ValidationError(
      "Conflicting positional 'sourcePath' values: specify only one sourcePath or ensure they match",
    );
  }
  if (nonBlankPaths.length === 1) {
    posPath = nonBlankPaths[0];
    if (typeof posPath === "string") {
      if (pathCandidates.length > nonBlankPaths.length) {
        posAllow = resolveBlankTrailingRestoreArg(
          positionals,
          posPath,
          posAllow,
        );
      }
      assertPathOptionsMatch(posPath, mergedOpts, RESTORE_PATH_KEYS, "sourcePath");
    }
  } else if (pathCandidates.length > 0) {
    if (!hasOptPath) {
      posPath = pathCandidates[0];
    } else if (
      posAllow === undefined &&
      rawArgs.length >= 2 &&
      typeof rawArgs[0] === "object" &&
      rawArgs[0] !== null &&
      isBlankLiteral(rawArgs[rawArgs.length - 1])
    ) {
      posAllow = rawArgs[rawArgs.length - 1];
    }
  }
  return { posPath, posAllow };
};

/**
 * Normalize multi-argument Code Mode `sqlite.admin.restore(...)` calls while
 * rejecting conflicting positional paths/booleans, leading nullish slots,
 * positional+options overrides, and `snake_case` collisions.
 */
export function normalizeAdminRestoreArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  const parsed = validateAndBuildPositionalOptions(
    rawArgs,
    "sourcePath",
    RESTORE_PATH_KEYS,
  );
  if ("earlyReturn" in parsed) {
    return parsed.earlyReturn;
  }
  const { mergedOpts, positionals: rawPositionals } = parsed;
  if (rawPositionals.some((p) => p === null)) {
    return { ...mergedOpts, sourcePath: null };
  }
  const hasOptPath = hasAnyOptPath(mergedOpts);
  if (!hasOptPath && rawPositionals[0] === undefined && rawPositionals.length > 0) {
    return { ...mergedOpts, sourcePath: undefined };
  }
  const canDropMiddleUndefined =
    hasOptPath ||
    (typeof rawPositionals[0] === "string" && !isBlankLiteral(rawPositionals[0]));
  const positionals = canDropMiddleUndefined
    ? rawPositionals.filter((p) => p !== undefined)
    : rawPositionals;

  const resolved = resolveRestorePathAndBoolPositionals(
    positionals,
    mergedOpts,
    rawArgs,
    hasOptPath,
  );
  if (resolved.earlyReturn !== undefined) {
    return resolved.earlyReturn;
  }
  assertAndApplyRestoreBoolPositional(mergedOpts, resolved.posAllow);
  if (resolved.posPath !== undefined && !hasOptPath) {
    defineProp(mergedOpts, "sourcePath", resolved.posPath);
  }
  return mergedOpts;
}
