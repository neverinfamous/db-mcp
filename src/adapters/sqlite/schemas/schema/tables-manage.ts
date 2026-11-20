import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  coerceNullBoolean,
  isNonPlainObject,
  nullToUndefined,
  stripBlankTableAliases,
  stripNullFields,
  unwrapListTablesParams,
} from "./tables-preprocess.js";
import {
  hasDeepDirtySchemaValue,
  stripBlankSchemaAliases,
} from "./tables-direct-preprocess.js";
import {
  INVALID_DESCRIBE_TABLE_INPUT,
  INVALID_DROP_TABLE_INPUT,
  copySafeOwnProps,
  preprocessDescribeTableDirectParams,
  preprocessDropTableDirectParams,
} from "./tables-manage-direct-preprocess.js";
import {
  unwrapDescribeTableParams,
  unwrapDropTableParams,
  unwrapManageTableFields,
} from "./tables-manage-preprocess.js";
import {
  ListTablesOutputSchema,
  ListTablesSchema,
  ListTablesDirectPostPreprocessSchema,
  ListTablesValidationSchema,
  ListTablesCodeModePostPreprocessSchema,
  ListTablesCodeModeValidationSchema,
  coerceDecimalNumber,
  coerceNullDecimalNumber,
  preprocessListTablesInput,
  type ListTablesInput,
} from "./tables-list.js";

export {
  ListTablesOutputSchema,
  ListTablesSchema,
  ListTablesDirectPostPreprocessSchema,
  ListTablesValidationSchema,
  ListTablesCodeModePostPreprocessSchema,
  ListTablesCodeModeValidationSchema,
  coerceDecimalNumber,
  coerceNullDecimalNumber,
  preprocessListTablesInput,
  unwrapDescribeTableParams,
  unwrapDropTableParams,
  unwrapListTablesParams,
  type ListTablesInput,
};

/**
 * Column info for describe_table
 */
const ColumnInfoSchema = z.object({
  name: z.string(),
  type: z.string(),
  nullable: z.boolean().optional(),
  primaryKey: z.boolean().optional(),
  defaultValue: z.unknown().optional(),
  isGenerated: z.boolean().optional(),
  generatedExpression: z.string().optional(),
  generatedType: z.enum(["VIRTUAL", "STORED"]).optional(),
});

/**
 * sqlite_describe_table output
 */
