/**
 * Code Mode Multi-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.reindex` and `admin.wal`.
 */

import {
  ADMIN_SCH_KEYS,
  unwrapAdminScalarItem,
} from "../../../../adapters/sqlite/schemas/admin/backup-analyze-preprocess.js";
import {
  ADMIN_SCHEMA_KEYS_SET,
  defineSafeReindexWalProp,
  mergeReindexWalOptionRecords,
  normAction,
  normMode,
  REINDEX_ALL_KEYS_SET,
  REINDEX_TARGET_KEYS,
  REINDEX_TARGET_KEYS_SET,
  stripEnumQuotes,
  VALID_WAL_ACTIONS,
  VALID_WAL_MODES,
  valuesEqualForReindexWalKey,
  WAL_ACTION_KEYS,
  WAL_ACTION_KEYS_SET,
  WAL_ALL_KEYS_SET,
  WAL_MODE_KEYS,
  WAL_MODE_KEYS_SET,
} from "../../../../adapters/sqlite/schemas/admin/reindex-wal-container.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  isMapObj,
  isSetObj,
  mapToSafePlainObject,
} from "./integrity-optimize-shared.js";
import { partitionRecordsAndPositionals } from "./pragma-optimize-helpers.js";
import { isDirtyOrNonPlainReindexWalArg } from "./reindex-wal-single-helpers.js";

const KNOWN_SCHEMAS = new Set(["main", "temp"]);

const unwrapNonNullishSingleSlot = (arg: unknown): unknown => {
  if (typeof arg !== "object" || arg === null) {
    return arg;
  }
  if (Array.isArray(arg)) {
    if (arg.length !== 1) return arg;
    const inner: unknown = arg[0];
    if (
      inner === undefined ||
      inner === null ||
      Array.isArray(inner) ||
      isSetObj(inner)
    ) {
      return arg;
    }
    return isMapObj(inner) ? mapToSafePlainObject(inner) : inner;
  }
  if (isSetObj(arg)) {
    const items = Array.from(arg);
    if (items.length !== 1) return arg;
    const inner: unknown = items[0];
    if (
      inner === undefined ||
      inner === null ||
      Array.isArray(inner) ||
      isSetObj(inner)
    ) {
      return arg;
    }
    return isMapObj(inner) ? mapToSafePlainObject(inner) : inner;
  }
  if (isMapObj(arg)) {
    return mapToSafePlainObject(arg);
  }
  return arg;
};

type PreparedMultiArgs =
  | { earlyReturn: Record<string, unknown> }
  | { records: Record<string, unknown>[]; positionals: unknown[] };

const prepareMultiReindexWalArgs = (
  rawArgs: readonly unknown[],
  fallbackKey: "target" | "action",
): PreparedMultiArgs => {
  for (const raw of rawArgs) {
    if (isDirtyOrNonPlainReindexWalArg(raw)) {
      return { earlyReturn: { [fallbackKey]: raw } };
    }
  }

  const unwrapped = rawArgs.map(unwrapNonNullishSingleSlot);
  for (const item of unwrapped) {
    if (isDirtyOrNonPlainReindexWalArg(item)) {
      return { earlyReturn: { [fallbackKey]: item } };
    }
  }

  const { records, positionals } = partitionRecordsAndPositionals(unwrapped);
  const definedPositionals = positionals.filter(
    (p) => p !== undefined && p !== null,
  );
  if (records.length === 0 && definedPositionals.length === 0) {
    return { earlyReturn: {} };
  }
  return { records, positionals: definedPositionals };
};

const hasAnyKeyInSet = (
  opts: Record<string, unknown>,
  keys: ReadonlySet<string>,
): boolean => {
  for (const k of keys) {
    if (Object.hasOwn(opts, k) && opts[k] !== undefined && opts[k] !== null) {
      return true;
    }
  }
  return false;
};

const groupMatchesPositional = (
  canonKey: string,
  posVal: unknown,
  opts: Record<string, unknown>,
  keys: ReadonlySet<string>,
): boolean => {
  for (const k of keys) {
    if (!Object.hasOwn(opts, k)) continue;
    const v = opts[k];
    if (v === undefined || v === null) continue;
    if (!valuesEqualForReindexWalKey(canonKey, posVal, v)) {
      return false;
    }
  }
  return true;
};

const assertGroupPositionalMatch = (
  canonKey: string,
  posVal: string | undefined,
  opts: Record<string, unknown>,
  keys: ReadonlySet<string>,
): void => {
  if (posVal === undefined) return;
  if (!groupMatchesPositional(canonKey, posVal, opts, keys)) {
    throw new ValidationError(
      `Conflicting positional and options '${canonKey}' values: specify only one ${canonKey} or ensure they match`,
    );
  }
};

