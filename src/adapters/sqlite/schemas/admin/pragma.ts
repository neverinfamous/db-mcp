import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import { preprocessPragmaDatabaseListInput } from "./integrity-optimize-preprocess.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    if (/^0[xbo]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    if (isNaN(num)) return val;
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

const coercePragmaValue = (val: unknown): unknown => {
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  return val;
};

const stripNullOptionalFields = (
  val: unknown,
  keys: readonly string[],
): unknown => {
  if (!isRecord(val)) return val;
  const copy: Record<string, unknown> = { ...val };
  for (const k of keys) {
    if (copy[k] === null) {
      copy[k] = undefined;
    }
  }
  return copy;
};
const DatabaseListEntrySchema = z.object({
  seq: z.number(),
  name: z.string(),
  file: z.string(),
});

const PragmaTableInfoColumnSchema = z.object({
  cid: z.number(),
  name: z.string(),
  type: z.string(),
  notNull: z.boolean(),
  defaultValue: z.unknown().nullable(),
  pk: z.number(),
});

const pragmaTableField = z
  .string()
  .trim()
  .min(1, "Table name cannot be empty")
  .max(100, "Table name exceeds maximum allowed length of 100 characters");

const pragmaSchemaField = z
  .string()
  .trim()
  .min(1, "Schema cannot be empty")
  .max(100, "Schema name exceeds maximum allowed length of 100 characters");

const pragmaNameField = z
  .string()
  .trim()
  .min(1, "PRAGMA name cannot be empty")
  .max(100, "PRAGMA name exceeds maximum allowed length of 100 characters");

const pragmaValueField = z.preprocess(
  coercePragmaValue,
  z.union([z.string(), z.number(), z.boolean()]).optional(),
);

export const PragmaOptimizeSchema = z.preprocess(
  (val) =>
    stripNullOptionalFields(
      resolveAliasesMoved(val ?? {}, {
        database: "schema",
        db: "schema",
        alias: "schema",
      }),
      ["mask", "schema", "database", "db", "alias"],
    ),
  z
    .object({
      mask: z.preprocess(
        coerceNumber,
        z
          .number()
          .int("Mask must be an integer")
          .min(0, "Mask must be a non-negative integer")
          .max(
            2147483647,
            "Mask exceeds maximum 32-bit signed integer (2147483647)",
          )
          .optional()
          .describe("Optional optimization mask (default: 0xfffe)"),
      ),
      schema: pragmaSchemaField
        .optional()
        .describe(
          "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
        ),
      database: pragmaSchemaField.optional().describe("Alias for schema"),
      db: pragmaSchemaField.optional().describe("Alias for schema"),
      alias: pragmaSchemaField.optional().describe("Alias for schema"),
    })
    .strict(),
);

export const PragmaSettingsSchema = z.preprocess(
  (val) =>
    stripNullOptionalFields(
      resolveAliasesMoved(val, {
        name: "pragma",
        setting: "pragma",
        newValue: "value",
        new_value: "value",
        val: "value",
        database: "schema",
        db: "schema",
        alias: "schema",
      }),
      ["value", "newValue", "val", "schema", "database", "db", "alias"],
    ),
  z
    .object({
      pragma: pragmaNameField.describe(
        "PRAGMA name (e.g., 'cache_size', 'journal_mode')",
      ),
      name: pragmaNameField.optional().describe("Alias for pragma"),
      setting: pragmaNameField.optional().describe("Alias for pragma"),
      value: pragmaValueField.describe("Value to set (omit to only read)"),
      newValue: pragmaValueField.describe("Alias for value"),
      val: pragmaValueField.describe("Alias for value"),
      schema: pragmaSchemaField
        .optional()
        .describe(
          "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
        ),
      database: pragmaSchemaField.optional().describe("Alias for schema"),
      db: pragmaSchemaField.optional().describe("Alias for schema"),
      alias: pragmaSchemaField.optional().describe("Alias for schema"),
    })
    .strict(),
);

