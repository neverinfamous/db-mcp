import { z } from "zod";
import { nullToUndefined } from "../text/search-helpers.js";
import {
  FTS_CREATE_OPTIONAL_NULLABLE_KEYS,
  isIterableObject,
  preprocessFtsCreateInput,
} from "./create-preprocess.js";
import {
  coerceBoolean,
  coerceColumnSize,
  coerceEnumValues,
  isBigIntTypedArray,
  isNumericTypedArray,
  stripSurroundingQuotes,
} from "./helpers-and-outputs.js";

export { FTS_CREATE_OPTIONAL_NULLABLE_KEYS };
export const resolveFtsCreateAliases = preprocessFtsCreateInput;

const FtsStringOptional = z.preprocess(nullToUndefined, z.string().optional());
const FtsColumnListOptional = z.preprocess(
  nullToUndefined,
  z.union([z.string(), z.array(z.string())]).optional(),
);
const FtsBooleanOptional = z.preprocess(
  nullToUndefined,
  z.boolean().optional(),
);

/**
 * MCP registration schema for `sqlite_fts_create`.
 * Pure `.strict()` `ZodObject` with all fields optional and zero `.default()`
 * pre-parse injectors so JSON Schema export and alias handling stay intact.
 */
export const FtsCreateSchema = z
  .object({
    tableName: FtsStringOptional.describe(
      "Name of the FTS table to create (provide tableName or an alias such as ftsTable)",
    ),
    ftsTable: FtsStringOptional.describe("Alias for tableName"),
    table: FtsStringOptional.describe("Alias for tableName"),
    table_name: FtsStringOptional.describe("Alias for tableName"),
    fts_table: FtsStringOptional.describe("Alias for tableName"),
    name: FtsStringOptional.describe("Alias for tableName"),
    tbl: FtsStringOptional.describe("Alias for tableName"),
    schema: FtsStringOptional.describe(
      "Database schema name (e.g., 'main', 'temp', or attached database)",
    ),
    database: FtsStringOptional.describe("Alias for schema"),
    db: FtsStringOptional.describe("Alias for schema"),
    alias: FtsStringOptional.describe("Alias for schema"),
    sourceTable: FtsStringOptional.describe(
      "Source table to index for external content FTS5 (optional for standalone FTS tables)",
    ),
    source_table: FtsStringOptional.describe("Alias for sourceTable"),
    contentTable: FtsStringOptional.describe(
      "Content table for external content FTS (alias for sourceTable)",
    ),
    content_table: FtsStringOptional.describe("Alias for sourceTable"),
    source: FtsStringOptional.describe("Alias for sourceTable"),
    content: FtsStringOptional.describe("Alias for sourceTable"),
    columns: FtsColumnListOptional.describe(
      "Columns to include in the index (array, CSV string, or JSON array string; provide columns or an alias)",
    ),
    cols: FtsColumnListOptional.describe("Alias for columns"),
    columnNames: FtsColumnListOptional.describe("Alias for columns"),
    column_names: FtsColumnListOptional.describe("Alias for columns"),
    column: FtsColumnListOptional.describe("Alias for columns"),
    col: FtsColumnListOptional.describe("Alias for columns"),
    field: FtsColumnListOptional.describe("Alias for columns"),
    fields: FtsColumnListOptional.describe("Alias for columns"),
    tokenizer: z
      .preprocess(
        nullToUndefined,
        z.enum(["unicode61", "ascii", "porter", "trigram"]).optional(),
      )
      .describe("FTS5 tokenizer (default: 'unicode61')"),
    tokenize: FtsStringOptional.describe("Alias for tokenizer"),
    prefix: z
      .preprocess(
        nullToUndefined,
        z.union([z.string(), z.array(z.number()), z.number()]).optional(),
      )
      .describe("Prefix indexing parameter (e.g., '2 3' or [2, 3])"),
    detail: z
      .preprocess(
        nullToUndefined,
        z.enum(["full", "column", "none"]).optional(),
      )
      .describe("FTS5 detail level: 'full' (default), 'column', or 'none'"),
    columnsize: z
      .preprocess(
        nullToUndefined,
        z.union([z.literal(0), z.literal(1), z.boolean()]).optional(),
      )
      .describe("Whether to record column sizes: 0 or 1 (default: 1)"),
    column_size: z
      .preprocess(
        nullToUndefined,
        z.union([z.literal(0), z.literal(1), z.boolean()]).optional(),
      )
      .describe("Alias for columnsize"),
    createTriggers: FtsBooleanOptional.describe(
      "Create auto-sync triggers when sourceTable is set (default: true)",
    ),
    create_triggers: FtsBooleanOptional.describe("Alias for createTriggers"),
    triggers: FtsBooleanOptional.describe("Alias for createTriggers"),
  })
  .strict();

/**
 * Post-preprocess strict canonical schema for `sqlite_fts_create`.
 */
export const FtsCreatePostPreprocessSchema = z
  .object({
    tableName: FtsStringOptional.describe("Name of the FTS table to create."),
    schema: FtsStringOptional.describe(
      "Database schema name (e.g., 'main' or 'temp')",
    ),
    sourceTable: z
      .string()
      .refine((s) => s.trim().length > 0, "Source table name cannot be empty")
      .optional()
      .describe("Source table to index (optional for standalone FTS tables)"),
    contentTable: z
      .string()
      .refine((s) => s.trim().length > 0, "Content table name cannot be empty")
      .optional()
      .describe("Content table to index (alias for sourceTable)"),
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
    tokenizer: z
      .preprocess(
        coerceEnumValues(["unicode61", "ascii", "porter", "trigram"]),
        z
          .enum(["unicode61", "ascii", "porter", "trigram"])
          .optional()
          .default("unicode61"),
      )
      .describe("FTS5 tokenizer (default: 'unicode61')"),
    prefix: z.preprocess(
      (val) => {
        if (val === null) return undefined;
        if (typeof val === "number" || typeof val === "bigint") {
          return String(val);
        }
        if (val instanceof Set) {
          return Array.from(val).join(" ");
        }
        if (
          Object.prototype.toString.call(val) === "[object Set]" &&
          isIterableObject(val)
        ) {
          return Array.from(val).join(" ");
        }
        if (Array.isArray(val)) return val.join(" ");
        if (isNumericTypedArray(val)) {
          return Array.from(val).join(" ");
        }
        if (isBigIntTypedArray(val)) {
          return Array.from(val).join(" ");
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
      },
      z
        .string()
        .optional()
        .describe("Prefix indexing parameter (e.g. '2 3' or [2, 3])"),
    ),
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
  .strict()
  .refine(
    (data) =>
      typeof data.tableName === "string" && data.tableName.trim().length > 0,
    {
      message: "Must provide either tableName or ftsTable",
      path: [],
    },
  );

/**
 * Full runtime validation schema for `sqlite_fts_create`.
 */
export const FtsCreateValidationSchema = z.preprocess(
  preprocessFtsCreateInput,
  FtsCreatePostPreprocessSchema,
);

export type FtsCreateInput = z.infer<typeof FtsCreatePostPreprocessSchema>;
