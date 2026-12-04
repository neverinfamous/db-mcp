/**
 * Sentiment Analysis Input Preprocessing
 *
 * Dual-schema preprocessor normalizing alias keys, snake_case variants,
 * single-item collections, qualified table/column shorthands, and polymorphic
 * WHERE inputs before strict post-preprocess validation.
 */

import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import {
  isMapInstance,
  isSetInstance,
  mapToCleanRecord,
} from "./regex-codemode-helpers.js";
import { copySafeOwnRegexProps } from "./regex-direct-preprocess.js";
import {
  isNumericLikeArg,
  isTrailingOptionsObject,
  isWhereStringLocal,
} from "./replace-trim-codemode-helpers.js";
import { hasCodeModeDirtySearchValue } from "./search-advanced-hybrid-codemode-helpers.js";
import { INVALID_SENTIMENT_INPUT } from "./search-sentiment-direct-preprocess.js";
import {
  deriveTableFromQualifiedColumn,
  normalizeWherePolymorphism,
  pickAliasValue,
  qualifyWithSchema,
  unwrapSingleColumnValue,
} from "./search-helpers.js";

export { INVALID_SENTIMENT_INPUT };

const SENTIMENT_OPTION_KEYS = new Set<string>([
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "columns",
  "columnNames",
  "column_names",
  "cols",
  "fields",
  "schema",
  "database",
  "db",
  "alias",
  "text",
  "returnWords",
  "return_words",
  "words",
  "includeWords",
  "include_words",
  "matchedWords",
  "matched_words",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where_clause",
  "where",
  "limit",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
  "offset",
  "skip",
]);

function normalizeCamelCaseKeys(
  val: Record<string, unknown>,
): Record<string, unknown> {
  const res: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (!k.includes("_")) {
      res[k] = v;
    }
  }
  for (const [k, v] of Object.entries(val)) {
    if (!k.includes("_")) continue;
    const camel = k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase());
    res[camel] ??= v;
  }
  return res;
}

function mapPositionalSentimentTuple(
  args: unknown[],
  explicitTableContext: boolean,
): Record<string, unknown> {
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 && isTrailingOptionsObject(last, SENTIMENT_OPTION_KEYS);
  const posArgs = hasTrailingOpts ? args.slice(0, -1) : args;
  const out: Record<string, unknown> = hasTrailingOpts
    ? copySafeOwnRegexProps(last)
    : {};

  if (posArgs.length === 1 && !explicitTableContext) {
    if (out["text"] === undefined && out["table"] === undefined && out["column"] === undefined) {
      out["text"] = posArgs[0];
    }
    return out;
  }

  if (
    posArgs.length === 2 &&
    !explicitTableContext &&
    typeof posArgs[1] === "boolean" &&
    out["table"] === undefined &&
    out["column"] === undefined
  ) {
    if (out["text"] === undefined) out["text"] = posArgs[0];
    if (out["returnWords"] === undefined) out["returnWords"] = posArgs[1];
    return out;
  }

  if (posArgs[0] !== undefined && out["table"] === undefined) {
    out["table"] = posArgs[0];
  }
  if (posArgs[1] !== undefined && out["column"] === undefined) {
    out["column"] = posArgs[1];
  }

  for (let i = 2; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined || arg === null) continue;
    if (typeof arg === "boolean" && out["returnWords"] === undefined) {
      out["returnWords"] = arg;
    } else if (Array.isArray(arg) && out["conditions"] === undefined) {
      out["conditions"] = arg;
    } else if (isNumericLikeArg(arg)) {
      if (out["limit"] === undefined) {
        out["limit"] = arg;
      } else if (out["offset"] === undefined) {
        out["offset"] = arg;
      }
    } else if (typeof arg === "string") {
      if (isWhereStringLocal(arg) && out["whereClause"] === undefined && out["conditions"] === undefined) {
        out["whereClause"] = arg;
      }
    } else if ((isRecord(arg) || isMapInstance(arg)) && out["conditions"] === undefined) {
      out["conditions"] = arg;
    }
  }
  return out;
}

function unwrapSentimentCodeModeContainer(rawVal: unknown): unknown {
  if (isMapInstance(rawVal)) {
    return mapToCleanRecord(rawVal);
  }
  let tupleArr: unknown[] | undefined;
  let extraProps: Record<string, unknown> | undefined;
  let explicitTableContext = false;

  if (Array.isArray(rawVal)) {
    tupleArr = rawVal;
  } else if (isSetInstance(rawVal)) {
    tupleArr = Array.from(rawVal);
  } else if (isPlainZeroArgObject(rawVal) && isRecord(rawVal)) {
    const tblKey = ["table", "tableName", "table_name", "tbl"].find(
      (k) => k in rawVal,
    );
    if (tblKey !== undefined) {
      const tblVal = rawVal[tblKey];
      const rest = Object.fromEntries(
        Object.entries(rawVal).filter(([k]) => k !== tblKey),
      );
      const hasRest = Object.keys(rest).length > 0;
      const arr = Array.isArray(tblVal)
        ? tblVal
        : isSetInstance(tblVal)
          ? Array.from(tblVal)
          : undefined;
      if (arr !== undefined && (arr.length > 1 || !hasRest)) {
        tupleArr = arr;
        explicitTableContext = true;
        if (hasRest) extraProps = rest;
      } else if (isMapInstance(tblVal)) {
        const mapObj = mapToCleanRecord(tblVal);
        return hasRest ? { ...mapObj, ...rest } : mapObj;
      }
    }
  }

  if (tupleArr === undefined) {
    return rawVal;
  }

  const mergeExtra = (res: unknown): unknown =>
    extraProps !== undefined && isRecord(res) ? { ...res, ...extraProps } : res;

  if (tupleArr.length === 0) {
    return mergeExtra({});
  }
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapInstance(single)) return mergeExtra(mapToCleanRecord(single));
    if (Array.isArray(single) || isSetInstance(single)) {
      return mergeExtra(unwrapSentimentCodeModeContainer(single));
    }
    if (isRecord(single)) return mergeExtra(copySafeOwnRegexProps(single));
    return mergeExtra(
      explicitTableContext ? { table: single } : { text: single },
    );
  }

  const combinedArgs =
    extraProps !== undefined && !isRecord(tupleArr[tupleArr.length - 1])
      ? [...tupleArr, extraProps]
      : tupleArr;
  return mergeExtra(
    mapPositionalSentimentTuple(combinedArgs, explicitTableContext),
  );
}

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

function populateSentimentAliasedFields(res: Record<string, unknown>): void {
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
}

/**
 * Preprocess `sqlite_text_sentiment` Code Mode input before strict post-preprocess validation.
 */
export function preprocessSentimentToolInput(rawVal: unknown): unknown {
  if (hasCodeModeDirtySearchValue(rawVal, false)) {
    return INVALID_SENTIMENT_INPUT;
  }

  const unwrapped = unwrapSentimentCodeModeContainer(rawVal);
  if (hasCodeModeDirtySearchValue(unwrapped, false)) {
    return INVALID_SENTIMENT_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const normalized = normalizeCamelCaseKeys(copySafeOwnRegexProps(unwrapped));
  const res: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(normalized)) {
    if (v === null && SENTIMENT_OPTIONAL_NULLABLE_KEYS.has(k)) {
      continue;
    }
    res[k] = v;
  }
  for (const numKey of ["limit", "maxResults", "maxRows", "topK", "offset", "skip"] as const) {
    const numVal = res[numKey];
    if (typeof numVal === "number" && Object.is(numVal, -0)) {
      res[numKey] = 0;
    }
  }

  populateSentimentAliasedFields(res);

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