export const PragmaTableInfoSchema = z.preprocess(
  (val) => {
    const preStripped = stripNullOptionalFields(val, [
      "tableName",
      "table_name",
      "tbl",
      "target",
      "name",
      "schema",
      "database",
      "db",
      "alias",
    ]);
    if (isRecord(preStripped)) {
      if (preStripped["table_name"] === undefined) {
        Reflect.deleteProperty(preStripped, "table_name");
      }
      const tableKeys = [
        "table",
        "tableName",
        "table_name",
        "tbl",
        "target",
        "name",
      ];
      const hasValidTable = tableKeys.some(
        (k) =>
          typeof preStripped[k] === "string" && preStripped[k].trim() !== "",
      );
      if (hasValidTable) {
        for (const k of ["tableName", "table_name", "tbl", "target", "name"]) {
          if (
            typeof preStripped[k] === "string" &&
            preStripped[k].trim() === ""
          ) {
            Reflect.deleteProperty(preStripped, k);
          }
        }
      }
      const hasValidSchema = ["schema", "database", "db", "alias"].some(
        (k) =>
          typeof preStripped[k] === "string" && preStripped[k].trim() !== "",
      );
      if (hasValidSchema || (hasValidTable && preStripped["schema"] === undefined)) {
        for (const k of ["database", "db", "alias"]) {
          if (
            typeof preStripped[k] === "string" &&
            preStripped[k].trim() === ""
          ) {
            Reflect.deleteProperty(preStripped, k);
          }
        }
      }
    }
    return resolveAliasesMoved(preStripped, {
      tableName: "table",
      table_name: "table",
      tbl: "table",
      target: "table",
      name: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
    });
  },
  z
    .object({
      table: pragmaTableField.describe(
        "Table name to get column information for",
      ),
      tableName: pragmaTableField.optional().describe("Alias for table"),
      tbl: pragmaTableField.optional().describe("Alias for table"),
      target: pragmaTableField.optional().describe("Alias for table"),
      name: pragmaTableField.optional().describe("Alias for table"),
      schema: pragmaSchemaField
        .optional()
        .describe(
          "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
        ),
      database: pragmaSchemaField.optional().describe("Alias for schema"),
      db: pragmaSchemaField.optional().describe("Alias for schema"),
      alias: pragmaSchemaField.optional().describe("Alias for schema"),
    })
    .strict(),
);

export const PragmaDatabaseListSchema = z.object({}).strict();

export const PragmaDatabaseListValidationSchema = z.preprocess(
  preprocessPragmaDatabaseListInput,
  PragmaDatabaseListSchema,
);

export const PragmaDatabaseListOutputSchema = z
  .object({
    success: z.boolean(),
    databases: z.array(DatabaseListEntrySchema).optional(),
    configuredPath: z.string().optional(),
    note: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const PragmaOptimizeOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    durationMs: z.number().optional(),
    queries: z.array(z.string()).optional().describe("Analysis queries returned when mask includes 0x01"),
  })
  .extend(ErrorResponseFields.shape);

export const PragmaSettingsOutputSchema = z
  .object({
    success: z.boolean(),
    pragma: z.string().optional(),
    value: z.unknown().optional(),
    oldValue: z.unknown().optional(),
    newValue: z.unknown().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const PragmaTableInfoOutputSchema = z
  .object({
    success: z.boolean(),
    table: z.string().optional(),
    columns: z.array(PragmaTableInfoColumnSchema).optional(),
  })
  .extend(ErrorResponseFields.shape);

export type PragmaOptimizeInput = z.infer<typeof PragmaOptimizeSchema>;

export type PragmaSettingsInput = z.infer<typeof PragmaSettingsSchema>;

export type PragmaTableInfoInput = z.infer<typeof PragmaTableInfoSchema>;

export type PragmaDatabaseListInput = z.infer<
  typeof PragmaDatabaseListValidationSchema
>;

