/**
 * Positional Argument Resolution & Conflict Detection Helpers
 * for `sqlite_vacuum_into` (`compact`) and `sqlite_dump` (`sqlDump`,
 * `exportSql`, `exportDump`).
 */

import {
  DUMP_PATH_KEYS_SET,
  OUTPUT_SCHEMA_KEYS_SET,
  VACUUM_INTO_PATH_KEYS_SET,
  defineSafeVacuumDumpProp,
  extractVacuumDumpScalarString,
  hasAnyPopulatedVacuumDumpKey,
  isUnquotedBlankAliasScalar,
  valuesEqualForVacuumDumpKey,
  type VacuumDumpMergeResult,
} from "./vacuum-into-dump-container.js";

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

const checkBlankPositionalOptionOverride = (
  opts: Record<string, unknown>,
  pathKeysSet: ReadonlySet<string>,
): string | undefined => {
  for (const [k, v] of Object.entries(opts)) {
    if (v === undefined || v === null) continue;
    if (
      (pathKeysSet.has(k) || OUTPUT_SCHEMA_KEYS_SET.has(k)) &&
      isUnquotedBlankAliasScalar(v)
    ) {
      const group = pathKeysSet.has(k) ? "outputPath" : "schema";
      return `Conflicting positional and options '${group}' values: blank '${k}' override is not permitted with positional arguments`;
    }
  }
  return undefined;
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
    if (
      s0 !== undefined &&
      s0 !== "" &&
      !hasExplicitPathHint(s0) &&
      hasOptsPath
    ) {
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
  if (positionals.length > 0) {
    const blankOverrideErr = checkBlankPositionalOptionOverride(
      opts,
      pathKeysSet,
    );
    if (blankOverrideErr !== undefined) {
      return { ok: false, error: blankOverrideErr };
    }
  }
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
