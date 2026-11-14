/**
 * Sentiment Analysis Input Preprocessing
 *
 * Dual-schema preprocessor normalizing alias keys, snake_case variants,
 * single-item collections, qualified table/column shorthands, and polymorphic
 * WHERE inputs before strict post-preprocess validation.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  preprocessTextToolParams,
  SENTIMENT_PARAM_ALIASES,
  unwrapTextTupleOrMapParams,
} from "../../tools/text/helpers-preprocess-core.js";
import { hasNonPlainObjectValue } from "./regex-preprocess.js";
import {
  deriveTableFromQualifiedColumn,
  normalizeWherePolymorphism,
  pickAliasValue,
  qualifyWithSchema,
  unwrapSingleColumnValue,
} from "./search-helpers.js";

/** Sentinel value emitted when input contains non-plain JS objects (`Date`, `RegExp`, TypedArray, `ArrayBuffer`). */
export const INVALID_SENTIMENT_INPUT = Symbol("INVALID_SENTIMENT_INPUT");

const SENTIMENT_OPTIONAL_NULLABLE_KEYS = new Set([
  "table",
  "tableName",
  "name",
  "tbl",
  "column",
  "columnName",
  "col",
  "field",
  "columns",
  "columnNames",
  "cols",
  "fields",
  "schema",
  "database",
  "db",
  "alias",
  "text",
  "returnWords",
  "words",
  "includeWords",
  "matchedWords",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
  "limit",
  "maxResults",
  "maxRows",
  "topK",
  "offset",
  "skip",
]);

const SENTIMENT_CONSUMED_ALIASES = [
  "tableName",
  "name",
  "tbl",
  "columnName",
  "col",
  "field",
  "columns",
  "columnNames",
  "cols",
  "fields",
  "database",
  "db",
  "alias",
  "words",
  "includeWords",
  "matchedWords",
  "maxResults",
  "maxRows",
  "topK",
  "skip",
  "condition",
  "filter",
  "where",
] as const;

function omitKeys(
  target: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const excluded = new Set(keys);
  return Object.fromEntries(
    Object.entries(target).filter(
      ([key, value]) => !excluded.has(key) && value !== undefined,
    ),
  );
}

/**
 * Preprocess `sqlite_text_sentiment` input before strict post-preprocess validation.
 */
export function preprocessSentimentToolInput(rawVal: unknown): unknown {
  if (hasNonPlainObjectValue(rawVal)) {
    return INVALID_SENTIMENT_INPUT;
  }

  const unwrapped = unwrapTextTupleOrMapParams(rawVal, "sentiment");
  if (hasNonPlainObjectValue(unwrapped)) {
    return INVALID_SENTIMENT_INPUT;
  }

  const normalized = preprocessTextToolParams(unwrapped, SENTIMENT_PARAM_ALIASES);
  if (hasNonPlainObjectValue(normalized)) {
    return INVALID_SENTIMENT_INPUT;
  }
  if (!isRecord(normalized)) {
    return normalized;
  }

  const res: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(normalized)) {
    const camelKey = k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase());
    if (v === null && SENTIMENT_OPTIONAL_NULLABLE_KEYS.has(camelKey)) {
      continue;
    }
    if (k === camelKey || !(camelKey in res)) {
      res[camelKey] = v;
    }
  }

  if (res["text"] !== undefined) {
    res["text"] = unwrapSingleColumnValue(res["text"]);
  }

  const rawSchema = unwrapSingleColumnValue(
    pickAliasValue(res["schema"], res["database"], res["db"], res["alias"]),
  );
  const rawTable = unwrapSingleColumnValue(
    pickAliasValue(res["table"], res["tableName"], res["name"], res["tbl"]),
  );
  const rawColumn = unwrapSingleColumnValue(
    pickAliasValue(
      res["column"],
      res["columnName"],
      res["col"],
      res["field"],
      res["columns"],
      res["columnNames"],
      res["cols"],
      res["fields"],
    ),
  );

  const derived =
    res["text"] === undefined
      ? deriveTableFromQualifiedColumn(
          typeof rawTable === "string" && rawTable.trim() === ""
            ? undefined
            : rawTable,
          rawColumn,
        )
      : { table: rawTable, column: rawColumn };

  const tableCandidate =
    derived.table === undefined && rawTable !== undefined
      ? rawTable
      : derived.table;
  const table =
    res["text"] === undefined &&
    typeof rawSchema === "string" &&
    tableCandidate !== undefined
      ? qualifyWithSchema(rawSchema, tableCandidate)
      : tableCandidate;

  res["schema"] = rawSchema;
  res["table"] = table;
  res["column"] = derived.column;
  res["returnWords"] = pickAliasValue(
    res["returnWords"],
    res["words"],
    res["includeWords"],
    res["matchedWords"],
  );
  res["limit"] = pickAliasValue(
    res["limit"],
    res["maxResults"],
    res["maxRows"],
    res["topK"],
  );
  res["offset"] = pickAliasValue(res["offset"], res["skip"]);

  if (res["whereClause"] === undefined || res["whereClause"] === null) {
    delete res["whereClause"];
  }
  if (res["conditions"] === undefined || res["conditions"] === null) {
    delete res["conditions"];
  }

  normalizeWherePolymorphism(res);

  if (res["conditions"] === undefined || res["conditions"] === null) {
    delete res["conditions"];
  }
  if (res["whereClause"] === undefined || res["whereClause"] === null) {
    delete res["whereClause"];
  }

  return omitKeys(res, SENTIMENT_CONSUMED_ALIASES);
}
