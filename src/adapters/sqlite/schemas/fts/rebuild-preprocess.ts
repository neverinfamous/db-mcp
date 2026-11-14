/**
 * Preprocessing & Alias Normalization for `sqlite_fts_rebuild`.
 *
 * Unwraps tuple/Map Code Mode payloads, normalizes canonical/alias keys cleanly,
 * strips consumed aliases for `.strict()` validation, and rejects non-plain JS values.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { unwrapTextTupleOrMapParams } from "../../tools/text/helpers-preprocess-core.js";
import { hasNonPlainObjectValue } from "../text/regex-preprocess.js";
import { pickFtsAlias, unwrapSingleScalar } from "./helpers-and-outputs.js";

export const INVALID_FTS_REBUILD_INPUT = Symbol("INVALID_FTS_REBUILD_INPUT");

export const FTS_TABLE_CANONICAL_AND_ALIASES = [
  "table",
  "tableName",
  "ftsTable",
  "table_name",
  "fts_table",
  "name",
  "tbl",
] as const;

export const FTS_SCHEMA_CANONICAL_AND_ALIASES = [
  "schema",
  "database",
  "db",
  "alias",
] as const;

export const FTS_REBUILD_SNAKE_TO_CAMEL: Readonly<Record<string, string>> = {
  table_name: "tableName",
  fts_table: "ftsTable",
};

/**
 * Normalize recognized snake_case keys onto their camelCase alias names while
 * giving explicit camelCase keys precedence and falling back only on `undefined`/`null`.
 */
export function normalizeFtsRecordKeys(
  raw: Record<string, unknown>,
  snakeToCamel: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.prototype.hasOwnProperty.call(snakeToCamel, key)) {
      normalized[key] = value;
    }
  }
  for (const [key, value] of Object.entries(raw)) {
    const camelKey = snakeToCamel[key];
    if (camelKey === undefined) continue;
    const existing = normalized[camelKey];
    if (existing === undefined || existing === null) {
      normalized[camelKey] = value;
    }
  }
  return normalized;
}

/** Return a shallow clone without specified keys so `.strict()` catches only unrecognized extras. */
export function omitFtsKeys(
  obj: Record<string, unknown>,
  keysToOmit: Iterable<string>,
): Record<string, unknown> {
  const omitSet = new Set(keysToOmit);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (!omitSet.has(key)) {
      out[key] = value;
    }
  }
  return out;
}

/** Extract canonical `table` candidate from normalized record keys. */
export function resolveFtsTableAliasValue(
  normalized: Record<string, unknown>,
): unknown {
  return pickFtsAlias(
    unwrapSingleScalar(normalized["table"]),
    unwrapSingleScalar(normalized["tableName"]),
    unwrapSingleScalar(normalized["ftsTable"]),
    unwrapSingleScalar(normalized["name"]),
    unwrapSingleScalar(normalized["tbl"]),
  );
}

/** Extract canonical `schema` candidate from normalized record keys (`null` -> `undefined`). */
export function resolveFtsSchemaAliasValue(
  normalized: Record<string, unknown>,
): unknown {
  const picked = pickFtsAlias(
    unwrapSingleScalar(normalized["schema"]),
    unwrapSingleScalar(normalized["database"]),
    unwrapSingleScalar(normalized["db"]),
    unwrapSingleScalar(normalized["alias"]),
  );
  return picked === null ? undefined : picked;
}

/** Preprocess `sqlite_fts_rebuild` input before strict post-preprocess validation. */
export function preprocessFtsRebuildInput(rawVal: unknown): unknown {
  if (hasNonPlainObjectValue(rawVal)) {
    return INVALID_FTS_REBUILD_INPUT;
  }
  if (rawVal === undefined || rawVal === null) {
    return {};
  }

  const unwrapped = unwrapTextTupleOrMapParams(rawVal, "ftsRebuild");
  if (hasNonPlainObjectValue(unwrapped)) {
    return INVALID_FTS_REBUILD_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const normalized = normalizeFtsRecordKeys(
    unwrapped,
    FTS_REBUILD_SNAKE_TO_CAMEL,
  );
  const tableVal = resolveFtsTableAliasValue(normalized);
  const schemaVal = resolveFtsSchemaAliasValue(normalized);

  const rest = omitFtsKeys(normalized, [
    ...FTS_TABLE_CANONICAL_AND_ALIASES,
    ...FTS_SCHEMA_CANONICAL_AND_ALIASES,
  ]);

  if (tableVal !== undefined && tableVal !== null) {
    rest["table"] = tableVal;
  }
  if (schemaVal !== undefined) {
    rest["schema"] = schemaVal;
  }

  return rest;
}
