import { z } from "zod";
import { ErrorResponseFields } from "../../../utils/errors/error-response-fields.js";
import { unquoteIdentifier } from "../../../utils/identifiers.js";
import { isRecord } from "../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../types.js";

// =============================================================================
// Input Schemas
// =============================================================================

const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

export const ActiveLocksSchema = z.preprocess(
  (val) => val ?? {},
  z.object({}).strict(),
);

const monitoringDatabaseField = z
  .string()
  .trim()
  .min(1, "Database name cannot be empty")
  .max(100, "Database name exceeds maximum allowed length of 100 characters");

const monitoringDatabaseAliases: Record<string, string> = {
  schema: "database",
  alias: "database",
  db: "database",
  name: "database",
  target: "database",
  databaseName: "database",
  database_name: "database",
  dbName: "database",
  db_name: "database",
  schemaName: "database",
  schema_name: "database",
};

const MONITORING_DB_KEYS = [
  "database",
  "schema",
  "alias",
  "db",
  "name",
  "target",
  "databaseName",
  "database_name",
  "dbName",
  "db_name",
  "schemaName",
  "schema_name",
] as const;

const isBlankMonitoringDbString = (val: unknown): boolean => {
  if (typeof val !== "string") return false;
  const trimmed = val.trim();
  if (trimmed === "") return true;
  return unquoteIdentifier(trimmed).trim() === "";
};

const unwrapSingleMonitoringDbValue = (val: unknown): unknown => {
  if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
    return val[0];
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const items = Array.from(val as Iterable<unknown>);
    if (items.length === 1 && typeof items[0] === "string") {
      return items[0];
    }
  }
  return val;
};

const preprocessMonitoringDatabaseParams = (val: unknown): unknown => {
  const raw = val ?? {};
  if (!isRecord(raw)) return raw;
  const copy: Record<string, unknown> = { ...raw };
  for (const k of MONITORING_DB_KEYS) {
    if (k in copy) {
      copy[k] = unwrapSingleMonitoringDbValue(copy[k]);
    }
  }
  const hasNonBlankDb = MONITORING_DB_KEYS.some(
    (k) => typeof copy[k] === "string" && !isBlankMonitoringDbString(copy[k]),
  );
  if (hasNonBlankDb) {
    for (const k of MONITORING_DB_KEYS) {
      if (copy[k] === null || isBlankMonitoringDbString(copy[k])) {
        Reflect.deleteProperty(copy, k);
      }
    }
  }
  return resolveAliasesMoved(copy, monitoringDatabaseAliases);
};

const monitoringDatabaseObjectSchema = z
  .object({
    database: z
      .preprocess(nullToUndefined, monitoringDatabaseField.optional())
      .describe(
        "Optional database name to check (e.g., 'main', 'temp', or an attached database). Defaults to 'main'.",
      ),
    schema: z
      .preprocess(nullToUndefined, monitoringDatabaseField.optional())
      .describe("Alias for database"),
    alias: z
      .preprocess(nullToUndefined, monitoringDatabaseField.optional())
      .describe("Alias for database"),
    db: z
      .preprocess(nullToUndefined, monitoringDatabaseField.optional())
      .describe("Alias for database"),
    name: z
      .preprocess(nullToUndefined, monitoringDatabaseField.optional())
      .describe("Alias for database"),
    target: z
      .preprocess(nullToUndefined, monitoringDatabaseField.optional())
      .describe("Alias for database"),
    databaseName: z
      .preprocess(nullToUndefined, monitoringDatabaseField.optional())
      .describe("Alias for database"),
    database_name: z
      .preprocess(nullToUndefined, monitoringDatabaseField.optional())
      .describe("Alias for database"),
    dbName: z
      .preprocess(nullToUndefined, monitoringDatabaseField.optional())
      .describe("Alias for database"),
    db_name: z
      .preprocess(nullToUndefined, monitoringDatabaseField.optional())
      .describe("Alias for database"),
    schemaName: z
      .preprocess(nullToUndefined, monitoringDatabaseField.optional())
      .describe("Alias for database"),
    schema_name: z
      .preprocess(nullToUndefined, monitoringDatabaseField.optional())
      .describe("Alias for database"),
  })
  .strict();

export const WalSizeSchema = z.preprocess(
  preprocessMonitoringDatabaseParams,
  monitoringDatabaseObjectSchema,
);

export const MemoryUsageSchema = z.preprocess(
  preprocessMonitoringDatabaseParams,
  monitoringDatabaseObjectSchema,
);

