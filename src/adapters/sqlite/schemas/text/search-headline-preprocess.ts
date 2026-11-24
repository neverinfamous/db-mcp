/**
 * Preprocessing & Alias Normalization for `sqlite_fts_headline` (Code Mode).
 *
 * Cycle-free Code Mode preprocessor (no imports from `tools/` or `codemode/`).
 * Unwraps tuple/Map/Set Code Mode payloads, normalizes snake_case and alias keys
 * with canonical-first precedence, unwraps single-element column arrays/Sets,
 * derives qualified tables from columns when omitted, strips consumed aliases
 * for `.strict()` validation, and rejects non-plain JavaScript objects.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetLike } from "../schema-container-guards.js";
import {
  FTS_HEADLINE_CONSUMED_KEYS,
  FTS_HEADLINE_SNAKE_TO_CAMEL,
  INVALID_FTS_HEADLINE_INPUT,
} from "./search-headline-direct-preprocess.js";
import { unwrapFtsHeadlineCodeModeContainer } from "./search-headline-unwrap.js";
import {
  normalizeFtsRecordKeys,
  omitFtsKeys,
} from "../fts/rebuild-preprocess.js";
import { omitNullValue } from "../fts/search-preprocess.js";
import { hasCodeModeDirtySearchValue } from "./search-advanced-hybrid-codemode-helpers.js";
import {
  deriveTableFromQualifiedColumn,
  pickAliasValue,
  unwrapSingleElement,
} from "./search-helpers.js";

export { INVALID_FTS_HEADLINE_INPUT };

function unwrapHeadlineColumnValue(rawVal: unknown): unknown {
  const unwrapped = isSetLike(rawVal) ? Array.from(rawVal) : rawVal;
  if (typeof unwrapped === "string") {
    const trimmed = unwrapped.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.length === 1 && typeof parsed[0] === "string"
            ? parsed[0]
            : parsed.length === 0
              ? ""
              : parsed;
        }
      } catch {
        return unwrapped;
      }
    }
    return unwrapped;
  }
  if (Array.isArray(unwrapped)) {
    return unwrapped.length === 1 && typeof unwrapped[0] === "string"
      ? unwrapped[0]
      : unwrapped.length === 0
        ? ""
        : unwrapped;
  }
  return unwrapped;
}

function pickNullishAlias(...vals: unknown[]): unknown {
  for (const val of vals) {
    if (val !== undefined && val !== null) {
      return val;
    }
  }
  return undefined;
}

function resolveHeadlineCoreAliases(
  normalized: Record<string, unknown>,
  rest: Record<string, unknown>,
): void {
  let effectiveTable = pickAliasValue(
    unwrapSingleElement(normalized["table"]),
    unwrapSingleElement(normalized["tableName"]),
    unwrapSingleElement(normalized["ftsTable"]),
    unwrapSingleElement(normalized["name"]),
    unwrapSingleElement(normalized["tbl"]),
  );

  let columnVal = pickAliasValue(
    unwrapHeadlineColumnValue(normalized["column"]),
    unwrapHeadlineColumnValue(normalized["columnName"]),
    unwrapHeadlineColumnValue(normalized["col"]),
    unwrapHeadlineColumnValue(normalized["field"]),
    unwrapHeadlineColumnValue(normalized["columns"]),
    unwrapHeadlineColumnValue(normalized["columnNames"]),
    unwrapHeadlineColumnValue(normalized["cols"]),
    unwrapHeadlineColumnValue(normalized["fields"]),
  );

  // Only derive `table` from a qualified `column` when `table` was omitted
  // so dotted table names (e.g. `"dot.fts"`) stay intact when `column` is absent.
  if (
    (effectiveTable === undefined || effectiveTable === null) &&
    typeof columnVal === "string" &&
    columnVal.includes(".")
  ) {
    const derived = deriveTableFromQualifiedColumn(undefined, columnVal);
    effectiveTable = derived.table;
    columnVal = derived.column;
  }

  const tableVal = omitNullValue(effectiveTable);
  const resolvedColumnVal = omitNullValue(columnVal);
  const schemaVal = omitNullValue(
    pickAliasValue(
      unwrapSingleElement(normalized["schema"]),
      unwrapSingleElement(normalized["database"]),
      unwrapSingleElement(normalized["db"]),
      unwrapSingleElement(normalized["alias"]),
    ),
  );
  const queryVal = omitNullValue(
    pickAliasValue(
      unwrapSingleElement(normalized["query"]),
      unwrapSingleElement(normalized["search"]),
      unwrapSingleElement(normalized["searchTerm"]),
      unwrapSingleElement(normalized["term"]),
      unwrapSingleElement(normalized["q"]),
      unwrapSingleElement(normalized["text"]),
      unwrapSingleElement(normalized["match"]),
    ),
  );

  if (tableVal !== undefined) rest["table"] = tableVal;
  if (schemaVal !== undefined) rest["schema"] = schemaVal;
  if (queryVal !== undefined) rest["query"] = queryVal;
  if (resolvedColumnVal !== undefined) rest["column"] = resolvedColumnVal;
}

function resolveHeadlineOptionAliases(
  normalized: Record<string, unknown>,
  rest: Record<string, unknown>,
): void {
  // Preserve intentional empty markers (`startSel: ""`, `stopSel: ""`) while
  // still allowing `null` to fall back to aliases or defaults.
  const startSelVal = omitNullValue(
    pickNullishAlias(
      unwrapSingleElement(normalized["startSel"]),
      unwrapSingleElement(normalized["startMarker"]),
      unwrapSingleElement(normalized["openTag"]),
      unwrapSingleElement(normalized["startTag"]),
    ),
  );
  const stopSelVal = omitNullValue(
    pickNullishAlias(
      unwrapSingleElement(normalized["stopSel"]),
      unwrapSingleElement(normalized["stopMarker"]),
      unwrapSingleElement(normalized["endSel"]),
      unwrapSingleElement(normalized["closeTag"]),
      unwrapSingleElement(normalized["stopTag"]),
    ),
  );
  const snippetWordsVal = omitNullValue(
    pickAliasValue(
      normalized["snippetWords"],
      normalized["maxWords"],
      normalized["maxTokens"],
      normalized["words"],
      normalized["tokens"],
      normalized["snippetTokens"],
      normalized["contextWords"],
    ),
  );
  const limitVal = omitNullValue(
    pickAliasValue(
      unwrapSingleElement(normalized["limit"]),
      unwrapSingleElement(normalized["maxResults"]),
      unwrapSingleElement(normalized["maxRows"]),
      unwrapSingleElement(normalized["topK"]),
    ),
  );
  const offsetVal = omitNullValue(
    pickAliasValue(
      unwrapSingleElement(normalized["offset"]),
      unwrapSingleElement(normalized["skip"]),
    ),
  );
  const includeRowDataVal = omitNullValue(
    pickAliasValue(
      unwrapSingleElement(normalized["includeRowData"]),
      unwrapSingleElement(normalized["includeRow"]),
      unwrapSingleElement(normalized["returnRowData"]),
      unwrapSingleElement(normalized["fullRow"]),
    ),
  );

  if (startSelVal !== undefined) rest["startSel"] = startSelVal;
  if (stopSelVal !== undefined) rest["stopSel"] = stopSelVal;
  if (snippetWordsVal !== undefined) rest["snippetWords"] = snippetWordsVal;
  if (limitVal !== undefined) rest["limit"] = limitVal;
  if (offsetVal !== undefined) rest["offset"] = offsetVal;
  if (includeRowDataVal !== undefined) {
    rest["includeRowData"] = includeRowDataVal;
  }
}

/** Preprocess `sqlite_fts_headline` Code Mode input before strict post-preprocess validation. */
export function preprocessFtsHeadlineInput(rawVal: unknown): unknown {
  if (hasCodeModeDirtySearchValue(rawVal, false)) {
    return INVALID_FTS_HEADLINE_INPUT;
  }
  if (rawVal === undefined || rawVal === null) {
    return {};
  }

  const unwrapped = unwrapFtsHeadlineCodeModeContainer(rawVal);
  if (hasCodeModeDirtySearchValue(unwrapped, false)) {
    return INVALID_FTS_HEADLINE_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const normalized = normalizeFtsRecordKeys(
    unwrapped,
    FTS_HEADLINE_SNAKE_TO_CAMEL,
  );
  const rest = omitFtsKeys(normalized, FTS_HEADLINE_CONSUMED_KEYS);
  resolveHeadlineCoreAliases(normalized, rest);
  resolveHeadlineOptionAliases(normalized, rest);

  return hasCodeModeDirtySearchValue(rest, false)
    ? INVALID_FTS_HEADLINE_INPUT
    : rest;
}