const resolveReindexPositionals = (
  positionals: readonly string[],
  opts: Record<string, unknown>,
): { posTarget?: string; posSchema?: string } => {
  if (positionals.length === 0) return {};
  const p0 = positionals[0];
  if (p0 === undefined) return {};
  const s0 = stripEnumQuotes(p0);
  const s0IsKnownSchema = KNOWN_SCHEMAS.has(s0.toLowerCase());

  if (positionals.length === 1) {
    const hasOptSchema = hasAnyKeyInSet(opts, ADMIN_SCHEMA_KEYS_SET);
    const hasOptTarget = hasAnyKeyInSet(opts, REINDEX_TARGET_KEYS_SET);
    if (s0IsKnownSchema) {
      return { posSchema: p0 };
    }
    if (hasOptSchema && !hasOptTarget) {
      return { posTarget: p0 };
    }
    return { posTarget: p0 };
  }

  const p1 = positionals[1];
  if (p1 === undefined) return { posTarget: p0 };
  const s1 = stripEnumQuotes(p1);
  const s1IsKnownSchema = KNOWN_SCHEMAS.has(s1.toLowerCase());
  const isSchemaFirst =
    (s0IsKnownSchema && !s1IsKnownSchema) ||
    (!s1IsKnownSchema && !s0.includes(".") && s1.includes("."));
  return isSchemaFirst
    ? { posSchema: p0, posTarget: p1 }
    : { posTarget: p0, posSchema: p1 };
};

/**
 * Normalize multi-argument Code Mode `sqlite.admin.reindex(...)` calls while
 * rejecting dirty/sparse/nullish containers, non-plain prototypes, Symbols,
 * forbidden own keys, `snake_case` collisions, positional+options overrides,
 * and excess positional arguments.
 */
export function normalizeAdminReindexArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  const prep = prepareMultiReindexWalArgs(rawArgs, "target");
  if ("earlyReturn" in prep) return prep.earlyReturn;

  const merged = mergeReindexWalOptionRecords(
    prep.records,
    REINDEX_ALL_KEYS_SET,
    [REINDEX_TARGET_KEYS, ADMIN_SCH_KEYS],
  );
  if (!merged.ok) throw new ValidationError(merged.error);
  const opts = merged.record;

  if (prep.positionals.length > 2) {
    throw new ValidationError(
      "Too many positional arguments for method: reindex. Expected at most 'target' and 'schema'.",
    );
  }
  const stringPos: string[] = [];
  for (const pos of prep.positionals) {
    if (typeof pos !== "string") {
      throw new ValidationError(
        "Invalid positional argument for method: reindex. Expected string target or schema.",
      );
    }
    stringPos.push(pos);
  }

  const { posTarget, posSchema } = resolveReindexPositionals(stringPos, opts);
  assertGroupPositionalMatch("target", posTarget, opts, REINDEX_TARGET_KEYS_SET);
  assertGroupPositionalMatch("schema", posSchema, opts, ADMIN_SCHEMA_KEYS_SET);

  if (posTarget !== undefined && !hasAnyKeyInSet(opts, REINDEX_TARGET_KEYS_SET)) {
    defineSafeReindexWalProp(opts, "target", posTarget);
  }
  if (posSchema !== undefined && !hasAnyKeyInSet(opts, ADMIN_SCHEMA_KEYS_SET)) {
    defineSafeReindexWalProp(opts, "schema", posSchema);
  }
  return opts;
}

const isOptActionCheckpoint = (opts: Record<string, unknown>): boolean => {
  for (const k of WAL_ACTION_KEYS) {
    if (!Object.hasOwn(opts, k)) continue;
    const raw = unwrapAdminScalarItem(opts[k]);
    if (typeof raw === "string" && normAction(raw) === "checkpoint") {
      return true;
    }
  }
  return false;
};

interface WalPositions {
  posAction?: string;
  posMode?: string;
  posSchema?: string;
}

const assignSingleOtherWalString = (
  u: string,
  state: WalPositions,
  opts: Record<string, unknown>,
): void => {
  const hasAction =
    state.posAction !== undefined || hasAnyKeyInSet(opts, WAL_ACTION_KEYS_SET);
  if (!hasAction) {
    state.posAction = u;
    return;
  }

  const hasOptSchema = hasAnyKeyInSet(opts, ADMIN_SCHEMA_KEYS_SET);
  const hasMode =
    state.posMode !== undefined || hasAnyKeyInSet(opts, WAL_MODE_KEYS_SET);
  const isKnownSch = KNOWN_SCHEMAS.has(stripEnumQuotes(u).toLowerCase());
  const isCheckpoint =
    (state.posAction !== undefined && normAction(state.posAction) === "checkpoint") ||
    isOptActionCheckpoint(opts);

  if (!hasOptSchema) {
    state.posSchema = u;
    return;
  }
  if (
    !isKnownSch &&
    !hasMode &&
    isCheckpoint &&
    !groupMatchesPositional("schema", u, opts, ADMIN_SCHEMA_KEYS_SET)
  ) {
    state.posMode = u;
    return;
  }
  state.posSchema = u;
};

