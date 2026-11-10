/**
 * Text Sentiment Input Schema
 */

import { z } from "zod";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { unwrapTextTupleOrMapParams } from "../../tools/text/helpers.js";
import {
  coerceBoolean,
  coerceNumber,
  deriveTableFromQualifiedColumn,
  normalizeWherePolymorphism,
  pickAliasValue,
  qualifyWithSchema,
  unwrapSingleColumnValue,
} from "./search-helpers.js";

const SENTIMENT_OPTIONAL_NULLABLE_KEYS = new Set([
  "text",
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
  "returnWords",
  "words",
  "includeWords",
  "matchedWords",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
  "limit",
  "maxResults",
  "maxRows",
  "topK",
  "offset",
  "skip",
  "schema",
  "database",
  "db",
  "alias",
]);

export const resolveSentimentAliases = (rawVal: unknown): unknown => {
  const val = unwrapTextTupleOrMapParams(rawVal, "sentiment");
  if (isRecord(val)) {
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      const camelKey = k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase());
      if (v === null && SENTIMENT_OPTIONAL_NULLABLE_KEYS.has(camelKey)) {
        continue;
      }
      res[camelKey] = v;
    }
    if (res["text"] !== undefined) {
      res["text"] = unwrapSingleColumnValue(res["text"]);
    }
    const rawSchema = unwrapSingleColumnValue(
      pickAliasValue(
        res["schema"],
        res["database"],
        res["db"],
        res["alias"],
      ),
    );
    const rawTable = unwrapSingleColumnValue(
      pickAliasValue(
        res["table"],
        res["tableName"],
        res["name"],
        res["tbl"],
      ),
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
    const table = qualifyWithSchema(
      rawSchema,
      derived.table === undefined && rawTable !== undefined
        ? rawTable
        : derived.table,
    );
    const column = derived.column;
    const returnWords =
      res["returnWords"] ?? res["words"] ?? res["includeWords"] ?? res["matchedWords"];
    const limit = res["limit"] ?? res["maxResults"] ?? res["maxRows"] ?? res["topK"];
    const offset = res["offset"] ?? res["skip"];

    if (table !== undefined) res["table"] = table;
    if (column !== undefined) res["column"] = column;
    if (returnWords !== undefined) res["returnWords"] = returnWords;
    if (limit !== undefined) res["limit"] = limit;
    if (offset !== undefined) res["offset"] = offset;
    normalizeWherePolymorphism(res);
    return res;
  }
  return val;
};

export const TextSentimentSchema = z.preprocess(
  resolveSentimentAliases,
  z.object({
    table: z.string().optional().describe("Table name. Must provide EITHER 'text' OR both 'table' and 'column', but not both."),
    tableName: z.string().optional().describe("Alias for table"),
    column: z.string().optional().describe("Column to analyze. Must provide EITHER 'text' OR both 'table' and 'column', but not both."),
    columnName: z.string().optional().describe("Alias for column"),
    text: z.string().max(10000, "Text is too long for sentiment analysis").optional().describe("Text to analyze. Must provide EITHER 'text' OR both 'table' and 'column', but not both."),
    returnWords: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Return matched positive/negative words"),
    ),
    conditions: z
      .preprocess(
        normalizeConditions,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(coerceNumber, z.number().int().nonnegative().max(1000).optional().default(100)),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Offset for pagination"),
    ),
  }).refine(data => {
    const hasText = data.text !== undefined;
    const hasTable = data.table !== undefined && data.table.trim().length > 0;
    const hasColumn = data.column !== undefined && data.column.trim().length > 0;
    const hasAnyTableOrColumnArg = data.table !== undefined || data.column !== undefined;
    return (hasText && !hasAnyTableOrColumnArg) || (!hasText && hasTable && hasColumn);
  }, {
    message: "Must provide EITHER 'text' OR both 'table' and 'column', but not both",
    path: []
  })
);

export type TextSentimentInput = z.infer<typeof TextSentimentSchema>;
