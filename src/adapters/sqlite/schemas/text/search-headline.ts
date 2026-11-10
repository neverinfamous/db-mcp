/**
 * FTS Headline Input Schema
 */

import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { unwrapTextTupleOrMapParams } from "../../tools/text/helpers.js";
import {
  coerceBoolean,
  coerceNumber,
  deriveTableFromQualifiedColumn,
  pickAliasValue,
  unwrapSingleElement,
} from "./search-helpers.js";

const FTS_HEADLINE_OPTIONAL_NULLABLE_KEYS = new Set([
  "tableName",
  "ftsTable",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "search",
  "searchTerm",
  "term",
  "q",
  "text",
  "match",
  "column",
  "columnName",
  "col",
  "field",
  "columns",
  "columnNames",
  "cols",
  "fields",
  "startSel",
  "startMarker",
  "openTag",
  "startTag",
  "stopSel",
  "stopMarker",
  "endSel",
  "closeTag",
  "stopTag",
  "snippetWords",
  "maxWords",
  "maxTokens",
  "words",
  "tokens",
  "snippetTokens",
  "contextWords",
  "limit",
  "maxResults",
  "maxRows",
  "topK",
  "offset",
  "skip",
  "includeRowData",
  "includeRow",
  "returnRowData",
  "fullRow",
]);

export const resolveTableAlias = (rawVal: unknown): unknown => {
  const val = unwrapTextTupleOrMapParams(rawVal, "ftsHeadline");
  if (isRecord(val)) {
    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(val)) {
      const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
        letter.toUpperCase(),
      );
      if (value === null && FTS_HEADLINE_OPTIONAL_NULLABLE_KEYS.has(camelKey)) {
        continue;
      }
      if (normalized[camelKey] === undefined) {
        normalized[camelKey] = value;
      }
    }
    const table = unwrapSingleElement(
      pickAliasValue(
        normalized["table"],
        normalized["tableName"],
        normalized["ftsTable"],
        normalized["name"],
        normalized["tbl"],
      ),
    );
    const query = unwrapSingleElement(
      pickAliasValue(
        normalized["query"],
        normalized["search"],
        normalized["searchTerm"],
        normalized["term"],
        normalized["q"],
        normalized["text"],
        normalized["match"],
      ),
    );
    const unwrapSingleColumnValue = (rawVal: unknown): unknown => {
      const unwrapped =
        rawVal instanceof Set ||
        Object.prototype.toString.call(rawVal) === "[object Set]"
          ? Array.from(rawVal as Iterable<unknown>)
          : rawVal;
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
    };
    const rawColumn = pickAliasValue(
      unwrapSingleColumnValue(normalized["column"]),
      unwrapSingleColumnValue(normalized["columnName"]),
      unwrapSingleColumnValue(normalized["col"]),
      unwrapSingleColumnValue(normalized["field"]),
      unwrapSingleColumnValue(normalized["columns"]),
      unwrapSingleColumnValue(normalized["columnNames"]),
      unwrapSingleColumnValue(normalized["cols"]),
      unwrapSingleColumnValue(normalized["fields"]),
    );
    let effectiveTable = table;
    let column = rawColumn;
    if (
      (effectiveTable === undefined || effectiveTable === null) &&
      typeof rawColumn === "string" &&
      rawColumn.includes(".")
    ) {
      const derived = deriveTableFromQualifiedColumn(undefined, rawColumn);
      effectiveTable = derived.table;
      column = derived.column;
    }
    const startSel = unwrapSingleElement(
      normalized["startSel"] ??
        normalized["startMarker"] ??
        normalized["openTag"] ??
        normalized["startTag"],
    );
    const stopSel = unwrapSingleElement(
      normalized["stopSel"] ??
        normalized["stopMarker"] ??
        normalized["endSel"] ??
        normalized["closeTag"] ??
        normalized["stopTag"],
    );
    const snippetWords =
      normalized["snippetWords"] ??
      normalized["maxWords"] ??
      normalized["maxTokens"] ??
      normalized["words"] ??
      normalized["tokens"] ??
      normalized["snippetTokens"] ??
      normalized["contextWords"];
    const includeRowData =
      normalized["includeRowData"] ??
      normalized["includeRow"] ??
      normalized["returnRowData"] ??
      normalized["fullRow"];
    const limit =
      normalized["limit"] ??
      normalized["maxResults"] ??
      normalized["maxRows"] ??
      normalized["topK"];
    const offset = normalized["offset"] ?? normalized["skip"];
    const schema = unwrapSingleElement(
      pickAliasValue(
        normalized["schema"],
        normalized["db"],
        normalized["database"],
        normalized["alias"],
      ),
    );

    const res: Record<string, unknown> = { ...normalized };
    if (res["tableName"] !== undefined) {
      res["tableName"] = unwrapSingleElement(res["tableName"]);
    }
    if (res["ftsTable"] !== undefined) {
      res["ftsTable"] = unwrapSingleElement(res["ftsTable"]);
    }
    if (effectiveTable !== undefined) res["table"] = effectiveTable;
    if (query !== undefined) res["query"] = query;
    if (column !== undefined) res["column"] = column;
    if (startSel !== undefined) res["startSel"] = startSel;
    if (stopSel !== undefined) res["stopSel"] = stopSel;
    if (snippetWords !== undefined) res["snippetWords"] = snippetWords;
    if (includeRowData !== undefined) res["includeRowData"] = includeRowData;
    if (limit !== undefined) res["limit"] = limit;
    if (offset !== undefined) res["offset"] = offset;
    if (schema !== undefined) res["schema"] = schema;
    return res;
  }
  return val;
};

export const FtsHeadlineSchema = z.preprocess(
  resolveTableAlias,
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS5 table name"),
    tableName: z.string().optional().describe("Alias for table"),
    ftsTable: z.string().optional().describe("Alias for table"),
    schema: z
      .string()
      .optional()
      .describe("Database schema name (e.g., 'main' or 'temp')"),
    query: z
      .string()
      .min(1, "Query cannot be empty")
      .max(1000, "Query is too long")
      .refine(
        (q) => q.replaceAll("\x00", "").trim().length > 0,
        "Query cannot be empty",
      )
      .describe("Full-text search query"),
    column: z
      .string()
      .min(1, "Column name cannot be empty")
      .refine((c) => c.trim().length > 0, "Column name cannot be empty")
      .optional()
      .describe("Specific FTS column to highlight (default: column 0)"),
    startSel: z
      .string()
      .max(100, "Marker too long")
      .refine((s) => !s.includes("\x00"), "Marker cannot contain null bytes")
      .optional()
      .default("<b>")
      .describe("Start highlight marker"),
    stopSel: z
      .string()
      .max(100, "Marker too long")
      .refine((s) => !s.includes("\x00"), "Marker cannot contain null bytes")
      .optional()
      .default("</b>")
      .describe("Stop highlight marker"),
    snippetWords: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(1)
        .max(64)
        .optional()
        .default(10)
        .describe("Number of context words around match for snippet() (1-64)"),
    ),
    limit: z.preprocess(coerceNumber, z.number().int().nonnegative().max(1000).optional().default(100)),
    offset: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Offset for pagination"),
    ),
    includeRowData: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Include full row data in results"),
    ),
  }),
);

export type FtsHeadlineInput = z.infer<typeof FtsHeadlineSchema>;
