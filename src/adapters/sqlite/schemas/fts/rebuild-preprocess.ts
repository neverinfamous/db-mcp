/**
 * Preprocessing & Alias Normalization for `sqlite_fts_rebuild`.
 *
 * Unwraps tuple/Map Code Mode payloads, normalizes canonical/alias keys cleanly,
 * strips consumed aliases for `.strict()` validation, and rejects non-plain JS values.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { hasCodeModeDirtySearchValue } from "../text/search-advanced-hybrid-codemode-helpers.js";
import { unwrapFtsRebuildCodeModeContainer } from "./codemode-unwrap.js";
import {
  FTS_REBUILD_SNAKE_TO_CAMEL,
  FTS_SCHEMA_CANONICAL_AND_ALIASES,
  FTS_TABLE_CANONICAL_AND_ALIASES,
  INVALID_FTS_REBUILD_INPUT,
  normalizeFtsRecordKeys,
  omitFtsKeys,
} from "./direct-preprocess.js";
import { pickFtsAlias, unwrapSingleScalar } from "./helpers-and-outputs.js";

export {
  FTS_REBUILD_SNAKE_TO_CAMEL,
  FTS_SCHEMA_CANONICAL_AND_ALIASES,
  FTS_TABLE_CANONICAL_AND_ALIASES,
  INVALID_FTS_REBUILD_INPUT,
  normalizeFtsRecordKeys,
  omitFtsKeys,
};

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

/** Preprocess `sqlite_fts_rebuild` Code Mode input before strict post-preprocess validation. */
export function preprocessFtsRebuildInput(rawVal: unknown): unknown {
  if (hasCodeModeDirtySearchValue(rawVal, false)) {
    return INVALID_FTS_REBUILD_INPUT;
  }
  if (rawVal === undefined || rawVal === null) {
    return {};
  }

  const unwrapped = unwrapFtsRebuildCodeModeContainer(rawVal);
  if (hasCodeModeDirtySearchValue(unwrapped, false)) {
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
