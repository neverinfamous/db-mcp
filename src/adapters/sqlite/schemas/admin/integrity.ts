import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";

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

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const rawTrimmed = val.trim();
    if (rawTrimmed === "") return undefined;
    const trimmed =
      rawTrimmed.length >= 2 &&
      ((rawTrimmed.startsWith('"') && rawTrimmed.endsWith('"')) ||
        (rawTrimmed.startsWith("'") && rawTrimmed.endsWith("'")) ||
        (rawTrimmed.startsWith("`") && rawTrimmed.endsWith("`")))
        ? rawTrimmed.slice(1, -1).trim()
        : rawTrimmed;
    if (trimmed === "" || /^0[xbo]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    if (isNaN(num)) return val;
    return Object.is(num, -0) ? 0 : num;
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

export const IntegrityCheckSchema = z.preprocess(
  (val) => {
    const preStripped = stripNullOptionalFields(val ?? {}, [
      "tableName",
      "table",
      "table_name",
      "tbl",
      "target",
      "name",
      "schema",
      "database",
      "db",
      "alias",
      "maxErrors",
      "limit",
      "max",
      "max_errors",
      "maxResults",
      "max_results",
      "maxRows",
      "max_rows",
    ]);
    if (isRecord(preStripped)) {
      const tableKeys = ["tableName", "table", "table_name", "tbl", "target", "name"];
      const hasValidTable = tableKeys.some(
        (k) => typeof preStripped[k] === "string" && preStripped[k].trim() !== "",
      );
      if (hasValidTable) {
        for (const k of tableKeys) {
          if (typeof preStripped[k] === "string" && preStripped[k].trim() === "") {
            Reflect.deleteProperty(preStripped, k);
          }
        }
      }
      const schemaKeys = ["schema", "database", "db", "alias"];
      const hasValidSchema = schemaKeys.some(
        (k) => typeof preStripped[k] === "string" && preStripped[k].trim() !== "",
      );
      if (hasValidSchema) {
        for (const k of schemaKeys) {
          if (typeof preStripped[k] === "string" && preStripped[k].trim() === "") {
            Reflect.deleteProperty(preStripped, k);
          }
        }
      }
    }
    return resolveAliasesMoved(preStripped, {
      table: "tableName",
      table_name: "tableName",
      tbl: "tableName",
      target: "tableName",
      name: "tableName",
      database: "schema",
      db: "schema",
      alias: "schema",
      limit: "maxErrors",
      max: "maxErrors",
      max_errors: "maxErrors",
      maxResults: "maxErrors",
      max_results: "maxErrors",
      maxRows: "maxErrors",
      max_rows: "maxErrors",
    });
  },
  z
    .object({
      tableName: integrityTableField
        .optional()
        .describe("Specific table to check (default: all tables)"),
      table: integrityTableField.optional().describe("Alias for tableName"),
      tbl: integrityTableField.optional().describe("Alias for tableName"),
      target: integrityTableField.optional().describe("Alias for tableName"),
      name: integrityTableField.optional().describe("Alias for tableName"),
      schema: integritySchemaField
        .optional()
        .describe(
          "Specific schema to check within (e.g., 'main', 'temp', or an attached database name).",
        ),
      database: integritySchemaField.optional().describe("Alias for schema"),
      db: integritySchemaField.optional().describe("Alias for schema"),
      alias: integritySchemaField.optional().describe("Alias for schema"),
      maxErrors: z
        .preprocess(
          coerceNumber,
          z
            .number()
            .int()
            .min(1)
            .max(2147483647)
            .optional()
            .default(100),
        )
        .describe("Maximum errors to report"),
      limit: z
        .preprocess(coerceNumber, z.number().int().min(1).max(2147483647).optional())
        .describe("Alias for maxErrors"),
      max: z
        .preprocess(coerceNumber, z.number().int().min(1).max(2147483647).optional())
        .describe("Alias for maxErrors"),
      maxResults: z
        .preprocess(coerceNumber, z.number().int().min(1).max(2147483647).optional())
        .describe("Alias for maxErrors"),
      maxRows: z
        .preprocess(coerceNumber, z.number().int().min(1).max(2147483647).optional())
        .describe("Alias for maxErrors"),
    })
    .strict(),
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

export type IntegrityCheckInput = z.infer<typeof IntegrityCheckSchema>;

export type IndexStatsInput = z.infer<typeof IndexStatsSchema>;

