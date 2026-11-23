/**
 * Dual-Schema Input Preprocessing & Conflict Validation for
 * `sqlite_index_stats` and `sqlite_pragma_database_list`.
 *
 * Isolates non-plain-object guards, container unwrapping, null/blank field
 * stripping, literal-vs-Code-Mode alias resolution, and positive/inverted
 * boolean conflict checking so registration schemas remain pure `.strict()`
 * `ZodObject` definitions.
 */

import type { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { isDisallowedAdminPrimitive } from "./admin-input-guards.js";
import { moveCodeModeAliases } from "./backup-analyze-conflict-helpers.js";
import { preprocessDirectPlainAliasRecord } from "./backup-analyze-direct-preprocess.js";
import {
  INVALID_ADMIN_INPUT,
  stripBlankAliasGroups,
} from "./backup-analyze-preprocess.js";
import {
  coerceOptimizeBoolean,
  omitNullAndUndefinedKeys,
  preparePlainAdminObject,
} from "./integrity-optimize-preprocess.js";
import { deduplicateMatchingDirectStringAliases } from "./pragma-direct-preprocess.js";
import {
  deduplicateMatchingCodeModeStringAliases,
  rejectConflictingPragmaAliases,
  type PragmaAliasConflictGroup,
} from "./pragma-preprocess.js";

const INDEX_STATS_DIRECT_TBL_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  tbl: "table",
  target: "table",
  name: "table",
};

const INDEX_STATS_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

const INDEX_STATS_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...INDEX_STATS_DIRECT_TBL_ALIAS_MAP,
  ...INDEX_STATS_DIRECT_SCH_ALIAS_MAP,
  excludeSystem: "excludeSystemIndexes",
};

const INDEX_STATS_DIRECT_TBL_ALIASES = Object.keys(
  INDEX_STATS_DIRECT_TBL_ALIAS_MAP,
);
const INDEX_STATS_DIRECT_SCH_ALIASES = Object.keys(
  INDEX_STATS_DIRECT_SCH_ALIAS_MAP,
);
const INDEX_STATS_DIRECT_INCLUDE_KEYS = [
  "includeSystemIndexes",
  "includeSystem",
] as const;

const INDEX_STATS_DIRECT_KEYS = [
  "table",
  ...INDEX_STATS_DIRECT_TBL_ALIASES,
  "schema",
  ...INDEX_STATS_DIRECT_SCH_ALIASES,
  "excludeSystemIndexes",
  "excludeSystem",
  ...INDEX_STATS_DIRECT_INCLUDE_KEYS,
] as const;

export const INDEX_STATS_DIRECT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "table",
      aliasKeys: INDEX_STATS_DIRECT_TBL_ALIASES,
      label: "table",
    },
    {
      canonicalKey: "schema",
      aliasKeys: INDEX_STATS_DIRECT_SCH_ALIASES,
      label: "schema",
    },
  ];

const INDEX_STATS_TBL_KEYS = [
  "table",
  "tableName",
  "table_name",
  "tbl",
  "target",
  "name",
] as const;

const INDEX_STATS_SCH_KEYS = ["schema", "database", "db", "alias"] as const;

const INDEX_STATS_EXCLUDE_ALIASES = [
  "excludeSystem",
  "exclude_system",
  "exclude_system_indexes",
] as const;

const INDEX_STATS_EXCLUDE_KEYS = [
  "excludeSystemIndexes",
  ...INDEX_STATS_EXCLUDE_ALIASES,
] as const;

const INDEX_STATS_INCLUDE_KEYS = [
  "includeSystemIndexes",
  "include_system_indexes",
  "includeSystem",
  "include_system",
] as const;

const INDEX_STATS_OPTIONAL_KEYS = [
  ...INDEX_STATS_TBL_KEYS,
  ...INDEX_STATS_SCH_KEYS,
  ...INDEX_STATS_EXCLUDE_KEYS,
  ...INDEX_STATS_INCLUDE_KEYS,
] as const;

