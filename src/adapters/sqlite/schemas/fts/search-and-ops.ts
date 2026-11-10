import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { unwrapTextTupleOrMapParams } from "../../tools/text/helpers.js";
import {
  coerceBoolean,
  coerceEnumValues,
  coerceNumber,
  coerceNumberArray,
  pickFtsAlias,
  splitTopLevelCommaList,
  splitUnquotedDots,
  stripSurroundingQuotes,
  unwrapSingleScalar,
} from "./helpers-and-outputs.js";

export const FTS_TABLE_OPTIONAL_NULLABLE_KEYS = new Set([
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
  "columns",
  "cols",
  "columnNames",
  "column",
  "col",
  "field",
  "fields",
  "limit",
  "maxResults",
  "maxRows",
  "topK",
  "offset",
  "skip",
  "highlight",
  "snippets",
  "includeHighlight",
  "includeRowData",
  "includeRow",
  "returnRowData",
  "fullRow",
  "cursor",
  "includeFacets",
  "facets",
  "returnFacets",
  "format",
  "scoring",
  "mode",
  "rankFormat",
  "bm25Weights",
  "weights",
  "columnWeights",
]);

export const createResolveFtsTableAlias =
  (methodName: "ftsSearch" | "ftsRebuild" | "ftsMatchInfo") =>
  (rawVal: unknown): unknown => {
    const val = unwrapTextTupleOrMapParams(rawVal, methodName);
    if (isRecord(val)) {
      const normalized: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(val)) {
        const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
          letter.toUpperCase(),
        );
        if (value === null && FTS_TABLE_OPTIONAL_NULLABLE_KEYS.has(camelKey)) {
          continue;
        }
        if (normalized[camelKey] === undefined) {
          normalized[camelKey] = value;
        }
      }
      const table = unwrapSingleScalar(
        pickFtsAlias(
          normalized["table"],
          normalized["tableName"],
          normalized["ftsTable"],
          normalized["name"],
          normalized["tbl"],
        ),
      );
      const query = unwrapSingleScalar(
        pickFtsAlias(
          normalized["query"],
          normalized["search"],
          normalized["searchTerm"],
          normalized["term"],
          normalized["q"],
          normalized["text"],
          normalized["match"],
        ),
      );
      const rawColumns = pickFtsAlias(
        normalized["columns"],
        normalized["cols"],
        normalized["columnNames"],
        normalized["column"],
        normalized["col"],
        normalized["field"],
        normalized["fields"],
      );
      let columns: unknown =
        rawColumns instanceof Set ||
        Object.prototype.toString.call(rawColumns) === "[object Set]"
          ? Array.from(rawColumns as Iterable<unknown>)
          : rawColumns;
      if (Array.isArray(columns)) {
        columns = columns.flatMap((item: unknown): unknown[] => {
          const unwrappedItem = unwrapSingleScalar(item);
          if (typeof unwrappedItem === "string") {
            const trimmedItem = unwrappedItem.trim();
            if (
              trimmedItem.startsWith("[") &&
              trimmedItem.endsWith("]") &&
              (trimmedItem.includes('"') ||
                trimmedItem.includes(",") ||
                trimmedItem === "[]")
            ) {
              try {
                const parsed: unknown = JSON.parse(trimmedItem);
                if (Array.isArray(parsed)) return parsed as unknown[];
              } catch {
                // fall through
              }
            }
            if (trimmedItem.includes(",")) {
              const parts = splitTopLevelCommaList(trimmedItem).filter(
                (s) => s.length > 0,
              );
              if (parts.length > 1) return parts;
            }
          }
          return [unwrappedItem];
        });
      } else if (typeof rawColumns === "string") {
        const trimmed = rawColumns.trim();
        if (trimmed === "") {
          columns = [rawColumns];
        } else if (
          trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          (trimmed.includes('"') || trimmed.includes(",") || trimmed === "[]")
        ) {
          try {
            const parsed: unknown = JSON.parse(trimmed);
            columns = Array.isArray(parsed) ? parsed : [rawColumns];
          } catch {
            columns = [rawColumns];
          }
        } else if (trimmed.includes(",")) {
          const splitParts = splitTopLevelCommaList(trimmed);
          if (splitParts.length > 1) {
            columns = splitParts.filter((s) => s.length > 0);
          } else {
            columns = [rawColumns];
          }
        } else {
          columns = [rawColumns];
        }
      }
      let effectiveTable = table;
      if (
        (effectiveTable === undefined || effectiveTable === null) &&
        Array.isArray(columns) &&
        columns.length > 0 &&
        typeof columns[0] === "string" &&
        columns[0].includes(".")
      ) {
        const firstCol = columns[0].trim();
        let dotParts = splitUnquotedDots(firstCol);
        const wasOuterQuoted =
          dotParts.length === 1 &&
          stripSurroundingQuotes(firstCol) !== firstCol;
        if (wasOuterQuoted) {
          dotParts = splitUnquotedDots(stripSurroundingQuotes(firstCol).trim());
        }
        if (
          dotParts.length >= 2 &&
          dotParts.every((p) => p !== undefined && p !== "")
        ) {
          effectiveTable = dotParts.slice(0, -1).join(".");
          if (wasOuterQuoted && columns.length === 1) {
            columns = [dotParts[dotParts.length - 1]];
          }
        }
      }
      const schema = unwrapSingleScalar(
        pickFtsAlias(
          normalized["schema"],
          normalized["database"],
          normalized["db"],
          normalized["alias"],
        ),
      );
      const cursor = unwrapSingleScalar(normalized["cursor"]);
      const highlight =
        normalized["highlight"] ??
        normalized["snippets"] ??
        normalized["includeHighlight"];
      const includeRowData =
        normalized["includeRowData"] ??
        normalized["includeRow"] ??
        normalized["returnRowData"] ??
        normalized["fullRow"];
      const includeFacets =
        normalized["includeFacets"] ??
        normalized["facets"] ??
        normalized["returnFacets"];
      const limit =
        normalized["limit"] ??
        normalized["maxResults"] ??
        normalized["maxRows"] ??
        normalized["topK"];
      const offset = normalized["offset"] ?? normalized["skip"];
      const format = unwrapSingleScalar(
        normalized["format"] ??
          normalized["scoring"] ??
          normalized["mode"] ??
          normalized["rankFormat"],
      );
      const bm25Weights =
        normalized["bm25Weights"] ??
        normalized["weights"] ??
        normalized["columnWeights"];

      const res: Record<string, unknown> = { ...normalized };
      if (res["tableName"] !== undefined) {
        res["tableName"] = unwrapSingleScalar(res["tableName"]);
      }
      if (res["ftsTable"] !== undefined) {
        res["ftsTable"] = unwrapSingleScalar(res["ftsTable"]);
      }
      if (effectiveTable !== undefined) res["table"] = effectiveTable;
      if (schema !== undefined) res["schema"] = schema;
      if (query !== undefined) res["query"] = query;
      if (columns !== undefined) res["columns"] = columns;
      if (cursor !== undefined) res["cursor"] = cursor;
      if (highlight !== undefined) res["highlight"] = highlight;
      if (includeRowData !== undefined) res["includeRowData"] = includeRowData;
      if (includeFacets !== undefined) res["includeFacets"] = includeFacets;
      if (limit !== undefined) res["limit"] = limit;
      if (offset !== undefined) res["offset"] = offset;
      if (format !== undefined) res["format"] = format;
      if (bm25Weights !== undefined) res["bm25Weights"] = bm25Weights;
      return res;
    }
    return val;
  };

