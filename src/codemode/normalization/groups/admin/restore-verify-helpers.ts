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
): unknown {
  return normalizeRestoreVerifySingleContainerOrScalar(
    arg,
    methodName,
    scopedKey,
    normalizeAdminRestoreArgs,
  );
}

/**
 * Normalize multi-argument Code Mode `sqlite.admin.verifyBackup(...)` calls while
 * rejecting conflicting positional paths, positional+options overrides, and `snake_case` collisions.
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
  const { mergedOpts, positionals } = parsed;
  const nonBlankPositionals = positionals.filter((p) => !isBlankLiteral(p));

  let chosenPos: unknown;
  if (nonBlankPositionals.length > 0) {
    chosenPos = nonBlankPositionals[0];
    if (typeof chosenPos !== "string") {
      return { ...mergedOpts, backupPath: chosenPos };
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
      const trailingIdx = positionals.lastIndexOf(lastPos);
      const firstIdx = positionals.indexOf(chosenPos);
      if (trailingIdx > firstIdx) {
        throw new ValidationError(
          "Conflicting positional 'backupPath' values: specify only one backupPath or ensure they match",
        );
      }
    }
    assertPathOptionsMatch(chosenPos, mergedOpts, VERIFY_PATH_KEYS, "backupPath");
  } else if (positionals.length > 0) {
    if (Object.keys(mergedOpts).length === 0) {
      chosenPos = positionals[0];
    } else if (
      rawArgs.length >= 2 &&
      typeof rawArgs[0] === "object" &&
      rawArgs[0] !== null &&
      isBlankLiteral(rawArgs[rawArgs.length - 1])
    ) {
      throw new ValidationError(
        "Conflicting positional and options 'backupPath' values: specify only one backupPath or ensure they match",
      );
    }
  }

  if (chosenPos !== undefined) {
    const hasOptTarget =
      "backupPath" in mergedOpts &&
      mergedOpts["backupPath"] !== undefined &&
      mergedOpts["backupPath"] !== null &&
      !isBlankLiteral(mergedOpts["backupPath"]);
    if (!hasOptTarget) {
      defineProp(mergedOpts, "backupPath", chosenPos);
    }
  }

  return mergedOpts;
}

const isRestoreBoolPositional = (val: unknown): boolean =>
  typeof coerceOptimizeBoolCmp(val) === "boolean";

const hasAnyOptPath = (opts: Record<string, unknown>): boolean =>
  Object.entries(opts).some(
    ([k, v]) =>
      RESTORE_PATH_KEYS.has(k) &&
      v !== undefined &&
      v !== null &&
      !isBlankLiteral(v),
  );

/**
 * Normalize multi-argument Code Mode `sqlite.admin.restore(...)` calls while
 * rejecting conflicting positional paths/booleans, positional+options overrides,
 * and `snake_case` collisions.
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
  const { mergedOpts, positionals } = parsed;

  let posPath: unknown;
  let posAllow: unknown;
  const pathCandidates: unknown[] = [];
  const boolCandidates: unknown[] = [];

  for (const pos of positionals) {
    if (isRestoreBoolPositional(pos)) {
      boolCandidates.push(pos);
    } else if (typeof pos === "string") {
      pathCandidates.push(pos);
    } else {
      return { ...mergedOpts, sourcePath: pos };
    }
  }

  if (boolCandidates.length > 1) {
    throw new ValidationError(
      "Too many boolean positional arguments for method: restore. Expected at most 'allowTriggers'.",
    );
  }
  if (boolCandidates.length === 1) {
    posAllow = boolCandidates[0];
  }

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
        const firstNonBlankIdx = positionals.indexOf(posPath);
        for (let i = firstNonBlankIdx + 1; i < positionals.length; i++) {
          if (isBlankLiteral(positionals[i])) {
            if (posAllow === undefined) {
              posAllow = positionals[i];
            } else {
              throw new ValidationError(
                "Conflicting positional 'sourcePath' values: specify only one sourcePath or ensure they match",
              );
            }
          }
        }
      }
      assertPathOptionsMatch(posPath, mergedOpts, RESTORE_PATH_KEYS, "sourcePath");
    }
  } else if (pathCandidates.length > 0) {
    if (!hasAnyOptPath(mergedOpts)) {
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

  if (posAllow !== undefined) {
    const posBool = coerceOptimizeBoolCmp(posAllow);
    for (const key of RESTORE_BOOL_KEYS) {
      const optVal = mergedOpts[key];
      if (optVal === undefined || optVal === null) {
        continue;
      }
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
  }

  if (posPath !== undefined) {
    const hasOptPath =
      "sourcePath" in mergedOpts &&
      mergedOpts["sourcePath"] !== undefined &&
      mergedOpts["sourcePath"] !== null &&
      !isBlankLiteral(mergedOpts["sourcePath"]);
    if (!hasOptPath) {
      defineProp(mergedOpts, "sourcePath", posPath);
    }
  }

  return mergedOpts;
}
