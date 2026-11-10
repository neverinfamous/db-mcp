import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { unwrapTextTupleOrMapParams } from "../../tools/text/helpers.js";
import {
  coerceBoolean,
  coerceColumnSize,
  coerceEnumValues,
  isBigIntTypedArray,
  isNumericTypedArray,
  pickFtsAlias,
  splitTopLevelCommaList,
  stripSurroundingQuotes,
  unwrapSingleScalar,
} from "./helpers-and-outputs.js";

export const FTS_CREATE_OPTIONAL_NULLABLE_KEYS = new Set([
  "tableName",
  "ftsTable",
  "table",
  "name",
  "tbl",
  "sourceTable",
  "contentTable",
  "source",
  "content",
  "cols",
  "columnNames",
  "column",
  "col",
  "field",
  "fields",
  "tokenizer",
  "tokenize",
  "prefix",
  "detail",
  "columnsize",
  "createTriggers",
  "triggers",
  "schema",
  "database",
  "db",
  "alias",
]);

export const resolveFtsCreateAliases = (rawVal: unknown): unknown => {
  const val = unwrapTextTupleOrMapParams(rawVal, "ftsCreate");
  if (isRecord(val)) {
    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(val)) {
      const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
        letter.toUpperCase(),
      );
      if (value === null && FTS_CREATE_OPTIONAL_NULLABLE_KEYS.has(camelKey)) {
        continue;
      }
      if (normalized[camelKey] === undefined) {
        normalized[camelKey] = value;
      }
    }
    const table = unwrapSingleScalar(
      pickFtsAlias(
        normalized["tableName"],
        normalized["ftsTable"],
        normalized["table"],
        normalized["name"],
        normalized["tbl"],
      ),
    );
    const source = unwrapSingleScalar(
      pickFtsAlias(
        normalized["sourceTable"],
        normalized["contentTable"],
        normalized["source"],
        normalized["content"],
      ),
    );
    const schema = unwrapSingleScalar(
      pickFtsAlias(
        normalized["schema"],
        normalized["database"],
        normalized["db"],
        normalized["alias"],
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
      columns = columns.flatMap((item: unknown) => {
        if (typeof item === "string" && item.includes(",")) {
          const parts = splitTopLevelCommaList(item).filter(
            (s) => s.length > 0,
          );
          if (parts.length > 1) return parts;
        }
        return [item];
      });
    } else if (typeof rawColumns === "string") {
      const trimmed = rawColumns.trim();
      if (trimmed === "") {
        columns = [];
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
    const tokenizer = pickFtsAlias(
      normalized["tokenizer"],
      normalized["tokenize"],
    );
    const createTriggers =
      normalized["createTriggers"] ?? normalized["triggers"];
    const res: Record<string, unknown> = { ...normalized };
    if (table !== undefined) {
      res["tableName"] = table;
    }
    if (source !== undefined) {
      res["sourceTable"] = source;
    }
    if (schema !== undefined) {
      res["schema"] = schema;
    }
    if (columns !== undefined) {
      res["columns"] = columns;
    }
    if (tokenizer !== undefined) {
      res["tokenizer"] = tokenizer;
    }
    if (
      createTriggers !== undefined &&
      normalized["createTriggers"] === undefined
    ) {
      res["createTriggers"] = createTriggers;
    }
    return res;
  }
  return val;
};

export const FtsCreateSchema = z.preprocess(
  resolveFtsCreateAliases,
  z
    .object({
      tableName: z
        .string()
        .optional()
        .describe(
          "Name of the FTS table to create. Must provide either tableName or ftsTable.",
        ),
      ftsTable: z
        .string()
        .optional()
        .describe(
          "Name of the FTS table to create (alias). Must provide either tableName or ftsTable.",
        ),
      schema: z
        .string()
        .optional()
        .describe("Database schema name (e.g., 'main' or 'temp')"),
      sourceTable: z
        .string()
        .refine((s) => s.trim().length > 0, "Source table name cannot be empty")
        .optional()
        .describe("Source table to index (optional for standalone FTS tables)"),
      columns: z
        .array(
          z
            .string()
            .refine(
              (s) => s.trim().length > 0,
              "Column name cannot be empty",
            ),
        )
        .min(1, "Must provide at least one column")
        .describe("Columns to include in the index"),
      contentTable: z
        .string()
        .refine((s) => s.trim().length > 0, "Content table name cannot be empty")
        .optional()
        .describe(
          "Content table for external content FTS (alias for sourceTable)",
        ),
      tokenizer: z.preprocess(
        coerceEnumValues(["unicode61", "ascii", "porter", "trigram"]),
        z
          .enum(["unicode61", "ascii", "porter", "trigram"])
          .optional()
          .default("unicode61"),
      ),
      tokenize: z.string().optional().describe("Alias for tokenizer"),
      prefix: z.preprocess((val) => {
        if (val === null) return undefined;
        if (typeof val === "number" || typeof val === "bigint") {
          return String(val);
        }
        if (
          val instanceof Set ||
          Object.prototype.toString.call(val) === "[object Set]"
        ) {
          return Array.from(val as Iterable<unknown>).join(" ");
        }
        if (Array.isArray(val)) return val.join(" ");
        if (isNumericTypedArray(val) || isBigIntTypedArray(val)) {
          return Array.from(val as ArrayLike<unknown>).join(" ");
        }
        if (typeof val === "string") {
          const stripped = stripSurroundingQuotes(val);
          if (stripped.startsWith("[") && stripped.endsWith("]")) {
            try {
              const parsed: unknown = JSON.parse(stripped);
              if (Array.isArray(parsed)) {
                return parsed.join(" ").trim();
              }
            } catch {
              /* fall through */
            }
            return stripped.slice(1, -1).replace(/,/g, " ").trim();
          }
          return stripped.replace(/,/g, " ").trim();
        }
        return val;
      }, z.string().optional().describe("Prefix indexing parameter (e.g. '2 3' or [2, 3])")),
      detail: z.preprocess(
        coerceEnumValues(["full", "column", "none"]),
        z
          .enum(["full", "column", "none"])
          .optional()
          .default("full")
          .describe("FTS5 detail level: 'full', 'column', or 'none'"),
      ),
      columnsize: z.preprocess(
        coerceColumnSize,
        z
          .union([z.literal(0), z.literal(1)])
          .optional()
          .default(1)
          .describe("Whether to record column sizes: 0 or 1"),
      ),
      createTriggers: z.preprocess(
        coerceBoolean,
        z.boolean().optional().default(true).describe("Create triggers"),
      ),
    })
    .refine(
      (data) => {
        const target =
          data.tableName && data.tableName.trim().length > 0
            ? data.tableName
            : data.ftsTable;
        return typeof target === "string" && target.trim().length > 0;
      },
      {
        message: "Must provide either tableName or ftsTable",
        path: [],
      },
    ),
);
export type FtsCreateInput = z.infer<typeof FtsCreateSchema>;