export const resolveTableAlias = createResolveFtsTableAlias("ftsSearch");
export const resolveFtsRebuildAlias = createResolveFtsTableAlias("ftsRebuild");
export const resolveFtsMatchInfoAlias =
  createResolveFtsTableAlias("ftsMatchInfo");

export const FtsSearchSchema = z.preprocess(
  resolveTableAlias,
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS table name"),
    tableName: z.string().optional().describe("Alias for table"),
    ftsTable: z.string().optional().describe("Alias for table"),
    schema: z.string().optional().describe("Database schema name"),
    query: z
      .string()
      .min(1, "Query cannot be empty")
      .max(1000, "Query is too long")
      .refine(
        (q) => q.replaceAll("\x00", "").trim().length > 0,
        "Query cannot be empty",
      )
      .describe("Full-text search query"),
    columns: z
      .array(
        z
          .string()
          .refine((s) => s.trim().length > 0, "Column name cannot be empty"),
      )
      .optional()
      .describe("Specific columns to search"),
    limit: z.preprocess(coerceNumber, z.number().int().nonnegative().max(1000).optional().default(100)),
    offset: z.preprocess(
      coerceNumber,
      z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("Offset for pagination (alternative to cursor)"),
    ),
    highlight: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Include highlighted snippets")
    ),
    includeRowData: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(true)
        .describe("Include full row data in results")
    ),
    cursor: z.string().optional().describe("Opaque cursor for pagination"),
    includeFacets: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe(
          "Return match counts per column (distribution by matched column)",
        )
    ),
  }),
);
export type FtsSearchInput = z.infer<typeof FtsSearchSchema>;

export const FtsRebuildSchema = z.preprocess(
  resolveFtsRebuildAlias,
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS table name to rebuild"),
    tableName: z.string().optional().describe("Alias for table"),
    ftsTable: z.string().optional().describe("Alias for table"),
    schema: z.string().optional().describe("Database schema name"),
  }),
);
export type FtsRebuildInput = z.infer<typeof FtsRebuildSchema>;

export const FtsMatchInfoSchema = z.preprocess(
  resolveFtsMatchInfoAlias,
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, "Table name cannot be empty")
      .describe("FTS table name"),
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
    columns: z
      .array(
        z
          .string()
          .refine((s) => s.trim().length > 0, "Column name cannot be empty"),
      )
      .optional()
      .describe("Specific columns to search"),
    format: z.preprocess(
      coerceEnumValues(["bm25", "rank"]),
      z.enum(["bm25", "rank"]).optional().default("bm25")
    ),
    bm25Weights: z.preprocess(
      coerceNumberArray,
      z
        .array(z.number())
        .optional()
        .describe("Optional weights for bm25 ranking algorithm, one per column in the FTS table"),
    ),
    includeRowData: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(true)
        .describe("Include full row data in results")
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
  }),
);
export type FtsMatchInfoInput = z.infer<typeof FtsMatchInfoSchema>;

export { FtsHeadlineSchema, type FtsHeadlineInput } from "../text/search.js";