const INDEX_STATS_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  tbl: "table",
  target: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  excludeSystem: "excludeSystemIndexes",
  exclude_system: "excludeSystemIndexes",
  exclude_system_indexes: "excludeSystemIndexes",
  include_system_indexes: "includeSystemIndexes",
  include_system: "includeSystem",
};

export const INDEX_STATS_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] = [
  {
    canonicalKey: "table",
    aliasKeys: INDEX_STATS_TBL_KEYS.slice(1),
    label: "table",
  },
  {
    canonicalKey: "schema",
    aliasKeys: INDEX_STATS_SCH_KEYS.slice(1),
    label: "schema",
  },
];

function defineOwnProp(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function resolveAndDeduplicateBoolAliases(
  resolved: Record<string, unknown>,
  excludeAliasKeys: readonly string[],
  includeKeys: readonly string[],
  coerceBool: (val: unknown) => unknown,
): void {
  if (resolved["excludeSystemIndexes"] === undefined) {
    for (const k of includeKeys) {
      if (!(k in resolved) || resolved[k] === undefined) {
        continue;
      }
      const coerced = coerceBool(resolved[k]);
      if (typeof coerced === "boolean") {
        defineOwnProp(resolved, "excludeSystemIndexes", !coerced);
      }
      break;
    }
  }

  const canonCoerced =
    resolved["excludeSystemIndexes"] !== undefined
      ? coerceBool(resolved["excludeSystemIndexes"])
      : undefined;
  if (typeof canonCoerced !== "boolean") {
    return;
  }

  for (const k of excludeAliasKeys) {
    if (k in resolved) {
      const aliasCoerced = coerceBool(resolved[k]);
      if (typeof aliasCoerced === "boolean" && aliasCoerced === canonCoerced) {
        Reflect.deleteProperty(resolved, k);
      }
    }
  }
  for (const k of includeKeys) {
    if (k in resolved) {
      const aliasCoerced = coerceBool(resolved[k]);
      if (
        typeof aliasCoerced === "boolean" &&
        !aliasCoerced === canonCoerced
      ) {
        Reflect.deleteProperty(resolved, k);
      }
    }
  }
}

/**
 * Reject conflicting non-nullish aliases across `table`, `schema`, and positive/inverted
 * `excludeSystemIndexes` / `includeSystemIndexes` boolean fields.
 */
export function rejectConflictingIndexStatsAliases(
  data: unknown,
  ctx: z.RefinementCtx,
  isCodeMode: boolean,
): void {
  rejectConflictingPragmaAliases(
    data,
    ctx,
    isCodeMode
      ? INDEX_STATS_CONFLICT_GROUPS
      : INDEX_STATS_DIRECT_CONFLICT_GROUPS,
  );
  if (!isRecord(data)) {
    return;
  }
  const canonicalExclude = data["excludeSystemIndexes"];
  if (typeof canonicalExclude !== "boolean") {
    return;
  }
  const excludeAliases = isCodeMode
    ? INDEX_STATS_EXCLUDE_ALIASES
    : (["excludeSystem"] as const);
  const includeAliases = isCodeMode
    ? INDEX_STATS_INCLUDE_KEYS
    : INDEX_STATS_DIRECT_INCLUDE_KEYS;

  for (const alias of excludeAliases) {
    const aliasVal = data[alias];
    if (typeof aliasVal === "boolean" && aliasVal !== canonicalExclude) {
      ctx.addIssue({
        code: "custom",
        path: [alias],
        message: `Conflicting ${alias} and excludeSystemIndexes values: specify only one excludeSystemIndexes setting or ensure aliases match`,
      });
    }
  }
  for (const alias of includeAliases) {
    const aliasVal = data[alias];
    if (typeof aliasVal === "boolean" && !aliasVal !== canonicalExclude) {
      ctx.addIssue({
        code: "custom",
        path: [alias],
        message: `Conflicting ${alias} and excludeSystemIndexes values: specify only one excludeSystemIndexes setting or ensure aliases match`,
      });
    }
  }
}

/**
 * Direct MCP preprocessor for `sqlite_index_stats`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`/containers/
 * non-plain objects/Symbols/`__proto__`/`constructor`/`prototype`/cycles and undocumented
 * `snake_case` keys, resolves documented aliases literally, and preserves conflicting
 * positive/inverted boolean aliases for `.superRefine(...)` rejection.
 */
export function preprocessIndexStatsDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const resolved = preprocessDirectPlainAliasRecord(
    rawVal,
    INDEX_STATS_DIRECT_KEYS,
    INDEX_STATS_DIRECT_ALIAS_MAP,
    [
      { canonicalKey: "table", aliasKeys: INDEX_STATS_DIRECT_TBL_ALIASES },
      { canonicalKey: "schema", aliasKeys: INDEX_STATS_DIRECT_SCH_ALIASES },
    ],
  );
  if (!isRecord(resolved)) {
    return resolved;
  }
  deduplicateMatchingDirectStringAliases(
    resolved,
    "table",
    INDEX_STATS_DIRECT_TBL_ALIASES,
  );
  deduplicateMatchingDirectStringAliases(
    resolved,
    "schema",
    INDEX_STATS_DIRECT_SCH_ALIASES,
  );
  resolveAndDeduplicateBoolAliases(
    resolved,
    ["excludeSystem"],
    INDEX_STATS_DIRECT_INCLUDE_KEYS,
    (v) => (typeof v === "boolean" ? v : INVALID_ADMIN_INPUT),
  );
  return resolved;
}

