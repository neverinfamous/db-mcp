import { z } from "zod";
import {
  buildValidatedPreprocessSchema,
  rejectBlankStringChecks,
  type SchemaBlankStringCheck,
} from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  isNonPlainObject,
  nullToUndefined,
  shieldSymbolInput,
  stripBlankTableAliases,
  stripNullFields,
} from "./tables-preprocess.js";
import { hasDeepDirtySchemaValue } from "./tables-direct-preprocess.js";
import { copySafeOwnProps } from "./tables-manage-direct-preprocess.js";
import {
  unwrapDescribeTableParams,
  unwrapManageTableFields,
} from "./tables-manage-preprocess.js";
import {
  INVALID_LIST_CONSTRAINTS_INPUT,
  preprocessListConstraintsDirectParams,
} from "./constraints-alter-direct-preprocess.js";

export { preprocessListConstraintsDirectParams };

// List Constraints Schema
// =============================================================================

const LIST_CONSTRAINTS_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  target: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const preprocessListConstraintsInput = (val: unknown): unknown => {
  if (isNonPlainObject(val) || hasDeepDirtySchemaValue(val, true)) {
    return INVALID_LIST_CONSTRAINTS_INPUT;
  }
  const unwrapped = unwrapDescribeTableParams(val);
  if (
    isNonPlainObject(unwrapped) ||
    !isPlainZeroArgObject(unwrapped) ||
    !isRecord(unwrapped)
  ) {
    return INVALID_LIST_CONSTRAINTS_INPUT;
  }
  const safeInput = copySafeOwnProps(unwrapped);
  const resolved = resolveAliasesMoved(safeInput, LIST_CONSTRAINTS_ALIAS_MAP);
  if (isRecord(resolved)) {
    const rec = copySafeOwnProps(resolved);
    stripNullFields(rec, [
      "table",
      "schema",
      ...Object.keys(LIST_CONSTRAINTS_ALIAS_MAP),
    ]);
    if ("table_name" in rec) {
      Reflect.deleteProperty(rec, "table_name");
    }
    unwrapManageTableFields(rec, [
      "table",
      "tableName",
      "name",
      "tbl",
      "target",
      "schema",
      "database",
      "db",
      "alias",
    ]);
    stripBlankTableAliases(rec);
    if (
      typeof rec["table"] === "string" &&
      rec["table"].trim() !== "" &&
      typeof rec["target"] === "string" &&
      rec["target"].trim() === ""
    ) {
      Reflect.deleteProperty(rec, "target");
    }
    return rec;
  }
  return resolved;
};

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const ListConstraintsSchema = z
  .object({
    table: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Table name to inspect constraints for"),
    tableName: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    name: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    tbl: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for table"),
    target: z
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

const LIST_CONSTRAINTS_STRING_CHECKS: readonly SchemaBlankStringCheck[] = [
  {
    keys: ["table", "tableName", "name", "tbl", "target"],
    message: "Table name cannot be empty",
  },
  {
    keys: ["schema", "database", "db", "alias"],
    message: "Schema name cannot be empty",
  },
];

const LIST_CONSTRAINTS_MIN1_KEYS: ReadonlySet<string> = new Set(["table"]);

function rejectBlankListConstraintsIdentifiers(
  data: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  rejectBlankStringChecks(
    data,
    ctx,
    LIST_CONSTRAINTS_STRING_CHECKS,
    LIST_CONSTRAINTS_MIN1_KEYS,
  );
}

/** Strict Direct MCP post-preprocessing schema for `sqlite_list_constraints`. */
export const ListConstraintsDirectPostPreprocessSchema =
  ListConstraintsSchema.extend({
    table: z
      .preprocess(
        shieldSymbolInput,
        z.string().min(1, "Table name cannot be empty"),
      )
      .describe("Table name to inspect constraints for"),
  })
    .strict()
    .superRefine(rejectBlankListConstraintsIdentifiers);

/** Direct MCP handler validation schema for `sqlite_list_constraints`. */
export const ListConstraintsValidationSchema = buildValidatedPreprocessSchema(
  preprocessListConstraintsDirectParams,
  INVALID_LIST_CONSTRAINTS_INPUT,
  ListConstraintsDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_list_constraints`. */
export const ListConstraintsCodeModePostPreprocessSchema =
  ListConstraintsSchema.extend({
    table: z
      .preprocess(
        shieldSymbolInput,
        z.string().min(1, "Table name cannot be empty"),
      )
      .describe("Table name to inspect constraints for"),
  }).strict();

/** Code Mode handler validation schema for `sqlite_list_constraints`. */
export const ListConstraintsCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessListConstraintsInput,
    INVALID_LIST_CONSTRAINTS_INPUT,
    ListConstraintsCodeModePostPreprocessSchema,
  );

const ForeignKeyEntrySchema = z.object({
  id: z.number(),
  table: z.string(),
  columns: z.array(z.string()),
  referencedColumns: z.array(z.string().nullable()),
  onUpdate: z.string(),
  onDelete: z.string(),
});

const UniqueIndexEntrySchema = z.object({
  name: z.string(),
  columns: z.array(z.string()),
  origin: z.enum(["c", "u", "pk"]),
  partial: z.boolean(),
});

export const ListConstraintsOutputSchema = z
  .object({
    success: z.boolean(),
    table: z.string().optional(),
    primaryKey: z.array(z.string()).optional(),
    foreignKeys: z.array(ForeignKeyEntrySchema).optional(),
    uniqueIndexes: z.array(UniqueIndexEntrySchema).optional(),
    checkConstraints: z.array(z.string()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type ListConstraintsInput = z.infer<
  typeof ListConstraintsValidationSchema
>;
