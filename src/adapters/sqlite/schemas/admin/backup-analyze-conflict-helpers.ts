/**
 * Shared Conflict-Group Metadata & Alias Deduplication Helpers for Backup & Analyze
 *
 * Kept free of Zod and sibling preprocess module imports so both Direct MCP
 * and Code Mode preprocessors/schemas can enforce alias conflict rejection
 * without circular ESM dependencies.
 */

import { isRecord } from "../../../../utils/type-guards.js";

/** Structural conflict-group descriptor matching `PragmaAliasConflictGroup`. */
export interface BackupAnalyzeConflictGroup {
  canonicalKey: string;
  aliasKeys: readonly string[];
  label: string;
}

export const BACKUP_DIRECT_ALIAS_MAP: Record<string, string> = {
  backupPath: "targetPath",
  outputPath: "targetPath",
  filePath: "targetPath",
  filepath: "targetPath",
  path: "targetPath",
  file: "targetPath",
  destination: "targetPath",
  dest: "targetPath",
};

export const BACKUP_DIRECT_ALIAS_KEYS = Object.keys(BACKUP_DIRECT_ALIAS_MAP);
export const BACKUP_DIRECT_KEYS = [
  "targetPath",
  ...BACKUP_DIRECT_ALIAS_KEYS,
] as const;

export const BACKUP_DIRECT_CONFLICT_GROUPS: readonly BackupAnalyzeConflictGroup[] =
  [
    {
      canonicalKey: "targetPath",
      aliasKeys: BACKUP_DIRECT_ALIAS_KEYS,
      label: "targetPath",
    },
  ];

export const BACKUP_ALIAS_KEYS = [
  "backupPath",
  "backup_path",
  "outputPath",
  "output_path",
  "filePath",
  "file_path",
  "filepath",
  "path",
  "file",
  "destination",
  "dest",
  "target_path",
] as const;

export const BACKUP_ALL_KEYS = ["targetPath", ...BACKUP_ALIAS_KEYS] as const;

export const BACKUP_ALIAS_MAP = {
  backupPath: "targetPath",
  backup_path: "targetPath",
  outputPath: "targetPath",
  output_path: "targetPath",
  filePath: "targetPath",
  file_path: "targetPath",
  filepath: "targetPath",
  path: "targetPath",
  file: "targetPath",
  destination: "targetPath",
  dest: "targetPath",
  target_path: "targetPath",
} as const;

export const BACKUP_CONFLICT_GROUPS: readonly BackupAnalyzeConflictGroup[] = [
  {
    canonicalKey: "targetPath",
    aliasKeys: BACKUP_ALIAS_KEYS,
    label: "targetPath",
  },
];

export const ANALYZE_DIRECT_TBL_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  tbl: "table",
  target: "table",
  index: "table",
  indexName: "table",
  name: "table",
};

export const ANALYZE_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const ANALYZE_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...ANALYZE_DIRECT_TBL_ALIAS_MAP,
  ...ANALYZE_DIRECT_SCH_ALIAS_MAP,
};

export const ANALYZE_DIRECT_TBL_ALIASES = Object.keys(
  ANALYZE_DIRECT_TBL_ALIAS_MAP,
);
export const ANALYZE_DIRECT_SCH_ALIASES = Object.keys(
  ANALYZE_DIRECT_SCH_ALIAS_MAP,
);
export const ANALYZE_DIRECT_KEYS = [
  "table",
  ...ANALYZE_DIRECT_TBL_ALIASES,
  "schema",
  ...ANALYZE_DIRECT_SCH_ALIASES,
] as const;

export const ANALYZE_DIRECT_CONFLICT_GROUPS: readonly BackupAnalyzeConflictGroup[] =
  [
    {
      canonicalKey: "table",
      aliasKeys: ANALYZE_DIRECT_TBL_ALIASES,
      label: "table",
    },
    {
      canonicalKey: "schema",
      aliasKeys: ANALYZE_DIRECT_SCH_ALIASES,
      label: "schema",
    },
  ];

export const ADMIN_TBL_KEYS = [
  "table",
  "tableName",
  "table_name",
  "tbl",
  "target",
  "index",
  "indexName",
  "index_name",
  "name",
] as const;

export const ADMIN_SCH_KEYS = ["schema", "database", "db", "alias"] as const;

export const ADMIN_TBL_ALIAS_MAP = {
  tableName: "table",
  table_name: "table",
  tbl: "table",
  target: "table",
  index: "table",
  indexName: "table",
  index_name: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
} as const;

export const ANALYZE_CONFLICT_GROUPS: readonly BackupAnalyzeConflictGroup[] = [
  {
    canonicalKey: "table",
    aliasKeys: ADMIN_TBL_KEYS.slice(1),
    label: "table",
  },
  {
    canonicalKey: "schema",
    aliasKeys: ADMIN_SCH_KEYS.slice(1),
    label: "schema",
  },
];

/** Remove alias keys whose normalized string value matches the canonical string field. */
export function deduplicateMatchingAliasesByNormalizer(
  obj: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
  normalizeValue: (val: unknown) => unknown,
): void {
  const canon = normalizeValue(obj[canonicalKey]);
  if (typeof canon !== "string" || canon.trim() === "") {
    return;
  }
  const trimmedCanon = canon.trim();
  for (const k of aliasKeys) {
    if (k === canonicalKey || !(k in obj)) {
      continue;
    }
    const aliasVal = normalizeValue(obj[k]);
    if (typeof aliasVal === "string" && aliasVal.trim() === trimmedCanon) {
      Reflect.deleteProperty(obj, k);
    }
  }
}

/** Copy plain object omitting `null`/`undefined` values on documented known keys. */
export function omitNullishKnownAdminKeys(
  obj: Record<string, unknown>,
  knownKeys: readonly string[],
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if ((v === null || v === undefined) && knownKeys.includes(k)) {
      continue;
    }
    Object.defineProperty(result, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}

/**
 * Move non-nullish Code Mode aliases onto their canonical keys only when the
 * canonical key is `undefined`, preserving conflicting/quoted-empty overrides.
 */
export function moveCodeModeAliases(
  val: unknown,
  aliasMap: Record<string, string>,
): unknown {
  if (!isRecord(val)) {
    return val;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    Object.defineProperty(copy, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  for (const [alias, canonical] of Object.entries(aliasMap)) {
    if (!(alias in copy) || copy[alias] === undefined) {
      continue;
    }
    if (copy[canonical] === undefined) {
      Object.defineProperty(copy, canonical, {
        value: copy[alias],
        enumerable: true,
        writable: true,
        configurable: true,
      });
      Reflect.deleteProperty(copy, alias);
    } else if (Object.is(copy[alias], copy[canonical])) {
      Reflect.deleteProperty(copy, alias);
    }
  }
  return copy;
}
