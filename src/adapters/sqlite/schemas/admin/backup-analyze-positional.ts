/**
 * Positional Argument Resolution Helpers for `sqlite_backup` and `sqlite_analyze`.
 */

import {
  ANALYZE_ALL_KEYS_SET,
  ANALYZE_SCHEMA_KEYS_SET,
  ANALYZE_TABLE_KEYS_SET,
  BACKUP_ALL_KEYS_SET,
  type BackupAnalyzeMergeResult,
  cleanAnalyzeSchemaToken,
  defineSafeBackupAnalyzeProp,
  groupMatchesPositional,
  hasAnyKeyInSet,
  stripBalancedPathQuotesAndTrim,
} from "./backup-analyze-container.js";

/** Resolve `backup` positional strings + merged options while rejecting overrides and mismatches. */
export function resolveBackupPositionalsAndOptions(
  positionals: readonly unknown[],
  opts: Record<string, unknown>,
): BackupAnalyzeMergeResult {
  if (positionals.length === 0) {
    return { ok: true, record: opts };
  }
  if (positionals.some((p) => typeof p !== "string")) {
    if (positionals.length === 1 && !hasAnyKeyInSet(opts, BACKUP_ALL_KEYS_SET)) {
      defineSafeBackupAnalyzeProp(opts, "targetPath", positionals[0]);
      return { ok: true, record: opts };
    }
    return {
      ok: false,
      error:
        "Invalid positional argument for method: backup. Expected string targetPath.",
    };
  }

  const strPos = positionals as readonly string[];
  const chosenPos = strPos[0];
  if (chosenPos === undefined) {
    return { ok: true, record: opts };
  }
  const normFirst = stripBalancedPathQuotesAndTrim(chosenPos);
  for (let i = 1; i < strPos.length; i++) {
    const other = strPos[i];
    if (
      other === undefined ||
      normFirst === "" ||
      stripBalancedPathQuotesAndTrim(other) !== normFirst
    ) {
      return {
        ok: false,
        error:
          "Conflicting positional 'targetPath' values: specify only one targetPath or ensure they match",
      };
    }
  }

  if (!groupMatchesPositional("targetPath", chosenPos, opts, BACKUP_ALL_KEYS_SET)) {
    return {
      ok: false,
      error:
        "Conflicting positional and options 'targetPath' values: specify only one targetPath or ensure they match",
    };
  }

  if (!hasAnyKeyInSet(opts, BACKUP_ALL_KEYS_SET)) {
    defineSafeBackupAnalyzeProp(opts, "targetPath", chosenPos);
  }
  return { ok: true, record: opts };
}

function classifyAnalyzePositionals(strPos: readonly string[]): {
  posTable: string | undefined;
  posSchema: string | undefined;
} {
  let posTable: string | undefined;
  let posSchema: string | undefined;
  const p0 = strPos[0];
  if (strPos.length === 1 && p0 !== undefined) {
    if (["main", "temp"].includes(cleanAnalyzeSchemaToken(p0).toLowerCase())) {
      posSchema = p0;
    } else {
      posTable = p0;
    }
    return { posTable, posSchema };
  }
  const p1 = strPos[1];
  if (strPos.length === 2 && p0 !== undefined && p1 !== undefined) {
    const clean0 = cleanAnalyzeSchemaToken(p0);
    const clean1 = cleanAnalyzeSchemaToken(p1);
    const is0Schema = ["main", "temp"].includes(clean0.toLowerCase());
    const is1Schema = ["main", "temp"].includes(clean1.toLowerCase());
    if (
      (is0Schema && !is1Schema) ||
      (!is1Schema && !clean0.includes(".") && clean1.includes("."))
    ) {
      return { posTable: p1, posSchema: p0 };
    }
    return { posTable: p0, posSchema: p1 };
  }
  return { posTable, posSchema };
}

/** Resolve `analyze` positional strings + merged options while gating `(str, opts)` to `main`/`temp`. */
export function resolveAnalyzePositionalsAndOptions(
  positionals: readonly unknown[],
  opts: Record<string, unknown>,
): BackupAnalyzeMergeResult {
  if (positionals.length > 2) {
    return {
      ok: false,
      error:
        "Too many positional arguments for method: analyze. Expected at most 2 positional arguments plus an optional options object.",
    };
  }
  if (positionals.length === 0) {
    return { ok: true, record: opts };
  }
  if (positionals.some((p) => typeof p !== "string")) {
    if (
      positionals.length === 1 &&
      !hasAnyKeyInSet(opts, ANALYZE_ALL_KEYS_SET)
    ) {
      defineSafeBackupAnalyzeProp(opts, "table", positionals[0]);
      return { ok: true, record: opts };
    }
    return {
      ok: false,
      error:
        "Invalid positional argument for method: analyze. Expected string table or schema.",
    };
  }

  const { posTable, posSchema } = classifyAnalyzePositionals(
    positionals as readonly string[],
  );

  if (
    posTable !== undefined &&
    !groupMatchesPositional("table", posTable, opts, ANALYZE_TABLE_KEYS_SET)
  ) {
    return {
      ok: false,
      error:
        "Conflicting positional and options 'table' values: specify only one table or ensure they match",
    };
  }
  if (
    posSchema !== undefined &&
    !groupMatchesPositional("schema", posSchema, opts, ANALYZE_SCHEMA_KEYS_SET)
  ) {
    return {
      ok: false,
      error:
        "Conflicting positional and options 'schema' values: specify only one schema or ensure they match",
    };
  }

  if (posTable !== undefined && !hasAnyKeyInSet(opts, ANALYZE_TABLE_KEYS_SET)) {
    defineSafeBackupAnalyzeProp(opts, "table", posTable);
  }
  if (posSchema !== undefined && !hasAnyKeyInSet(opts, ANALYZE_SCHEMA_KEYS_SET)) {
    defineSafeBackupAnalyzeProp(opts, "schema", posSchema);
  }
  return { ok: true, record: opts };
}
