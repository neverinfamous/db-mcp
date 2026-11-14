import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  analyzeSchemaField,
  analyzeTableField,
  OptionalAdminString,
} from "./backup-analyze-preprocess.js";
import {
  OptionalIntegrityMaxErrors,
  preprocessIntegrityCheckInput,
} from "./integrity-optimize-preprocess.js";

const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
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

const IndexColumnSchema = z.object({
  name: z.string(),
  seqno: z.number(),
});

const IndexStatsEntrySchema = z.object({
  schema: z.string(),
  name: z.string(),
  table: z.string(),
  unique: z.boolean(),
  partial: z.boolean(),
  columns: z.array(IndexColumnSchema),
});

const integrityTableField = z
  .string()
  .trim()
  .min(1, "Table name cannot be empty")
  .max(100, "Table name exceeds maximum allowed length of 100 characters");

const integritySchemaField = z
  .string()
  .trim()
  .min(1, "Schema cannot be empty")
  .max(100, "Schema name exceeds maximum allowed length of 100 characters");

export const IntegrityCheckSchema = z
  .object({
    tableName: OptionalAdminString.describe(
      "Specific table to check (default: all tables)",
    ),
    table: OptionalAdminString.describe("Alias for tableName"),
    tbl: OptionalAdminString.describe("Alias for tableName"),
    target: OptionalAdminString.describe("Alias for tableName"),
    name: OptionalAdminString.describe("Alias for tableName"),
    schema: OptionalAdminString.describe(
      "Specific schema to check within (e.g., 'main', 'temp', or an attached database name).",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    maxErrors: OptionalIntegrityMaxErrors.describe(
      "Maximum errors to report (default: 100)",
    ),
    limit: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    max: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    maxResults: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    maxRows: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
  })
  .strict();

export const IntegrityCheckPostPreprocessSchema = z
  .object({
    tableName: analyzeTableField
      .optional()
      .describe("Specific table to check (default: all tables)"),
    table: analyzeTableField.optional().describe("Alias for tableName"),
    tbl: analyzeTableField.optional().describe("Alias for tableName"),
    target: analyzeTableField.optional().describe("Alias for tableName"),
    name: analyzeTableField.optional().describe("Alias for tableName"),
    schema: analyzeSchemaField
      .optional()
      .describe(
        "Specific schema to check within (e.g., 'main', 'temp', or an attached database name).",
      ),
    database: analyzeSchemaField.optional().describe("Alias for schema"),
    db: analyzeSchemaField.optional().describe("Alias for schema"),
    alias: analyzeSchemaField.optional().describe("Alias for schema"),
    maxErrors: OptionalIntegrityMaxErrors.default(100).describe(
      "Maximum errors to report (default: 100)",
    ),
    limit: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    max: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    maxResults: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
    maxRows: OptionalIntegrityMaxErrors.describe("Alias for maxErrors"),
  })
  .strict();

export const IntegrityCheckValidationSchema = z.preprocess(
  preprocessIntegrityCheckInput,
  IntegrityCheckPostPreprocessSchema,
);

export const IndexStatsSchema = z.preprocess(
  (val) => {
    const preStripped = stripNullOptionalFields(val ?? {}, [
      "table",
      "tableName",
      "table_name",
      "tbl",
      "target",
      "name",
      "schema",
      "database",
      "db",
      "alias",
      "excludeSystemIndexes",
      "excludeSystem",
      "exclude_system",
      "exclude_system_indexes",
      "includeSystemIndexes",
      "includeSystem",
      "include_system_indexes",
      "include_system",
    ]);
    if (isRecord(preStripped)) {
      for (const k of [
        "table_name",
        "exclude_system",
        "exclude_system_indexes",
      ]) {
        if (preStripped[k] === undefined) {
          Reflect.deleteProperty(preStripped, k);
        }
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
      if (
        hasValidSchema ||
        (hasValidTable && preStripped["schema"] === undefined)
      ) {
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
    const resolved = resolveAliasesMoved(preStripped, {
      tableName: "table",
      table_name: "table",
      tbl: "table",
      target: "table",
      name: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
      excludeSystem: "excludeSystemIndexes",
      exclude_system: "excludeSystemIndexes",
      exclude_system_indexes: "excludeSystemIndexes",
    });
    if (isRecord(resolved)) {
      if (resolved["excludeSystemIndexes"] === undefined) {
        const inc =
          resolved["includeSystemIndexes"] ??
          resolved["include_system_indexes"] ??
          resolved["includeSystem"] ??
          resolved["include_system"];
        if (inc !== undefined) {
          const coerced = coerceBoolean(inc);
          resolved["excludeSystemIndexes"] =
            typeof coerced === "boolean" ? !coerced : inc;
        }
      }
      delete resolved["includeSystemIndexes"];
      delete resolved["include_system_indexes"];
      delete resolved["includeSystem"];
      delete resolved["include_system"];
    }
    return resolved;
  },
  z
    .object({
      table: integrityTableField
        .optional()
        .describe("Filter indexes by table name (default: all tables)"),
      tableName: integrityTableField.optional().describe("Alias for table"),
      tbl: integrityTableField.optional().describe("Alias for table"),
      target: integrityTableField.optional().describe("Alias for table"),
      name: integrityTableField.optional().describe("Alias for table"),
      schema: integritySchemaField
        .optional()
        .describe(
          "Specific schema to query index statistics from (e.g., 'main', 'temp', or an attached database name).",
        ),
      database: integritySchemaField.optional().describe("Alias for schema"),
      db: integritySchemaField.optional().describe("Alias for schema"),
      alias: integritySchemaField.optional().describe("Alias for schema"),
      excludeSystemIndexes: z
        .preprocess(
          coerceBoolean,
          z.boolean().optional().default(true),
        )
        .describe(
          "Exclude system indexes including SpatiaLite and SQLite autoindexes (default: true). Set to false to include all indexes.",
        ),
      excludeSystem: z
        .preprocess(coerceBoolean, z.boolean().optional())
        .describe("Alias for excludeSystemIndexes"),
    })
    .strict(),
);

export const IntegrityCheckOutputSchema = z
  .object({
    success: z.boolean(),
    integrity: z.enum(["ok", "errors_found"]).optional(),
    errorCount: z.number().optional(),
    messages: z.array(z.string()).optional(),
  })
  .extend(ErrorResponseFields.shape);

export const IndexStatsOutputSchema = z
  .object({
    success: z.boolean(),
    indexes: z.array(IndexStatsEntrySchema).optional(),
  })
  .extend(ErrorResponseFields.shape);

export type IntegrityCheckInput = z.infer<typeof IntegrityCheckValidationSchema>;

export type IndexStatsInput = z.infer<typeof IndexStatsSchema>;

