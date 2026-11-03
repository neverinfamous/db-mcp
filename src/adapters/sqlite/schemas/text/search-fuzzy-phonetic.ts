/**
 * Fuzzy & Phonetic Match Input Schemas
 */

import { z } from "zod";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  coerceBoolean,
  coerceNumber,
  deriveTableFromQualifiedColumn,
  normalizeWherePolymorphism,
  nullToUndefined,
  pickAliasValue,
  qualifyWithSchema,
  unwrapSingleColumnValue,
} from "./search-helpers.js";

export const resolveFuzzyMatchAliases = (val: unknown): unknown => {
  if (isRecord(val)) {
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      res[k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase())] = v;
    }
    const rawSchema = pickAliasValue(
      res["schema"],
      res["database"],
      res["db"],
      res["alias"],
    );
    const rawTable = pickAliasValue(
      res["table"],
      res["tableName"],
      res["name"],
      res["tbl"],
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
    const derived = deriveTableFromQualifiedColumn(rawTable, rawColumn);
    const table = qualifyWithSchema(rawSchema, derived.table);
    const column = derived.column;
    const search = pickAliasValue(
      res["search"],
      res["query"],
      res["searchTerm"],
      res["term"],
      res["pattern"],
      res["text"],
      res["value"],
    );
    const maxDistance = pickAliasValue(
      res["maxDistance"],
      res["distance"],
      res["maxDist"],
      res["editDistance"],
      res["threshold"],
    );
    const tokenize = pickAliasValue(
      res["tokenize"],
      res["tokenized"],
      res["splitWords"],
    );
    const limit = pickAliasValue(
      res["limit"],
      res["maxResults"],
      res["maxRows"],
      res["topK"],
    );
    const offset = pickAliasValue(res["offset"], res["skip"]);

    if (table !== undefined) res["table"] = table;
    if (column !== undefined) res["column"] = column;
    if (search !== undefined) res["search"] = search;
    if (maxDistance !== undefined) res["maxDistance"] = maxDistance;
    if (tokenize !== undefined) res["tokenize"] = tokenize;
    if (limit !== undefined) res["limit"] = limit;
    if (offset !== undefined) res["offset"] = offset;
    normalizeWherePolymorphism(res);
    return res;
  }
  return val;
};

export const resolvePhoneticMatchAliases = (val: unknown): unknown => {
  if (isRecord(val)) {
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      res[k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase())] = v;
    }
    const rawSchema = pickAliasValue(
      res["schema"],
      res["database"],
      res["db"],
      res["alias"],
    );
    const rawTable = pickAliasValue(
      res["table"],
      res["tableName"],
      res["name"],
      res["tbl"],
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
    const derived = deriveTableFromQualifiedColumn(rawTable, rawColumn);
    const table = qualifyWithSchema(rawSchema, derived.table);
    const column = derived.column;
    const search = pickAliasValue(
      res["search"],
      res["query"],
      res["searchTerm"],
      res["term"],
      res["pattern"],
      res["text"],
      res["value"],
    );
    const algorithm = pickAliasValue(
      res["algorithm"],
      res["algo"],
      res["phoneticAlgorithm"],
      res["method"],
      res["type"],
      res["mode"],
    );
    const includeRowData = pickAliasValue(
      res["includeRowData"],
      res["includeRow"],
      res["returnRowData"],
      res["fullRow"],
    );
    const limit = pickAliasValue(
      res["limit"],
      res["maxResults"],
      res["maxRows"],
      res["topK"],
    );
    const offset = pickAliasValue(res["offset"], res["skip"]);

    if (table !== undefined) res["table"] = table;
    if (column !== undefined) res["column"] = column;
    if (search !== undefined) res["search"] = search;
    if (algorithm !== undefined) res["algorithm"] = algorithm;
    if (includeRowData !== undefined) res["includeRowData"] = includeRowData;
    if (limit !== undefined) res["limit"] = limit;
    if (offset !== undefined) res["offset"] = offset;
    normalizeWherePolymorphism(res);
    return res;
  }
  return val;
};

export const FuzzyMatchSchema = z.preprocess(
  resolveFuzzyMatchAliases,
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Column to search"),
    columnName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for column"),
    search: z.string().max(1000, "Search string is too long").describe("Search string"),
    maxDistance: z.preprocess(
      coerceNumber,
      z.number().int().min(0).max(100).optional().default(3).describe("Maximum Levenshtein distance"),
    ),
    tokenize: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(true)
        .describe(
          "Split column values into words and match against tokens (default: true). Set false to match entire column value.",
        ),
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
      .preprocess(
        nullToUndefined,
        z
          .string()
          .refine((w) => w.trim().length > 0, {
            message: "WHERE clause cannot be empty",
          })
          .optional(),
      )
      .describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(10)),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Offset for pagination"),
    ),
  }),
);

export const PhoneticMatchSchema = z.preprocess(
  resolvePhoneticMatchAliases,
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Column to search"),
    columnName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for column"),
    search: z.string().max(1000, "Search string is too long").describe("Search string"),
    algorithm: z
      .preprocess(nullToUndefined, z.string().optional().default("soundex"))
      .describe("Phonetic algorithm: 'soundex' or 'metaphone'"),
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
      .preprocess(
        nullToUndefined,
        z
          .string()
          .refine((w) => w.trim().length > 0, {
            message: "WHERE clause cannot be empty",
          })
          .optional(),
      )
      .describe("Deprecated: Use conditions instead"),
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(100)),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Offset for pagination"),
    ),
    includeRowData: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Include full row data in results (default: false)"),
    ),
  }),
);

export type FuzzyMatchInput = z.infer<typeof FuzzyMatchSchema>;
export type PhoneticMatchInput = z.infer<typeof PhoneticMatchSchema>;