/**
 * Code Mode preprocessor for `sqlite_index_stats`:
 * Rejects non-plain objects/Symbols/forbidden own keys/dirty containers/cycles,
 * resolves documented + `snake_case` aliases without overwriting conflicts or
 * quoted-empty values, and preserves conflicting booleans for `.superRefine(...)` rejection.
 */
export const preprocessIndexStatsInput = (rawVal: unknown): unknown => {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const safeObj = preparePlainAdminObject(rawVal);
  if (!isRecord(safeObj)) {
    return safeObj;
  }
  const cleaned = omitNullAndUndefinedKeys(safeObj, INDEX_STATS_OPTIONAL_KEYS);
  if (!isRecord(cleaned)) {
    return cleaned;
  }
  for (const key of [...INDEX_STATS_EXCLUDE_KEYS, ...INDEX_STATS_INCLUDE_KEYS]) {
    if (key in cleaned && coerceOptimizeBoolean(cleaned[key]) === undefined) {
      Reflect.deleteProperty(cleaned, key);
    }
  }
  const pre = stripBlankAliasGroups(cleaned, [
    INDEX_STATS_TBL_KEYS,
    INDEX_STATS_SCH_KEYS,
  ]);
  const resolved = moveCodeModeAliases(pre, INDEX_STATS_ALIAS_MAP);
  if (!isRecord(resolved)) {
    return resolved;
  }
  deduplicateMatchingCodeModeStringAliases(
    resolved,
    "table",
    INDEX_STATS_TBL_KEYS,
  );
  deduplicateMatchingCodeModeStringAliases(
    resolved,
    "schema",
    INDEX_STATS_SCH_KEYS,
  );
  resolveAndDeduplicateBoolAliases(
    resolved,
    INDEX_STATS_EXCLUDE_ALIASES,
    INDEX_STATS_INCLUDE_KEYS,
    coerceOptimizeBoolean,
  );
  return resolved;
};

/** Preprocess handler input for `sqlite_pragma_database_list`: accept `undefined` as `{}` and reject non-plain objects. */
export const preprocessPragmaDatabaseListInput = (rawVal: unknown): unknown => {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  return preparePlainAdminObject(rawVal);
};