export const DatabaseStatsSchema = z.preprocess(
  preprocessMonitoringDatabaseParams,
  monitoringDatabaseObjectSchema,
);

const pragmaCompileOptionsFilterField = z
  .string()
  .max(100, "Filter pattern exceeds maximum allowed length of 100 characters")
  .refine(
    (val) => !val.includes("\x00"),
    "Filter pattern cannot contain null bytes",
  );

const pragmaCompileOptionsAliases: Record<string, string> = {
  pattern: "filter",
  search: "filter",
  query: "filter",
  option: "filter",
  name: "filter",
  like: "filter",
};

const PRAGMA_COMPILE_OPTIONS_KEYS = [
  "filter",
  "pattern",
  "search",
  "query",
  "option",
  "name",
  "like",
] as const;

const preprocessPragmaCompileOptionsParams = (val: unknown): unknown => {
  const raw = val ?? {};
  if (!isRecord(raw)) return raw;
  const copy: Record<string, unknown> = { ...raw };
  const hasNonBlankFilter = PRAGMA_COMPILE_OPTIONS_KEYS.some(
    (k) => typeof copy[k] === "string" && !isBlankMonitoringDbString(copy[k]),
  );
  if (hasNonBlankFilter) {
    for (const k of PRAGMA_COMPILE_OPTIONS_KEYS) {
      if (copy[k] === null || isBlankMonitoringDbString(copy[k])) {
        Reflect.deleteProperty(copy, k);
      }
    }
  }
  return resolveAliasesMoved(copy, pragmaCompileOptionsAliases);
};

const pragmaCompileOptionsObjectSchema = z
  .object({
    filter: z
      .preprocess(nullToUndefined, pragmaCompileOptionsFilterField.optional())
      .describe(
        "Optional filter pattern (case-insensitive substring match) to limit returned options",
      ),
    pattern: z
      .preprocess(nullToUndefined, pragmaCompileOptionsFilterField.optional())
      .describe("Alias for filter"),
    search: z
      .preprocess(nullToUndefined, pragmaCompileOptionsFilterField.optional())
      .describe("Alias for filter"),
    query: z
      .preprocess(nullToUndefined, pragmaCompileOptionsFilterField.optional())
      .describe("Alias for filter"),
    option: z
      .preprocess(nullToUndefined, pragmaCompileOptionsFilterField.optional())
      .describe("Alias for filter"),
    name: z
      .preprocess(nullToUndefined, pragmaCompileOptionsFilterField.optional())
      .describe("Alias for filter"),
    like: z
      .preprocess(nullToUndefined, pragmaCompileOptionsFilterField.optional())
      .describe("Alias for filter"),
  })
  .strict();

export const PragmaCompileOptionsSchema = z.preprocess(
  preprocessPragmaCompileOptionsParams,
  pragmaCompileOptionsObjectSchema,
);

// =============================================================================
// Output Schemas
// =============================================================================

export const ActiveLocksOutputSchema = z
  .object({
    success: z.boolean(),
    locks: z
      .array(
        z.object({
          database: z.string(),
          status: z.string(),
        }).strict()
      )
      .optional(),
    message: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const WalSizeOutputSchema = z
  .object({
    success: z.boolean(),
    walSizeBytes: z.number().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const MemoryUsageOutputSchema = z
  .object({
    success: z.boolean(),
    estimatedMemoryBytes: z.number().optional(),
    cacheSizeBytes: z.number().optional(),
    pageCount: z.number().optional(),
    pageSize: z.number().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const DatabaseStatsOutputSchema = z
  .object({
    success: z.boolean(),
    stats: z
      .object({
        version: z.string(),
        dbSizeBytes: z.number(),
        journalMode: z.string(),
        compileOptions: z.array(z.string()),
      })
      .strict()
      .optional(),
    message: z.string().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const PragmaCompileOptionsOutputSchema = z
  .object({
    success: z.boolean(),
    options: z.array(z.string()).optional(),
  })
  .extend(ErrorResponseFields.shape);

// =============================================================================
// Types
// =============================================================================

export type ActiveLocksInput = z.infer<typeof ActiveLocksSchema>;
export type WalSizeInput = z.infer<typeof WalSizeSchema>;
export type MemoryUsageInput = z.infer<typeof MemoryUsageSchema>;
export type DatabaseStatsInput = z.infer<typeof DatabaseStatsSchema>;
export type PragmaCompileOptionsInput = z.infer<
  typeof PragmaCompileOptionsSchema
>;
