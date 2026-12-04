import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  coerceBoolean,
  coerceNullBoolean,
  isNonPlainObject,
  isSetLike,
  nullToUndefined,
  unwrapListTablesParams,
} from "./tables-preprocess.js";
import {
  INVALID_LIST_TABLES_INPUT,
  defineSafeProp,
  hasDeepDirtySchemaValue,
  preprocessListTablesDirectParams,
  stripNullFields,
} from "./tables-direct-preprocess.js";

const TableEntrySchema = z.object({
  name: z.string(),
  type: z.string(),
  rowCount: z.number().optional(),
  columnCount: z.number(),
});

/**
 * sqlite_list_tables output
 */
export const ListTablesOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    tables: z.array(TableEntrySchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

function stripMatchingOuterQuotes(input: string): string {
  const trimmed = input.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (
      first === last &&
      (first === '"' || first === "'" || first === "`")
    ) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

export const coerceDecimalNumber = (val: unknown): unknown => {
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      const num = Number(val);
      return Object.is(num, -0) ? 0 : num;
    }
    return val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = stripMatchingOuterQuotes(val);
    if (trimmed === "") return val;
    if (/^[+-]?0[xbo]/i.test(trimmed)) return val;
    if (/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      return Object.is(num, -0) ? 0 : num;
    }
  }
  return val;
};

export const coerceNullDecimalNumber = (val: unknown): unknown =>
  val === null ? undefined : coerceDecimalNumber(val);

const LIST_TABLES_ALIAS_MAP: Record<string, string> = {
  pattern: "search",
  filter: "search",
  like: "search",
  query: "search",
  name: "search",
  table: "search",
  tableName: "search",
  table_name: "search",
  tbl: "search",
  excludeSystem: "excludeSystemTables",
  exclude_system: "excludeSystemTables",
  exclude_system_tables: "excludeSystemTables",
  include_system_tables: "includeSystemTables",
  include_system: "includeSystem",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const cleanListTablesRecord = (
  resolved: Record<string, unknown>,
): Record<string, unknown> => {
  const rec: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(resolved)) {
    if (k !== "__proto__") {
      defineSafeProp(rec, k, v);
    }
  }
  stripNullFields(rec, [
    "excludeSystemTables",
    "includeSystemTables",
    "includeSystem",
    "limit",
    "offset",
    "search",
    "schema",
    ...Object.keys(LIST_TABLES_ALIAS_MAP),
  ]);
  for (const snakeAlias of [
    "table_name",
    "exclude_system",
    "exclude_system_tables",
    "include_system_tables",
    "include_system",
  ]) {
    if (snakeAlias in rec) {
      Reflect.deleteProperty(rec, snakeAlias);
    }
  }
  const unpackedSearch = isSetLike(rec["search"])
    ? Array.from(rec["search"])
    : rec["search"];
  if (
    rec["schema"] === undefined &&
    Array.isArray(unpackedSearch) &&
    unpackedSearch.length === 2 &&
    typeof unpackedSearch[0] === "string" &&
    typeof unpackedSearch[1] === "string"
  ) {
    rec["schema"] = unpackedSearch[0];
    rec["search"] = unpackedSearch[1];
  }
  for (const k of ["schema", "search"] as const) {
    const kVal = isSetLike(rec[k]) ? Array.from(rec[k]) : rec[k];
    if (
      Array.isArray(kVal) &&
      kVal.length === 1 &&
      typeof kVal[0] === "string"
    ) {
      rec[k] = kVal[0];
    }
  }
  if (rec["excludeSystemTables"] === undefined) {
    const inc = rec["includeSystemTables"] ?? rec["includeSystem"];
    if (inc !== undefined) {
      const coerced = coerceBoolean(inc);
      rec["excludeSystemTables"] =
        typeof coerced === "boolean" ? !coerced : coerced;
    }
  }
  return rec;
};

