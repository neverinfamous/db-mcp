import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { nullToUndefined } from "../text/search-helpers.js";
import {
  FTS_CREATE_OPTIONAL_NULLABLE_KEYS,
  INVALID_FTS_CREATE_INPUT,
  preprocessFtsCreateDirectParams,
} from "./create-direct-preprocess.js";
import {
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

export {
  FTS_CREATE_OPTIONAL_NULLABLE_KEYS,
  INVALID_FTS_CREATE_INPUT,
  preprocessFtsCreateDirectParams,
};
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
const FtsColumnSizeRegOptional = z.preprocess(
  nullToUndefined,
  z.union([z.number(), z.boolean()]).optional(),
);

const ftsCreateTableNameRefine = (data: {
  tableName?: string | undefined;
}): boolean =>
  typeof data.tableName === "string" && data.tableName.trim().length > 0;

const FTS_CREATE_TABLE_NAME_ERROR = {
  message: "Must provide either tableName or ftsTable",
  path: [] as (string | number)[],
};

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
    tokenizer: FtsStringOptional.describe(
      "FTS5 tokenizer: 'unicode61' (default), 'ascii', 'porter', or 'trigram'",
    ),
    tokenize: FtsStringOptional.describe("Alias for tokenizer"),
    prefix: z
      .preprocess(
        nullToUndefined,
        z.union([z.string(), z.array(z.number()), z.number()]).optional(),
      )
      .describe("Prefix indexing parameter (e.g., '2 3' or [2, 3])"),
    detail: FtsStringOptional.describe(
      "FTS5 detail level: 'full' (default), 'column', or 'none'",
    ),
    columnsize: FtsColumnSizeRegOptional.describe(
      "Whether to record column sizes: 0 or 1 (default: 1)",
    ),
    columnSize: FtsColumnSizeRegOptional.describe("Alias for columnsize"),
    column_size: FtsColumnSizeRegOptional.describe("Alias for columnsize"),
    createTriggers: FtsBooleanOptional.describe(
      "Create auto-sync triggers when sourceTable is set (default: true)",
    ),
    create_triggers: FtsBooleanOptional.describe("Alias for createTriggers"),
    triggers: FtsBooleanOptional.describe("Alias for createTriggers"),
  })
  .strict();

/**
 * Direct MCP post-preprocess strict canonical schema for `sqlite_fts_create`.
 * Accepts strict literal JSON types only (no string->number/boolean coercions
 * or quote stripping).
 */
export const FtsCreateDirectPostPreprocessSchema = z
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
      .enum(["unicode61", "ascii", "porter", "trigram"])
      .optional()
      .default("unicode61")
      .describe("FTS5 tokenizer (default: 'unicode61')"),
    prefix: z
      .string()
      .optional()
      .describe("Prefix indexing parameter (e.g. '2 3' or [2, 3])"),
    detail: z
      .enum(["full", "column", "none"])
      .optional()
      .default("full")
      .describe("FTS5 detail level: 'full', 'column', or 'none'"),
    columnsize: z
      .union([z.literal(0), z.literal(1)])
      .optional()
      .default(1)
      .describe("Whether to record column sizes: 0 or 1"),
    createTriggers: z.boolean().optional().default(true).describe("Create triggers"),
  })
  .strict()
  .refine(ftsCreateTableNameRefine, FTS_CREATE_TABLE_NAME_ERROR);

/**
 * Code Mode post-preprocess strict canonical schema for `sqlite_fts_create`.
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
  .refine(ftsCreateTableNameRefine, FTS_CREATE_TABLE_NAME_ERROR);

/** Direct MCP handler validation schema for `sqlite_fts_create`. */
export const FtsCreateValidationSchema = buildValidatedPreprocessSchema(
  preprocessFtsCreateDirectParams,
  INVALID_FTS_CREATE_INPUT,
  FtsCreateDirectPostPreprocessSchema,
);

/** Code Mode handler validation schema for `sqlite_fts_create`. */
export const FtsCreateCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessFtsCreateInput,
  INVALID_FTS_CREATE_INPUT,
  FtsCreatePostPreprocessSchema,
);

export type FtsCreateInput = z.infer<typeof FtsCreatePostPreprocessSchema>;