export const DescribeTableOutputSchema = z
  .object({
    success: z.boolean(),
    table: z.string().optional(),
    strict: z.boolean().optional(),
    withoutRowid: z.boolean().optional(),
    rowCount: z.number().optional(),
    columns: z.array(ColumnInfoSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_drop_table output
 */
export const DropTableOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

function preprocessManageTableCodeModeInput(
  val: unknown,
  unwrapFn: (v: unknown) => unknown,
  aliasMap: Record<string, string>,
  nullStripKeys: readonly string[],
  snakeAliases: readonly string[],
  unwrapKeys: readonly string[],
  invalidSymbol: symbol,
): unknown {
  if (isNonPlainObject(val) || hasDeepDirtySchemaValue(val, true)) {
    return invalidSymbol;
  }
  const unwrapped = unwrapFn(val);
  if (
    isNonPlainObject(unwrapped) ||
    !isPlainZeroArgObject(unwrapped) ||
    !isRecord(unwrapped)
  ) {
    return invalidSymbol;
  }
  const safeInput = copySafeOwnProps(unwrapped);
  const resolved = resolveAliasesMoved(safeInput, aliasMap);
  if (isRecord(resolved)) {
    const rec = copySafeOwnProps(resolved);
    stripNullFields(rec, nullStripKeys);
    for (const snakeAlias of snakeAliases) {
      if (snakeAlias in rec) {
        Reflect.deleteProperty(rec, snakeAlias);
      }
    }
    unwrapManageTableFields(rec, unwrapKeys);
    stripBlankTableAliases(rec);
    stripBlankSchemaAliases(rec);
    return rec;
  }
  return resolved;
}

const DESCRIBE_TABLE_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const DESCRIBE_TABLE_UNWRAP_KEYS = [
  "table",
  "tableName",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
] as const;

export const preprocessDescribeTableInput = (val: unknown): unknown =>
  preprocessManageTableCodeModeInput(
    val,
    unwrapDescribeTableParams,
    DESCRIBE_TABLE_ALIAS_MAP,
    ["table", "schema", ...Object.keys(DESCRIBE_TABLE_ALIAS_MAP)],
    ["table_name"],
    DESCRIBE_TABLE_UNWRAP_KEYS,
    INVALID_DESCRIBE_TABLE_INPUT,
  );

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so MCP tools/list exposes all properties and additionalProperties: false cleanly.
export const DescribeTableSchema = z
  .object({
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Name of the table to describe"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    tbl: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    schema: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Database schema name (default: main, or temp/attached alias)"),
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

const MANAGE_TABLE_ALIASES = ["tableName", "name", "tbl"] as const;
const MANAGE_SCHEMA_ALIASES = ["database", "db", "alias"] as const;

function isBlankSchemaIdentifierVal(val: unknown): boolean {
  if (typeof val !== "string") {
    return false;
  }
  const trimmed = val.trim();
  if (trimmed === "") {
    return true;
  }
  return unquoteIdentifier(trimmed).trim() === "";
}

function rejectBlankManageTableIdentifiers(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  if (isBlankSchemaIdentifierVal(data["table"])) {
    ctx.addIssue({
      code: "custom",
      path: ["table"],
      message: "Table name cannot be empty",
    });
  }
  for (const k of MANAGE_TABLE_ALIASES) {
    if (data[k] !== undefined && isBlankSchemaIdentifierVal(data[k])) {
      ctx.addIssue({
        code: "custom",
        path: [k],
        message: "Table name cannot be empty",
      });
    }
  }
  if (
    data["schema"] !== undefined &&
    isBlankSchemaIdentifierVal(data["schema"])
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["schema"],
      message: "Schema name cannot be empty",
    });
  }
  for (const k of MANAGE_SCHEMA_ALIASES) {
    if (data[k] !== undefined && isBlankSchemaIdentifierVal(data[k])) {
      ctx.addIssue({
        code: "custom",
        path: [k],
        message: "Schema name cannot be empty",
      });
    }
  }
}

/** Strict Direct MCP post-preprocessing schema for `sqlite_describe_table`. */
export const DescribeTableDirectPostPreprocessSchema = DescribeTableSchema.extend({
  table: z
    .string()
    .min(1, "Table name cannot be empty")
    .describe("Name of the table to describe"),
})
  .strict()
  .superRefine(rejectBlankManageTableIdentifiers);

/** Direct MCP handler validation schema for `sqlite_describe_table`. */
export const DescribeTableValidationSchema = buildValidatedPreprocessSchema(
  preprocessDescribeTableDirectParams,
  INVALID_DESCRIBE_TABLE_INPUT,
  DescribeTableDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_describe_table`. */
export const DescribeTableCodeModePostPreprocessSchema =
  DescribeTableSchema.extend({
    table: z
      .string()
      .min(1, "Table name cannot be empty")
      .describe("Name of the table to describe"),
  }).strict();

/** Code Mode handler validation schema for `sqlite_describe_table`. */
export const DescribeTableCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessDescribeTableInput,
    INVALID_DESCRIBE_TABLE_INPUT,
    DescribeTableCodeModePostPreprocessSchema,
  );

const DROP_TABLE_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  if_exists: "ifExists",
  ignoreMissing: "ifExists",
  ignore_missing: "ifExists",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const DROP_TABLE_UNWRAP_KEYS = [
  "table",
  "tableName",
  "name",
  "tbl",
  "ifExists",
  "ignoreMissing",
  "schema",
  "database",
  "db",
  "alias",
] as const;

export const preprocessDropTableInput = (val: unknown): unknown =>
  preprocessManageTableCodeModeInput(
    val,
    unwrapDropTableParams,
    DROP_TABLE_ALIAS_MAP,
    ["table", "ifExists", "schema", ...Object.keys(DROP_TABLE_ALIAS_MAP)],
    ["table_name", "if_exists", "ignore_missing"],
    DROP_TABLE_UNWRAP_KEYS,
    INVALID_DROP_TABLE_INPUT,
  );

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so MCP tools/list exposes all properties and additionalProperties: false cleanly.
export const DropTableSchema = z
  .object({
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Name of the table to drop"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    tbl: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    ifExists: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Add IF EXISTS clause (default: false)"),
    ignoreMissing: z
      .preprocess(nullToUndefined, z.boolean().optional())
      .describe("Alias for ifExists"),
    schema: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Database schema name (default: main, or temp/attached alias)"),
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

/** Strict Direct MCP post-preprocessing schema for `sqlite_drop_table`. */
export const DropTableDirectPostPreprocessSchema = DropTableSchema.extend({
  table: z
    .string()
    .min(1, "Table name cannot be empty")
    .describe("Name of the table to drop"),
  ifExists: z
    .preprocess(nullToUndefined, z.boolean().optional().default(false))
    .describe("Add IF EXISTS clause"),
})
  .strict()
  .superRefine(rejectBlankManageTableIdentifiers);

/** Direct MCP handler validation schema for `sqlite_drop_table`. */
export const DropTableValidationSchema = buildValidatedPreprocessSchema(
  preprocessDropTableDirectParams,
  INVALID_DROP_TABLE_INPUT,
  DropTableDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_drop_table`. */
export const DropTableCodeModePostPreprocessSchema = DropTableSchema.extend({
  table: z
    .string()
    .min(1, "Table name cannot be empty")
    .describe("Name of the table to drop"),
  ifExists: z
    .preprocess(coerceNullBoolean, z.boolean().optional().default(false))
    .describe("Add IF EXISTS clause"),
  ignoreMissing: z
    .preprocess(coerceNullBoolean, z.boolean().optional())
    .describe("Alias for ifExists"),
}).strict();

/** Code Mode handler validation schema for `sqlite_drop_table`. */
export const DropTableCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessDropTableInput,
  INVALID_DROP_TABLE_INPUT,
  DropTableCodeModePostPreprocessSchema,
);

export type DescribeTableInput = z.infer<typeof DescribeTableValidationSchema>;
export type DropTableInput = z.infer<typeof DropTableValidationSchema>;