const classifyWalPositionals = (
  positionals: readonly string[],
  opts: Record<string, unknown>,
): WalPositions => {
  const state: WalPositions = {};
  const otherStrings: string[] = [];

  for (const p of positionals) {
    if (VALID_WAL_ACTIONS.has(normAction(p))) {
      if (state.posAction !== undefined) {
        throw new ValidationError(
          "Conflicting positional 'action' values: specify only one action or ensure they match",
        );
      }
      state.posAction = p;
    } else if (VALID_WAL_MODES.has(normMode(p))) {
      if (state.posMode !== undefined) {
        throw new ValidationError(
          "Conflicting positional 'checkpointMode' values: specify only one checkpointMode or ensure they match",
        );
      }
      state.posMode = p;
    } else {
      otherStrings.push(p);
    }
  }

  if (otherStrings.length === 1) {
    const u0 = otherStrings[0];
    if (u0 !== undefined) assignSingleOtherWalString(u0, state, opts);
    return state;
  }
  if (otherStrings.length === 2) {
    const u0 = otherStrings[0];
    const u1 = otherStrings[1];
    if (u0 === undefined || u1 === undefined) return state;
    const isKnownSch0 = KNOWN_SCHEMAS.has(stripEnumQuotes(u0).toLowerCase());
    const isKnownSch1 = KNOWN_SCHEMAS.has(stripEnumQuotes(u1).toLowerCase());
    const hasAction =
      state.posAction !== undefined || hasAnyKeyInSet(opts, WAL_ACTION_KEYS_SET);
    const hasMode =
      state.posMode !== undefined || hasAnyKeyInSet(opts, WAL_MODE_KEYS_SET);

    if (!hasAction) {
      if (isKnownSch0 && !isKnownSch1) {
        state.posSchema = u0;
        state.posAction = u1;
      } else {
        state.posAction = u0;
        state.posSchema = u1;
      }
      return state;
    }
    if (!hasMode) {
      if (isKnownSch1 && !isKnownSch0) {
        state.posMode = u0;
        state.posSchema = u1;
      } else {
        state.posSchema = u0;
        state.posMode = u1;
      }
      return state;
    }
    throw new ValidationError(
      "Conflicting or excess positional arguments for method: wal.",
    );
  }
  if (otherStrings.length >= 3) {
    throw new ValidationError(
      "Too many positional arguments for method: wal. Expected at most 'action', 'checkpointMode', and 'schema'.",
    );
  }
  return state;
};

/**
 * Normalize multi-argument Code Mode `sqlite.admin.wal(...)` calls while
 * rejecting dirty/sparse/nullish containers, non-plain prototypes, Symbols,
 * forbidden own keys, `snake_case` collisions, positional+options overrides,
 * and excess positional arguments.
 */
export function normalizeAdminWalArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  const prep = prepareMultiReindexWalArgs(rawArgs, "action");
  if ("earlyReturn" in prep) return prep.earlyReturn;

  const merged = mergeReindexWalOptionRecords(prep.records, WAL_ALL_KEYS_SET, [
    WAL_ACTION_KEYS,
    WAL_MODE_KEYS,
    ADMIN_SCH_KEYS,
  ]);
  if (!merged.ok) throw new ValidationError(merged.error);
  const opts = merged.record;

  if (prep.positionals.length > 3) {
    throw new ValidationError(
      "Too many positional arguments for method: wal. Expected at most 'action', 'checkpointMode', and 'schema'.",
    );
  }
  const stringPos: string[] = [];
  for (const pos of prep.positionals) {
    if (typeof pos !== "string") {
      throw new ValidationError(
        "Invalid positional argument for method: wal. Expected string action, checkpointMode, or schema.",
      );
    }
    stringPos.push(pos);
  }

  const { posAction, posMode, posSchema } = classifyWalPositionals(
    stringPos,
    opts,
  );
  assertGroupPositionalMatch("action", posAction, opts, WAL_ACTION_KEYS_SET);
  assertGroupPositionalMatch(
    "checkpointMode",
    posMode,
    opts,
    WAL_MODE_KEYS_SET,
  );
  assertGroupPositionalMatch("schema", posSchema, opts, ADMIN_SCHEMA_KEYS_SET);

  if (posAction !== undefined && !hasAnyKeyInSet(opts, WAL_ACTION_KEYS_SET)) {
    defineSafeReindexWalProp(opts, "action", posAction);
  }
  if (posMode !== undefined && !hasAnyKeyInSet(opts, WAL_MODE_KEYS_SET)) {
    defineSafeReindexWalProp(opts, "checkpointMode", posMode);
  }
  if (posSchema !== undefined && !hasAnyKeyInSet(opts, ADMIN_SCHEMA_KEYS_SET)) {
    defineSafeReindexWalProp(opts, "schema", posSchema);
  }
  return opts;
}
