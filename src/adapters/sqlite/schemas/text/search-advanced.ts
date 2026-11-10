/**
 * Advanced Search Input Schema
 */

import { z } from "zod";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { unwrapTextTupleOrMapParams } from "../../tools/text/helpers.js";
import {
  coerceBoolean,
  coerceNumber,
  coerceTechniques,
  deriveTableFromQualifiedColumn,
  normalizeWherePolymorphism,
  nullToUndefined,
  pickAliasValue,
  qualifyWithSchema,
  unwrapSingleColumnValue,
} from "./search-helpers.js";

export const resolveAdvancedSearchAliases = (rawVal: unknown): unknown => {
  const val = unwrapTextTupleOrMapParams(rawVal, "advancedSearch");
  if (isRecord(val)) {
    const res: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      res[k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase())] = v;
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
    const derived = deriveTableFromQualifiedColumn(rawTable, rawColumn);
    const table = qualifyWithSchema(rawSchema, derived.table);
    const column = derived.column;
    const searchTerm = unwrapSingleColumnValue(
      pickAliasValue(
        res["searchTerm"],
        res["query"],
        res["search"],
        res["term"],
        res["q"],
        res["text"],
        res["value"],
      ),
    );
    const techniques = pickAliasValue(
      res["techniques"],
      res["technique"],
      res["methods"],
      res["method"],
    );
    const fuzzyThreshold = pickAliasValue(
      res["fuzzyThreshold"],
      res["threshold"],
      res["minSimilarity"],
      res["similarityThreshold"],
    );
    const includeFacets = pickAliasValue(
      res["includeFacets"],
      res["facets"],
      res["returnFacets"],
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
    if (searchTerm !== undefined) res["searchTerm"] = searchTerm;
    if (techniques !== undefined) res["techniques"] = techniques;
    if (fuzzyThreshold !== undefined) res["fuzzyThreshold"] = fuzzyThreshold;
    if (includeFacets !== undefined) res["includeFacets"] = includeFacets;
    if (limit !== undefined) res["limit"] = limit;
    if (offset !== undefined) res["offset"] = offset;
    normalizeWherePolymorphism(res);
    return res;
  }
  return val;
};

export const AdvancedSearchSchema = z.preprocess(
  resolveAdvancedSearchAliases,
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
    searchTerm: z.string().max(1000, "Search term is too long").describe("Search term"),
    query: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for searchTerm"),
    search: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for searchTerm"),
    techniques: z
      .preprocess(
        coerceTechniques,
        z
          .array(z.string())
          .min(1, "techniques cannot be empty")
          .optional()
          .default(["exact", "fuzzy", "phonetic"]),
      )
      .describe("Search techniques to use"),
    fuzzyThreshold: z.preprocess(
      coerceNumber,
      z
        .number()
        .min(0)
        .max(1)
        .optional()
        .default(0.6)
        .describe(
          "Fuzzy match similarity threshold (0-1). Lower values are more lenient: 0.3-0.4 for loose matching (e.g., 'laptob' matches 'laptop'), 0.6-0.8 for strict matching.",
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
    limit: z.preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(100)),
    offset: z.preprocess(
      coerceNumber,
      z.number().int().min(0).optional().describe("Offset for pagination"),
    ),
    includeFacets: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Return match counts per type"),
    ),
  }),
);

export type AdvancedSearchInput = z.infer<typeof AdvancedSearchSchema>;