export const preprocessListTablesInput = (val: unknown): unknown => {
  if (val === undefined || val === null) return {};
  if (isNonPlainObject(val) || hasDeepDirtySchemaValue(val, true)) {
    return INVALID_LIST_TABLES_INPUT;
  }
  const unwrapped = unwrapListTablesParams(val);
  if (
    isNonPlainObject(unwrapped) ||
    !isPlainZeroArgObject(unwrapped) ||
    !isRecord(unwrapped)
  ) {
    return INVALID_LIST_TABLES_INPUT;
  }
  const safeInput: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(unwrapped)) {
    if (k !== "__proto__") {
      defineSafeProp(safeInput, k, v);
    }
  }
  const resolved = resolveAliasesMoved(safeInput, LIST_TABLES_ALIAS_MAP);
  return isRecord(resolved) ? cleanListTablesRecord(resolved) : resolved;
};

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without field-level .default(...), null types, or Code Mode coercers so
// MCP tools/list exposes all properties and additionalProperties: false cleanly.
export const ListTablesSchema = z
  .object({
    excludeSystemTables: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite system tables (geometry_columns, spatial_ref_sys, etc.) (default: true)",
      ),
    excludeSystem: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Alias for excludeSystemTables"),
    includeSystemTables: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe(
        "Include SpatiaLite system tables (inverted alias for excludeSystemTables)",
      ),
    includeSystem: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Inverted alias for excludeSystemTables"),
    limit: z
      .preprocess(
        nullToUndefined,
        z.number().int().min(1).max(1000).optional(),
      )
      .describe("Maximum number of tables to return (default: 100)"),
    offset: z
      .preprocess(nullToUndefined, z.number().int().min(0).optional())
      .describe("Offset for pagination (default: 0)"),
    search: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Optional search term or LIKE pattern to filter table names"),
    pattern: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for search"),
    filter: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for search"),
    like: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for search"),
    query: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for search"),
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for search"),
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for search"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for search"),
    tbl: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for search"),
    schema: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe(
        "Optional database schema name to filter tables (e.g., 'main', 'temp', or attached database alias)",
      ),
    database: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    db: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
    alias: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for schema"),
  })
  .strict();

const LIST_TABLES_SEARCH_ALIASES = [
  "pattern",
  "filter",
  "like",
  "query",
  "name",
  "table",
  "tableName",
  "tbl",
] as const;

function isBlankSearchVal(val: unknown): boolean {
  if (typeof val !== "string") {
    return false;
  }
  const trimmed = val.trim();
  return trimmed === "" || trimmed === '""' || trimmed === "''";
}

function rejectBlankListTablesSearchOverride(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  if (!isBlankSearchVal(data["search"])) {
    return;
  }
  if (LIST_TABLES_SEARCH_ALIASES.some((k) => data[k] !== undefined)) {
    ctx.addIssue({
      code: "custom",
      path: ["search"],
      message: "Search cannot be empty when a search alias is provided",
    });
  }
}

/** Strict Direct MCP post-preprocessing schema for `sqlite_list_tables`. */
export const ListTablesDirectPostPreprocessSchema = ListTablesSchema.extend({
  excludeSystemTables: z
    .preprocess(nullToUndefined, z.boolean().optional().default(true))
    .describe(
      "Exclude SpatiaLite system tables (geometry_columns, spatial_ref_sys, etc.)",
    ),
  limit: z
    .preprocess(
      nullToUndefined,
      z.number().int().min(1).max(1000).optional().default(100),
    )
    .describe("Maximum number of tables to return"),
  offset: z
    .preprocess(nullToUndefined, z.number().int().min(0).optional().default(0))
    .describe("Offset for pagination"),
})
  .strict()
  .superRefine(rejectBlankListTablesSearchOverride);

/** Direct MCP handler validation schema for `sqlite_list_tables`. */
export const ListTablesValidationSchema = buildValidatedPreprocessSchema(
  preprocessListTablesDirectParams,
  INVALID_LIST_TABLES_INPUT,
  ListTablesDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_list_tables`. */
export const ListTablesCodeModePostPreprocessSchema = ListTablesSchema.extend({
  excludeSystemTables: z
    .preprocess(coerceNullBoolean, z.boolean().optional().default(true))
    .describe(
      "Exclude SpatiaLite system tables (geometry_columns, spatial_ref_sys, etc.)",
    ),
  excludeSystem: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Alias for excludeSystemTables"),
  includeSystemTables: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe(
      "Include SpatiaLite system tables (inverted alias for excludeSystemTables)",
    ),
  includeSystem: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Inverted alias for excludeSystemTables"),
  limit: z
    .preprocess(
      coerceNullDecimalNumber,
      z.number().int().min(1).max(1000).optional().default(100),
    )
    .describe("Maximum number of tables to return"),
  offset: z
    .preprocess(
      coerceNullDecimalNumber,
      z.number().int().min(0).optional().default(0),
    )
    .describe("Offset for pagination"),
}).strict();

/** Code Mode handler validation schema for `sqlite_list_tables`. */
export const ListTablesCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessListTablesInput,
    INVALID_LIST_TABLES_INPUT,
    ListTablesCodeModePostPreprocessSchema,
  );

export type ListTablesInput = z.infer<typeof ListTablesValidationSchema>;
