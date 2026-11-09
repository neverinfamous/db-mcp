import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
const unwrapSingleItem = (val: unknown): unknown => {
  if (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") {
    const arr = Array.from(val as Iterable<unknown>);
    return arr.length === 1 ? arr[0] : val;
  }
  return Array.isArray(val) && val.length === 1 ? (val as unknown[])[0] : val;
};

const coerceBoolean = (rawVal: unknown): unknown => {
  const val = unwrapSingleItem(rawVal);
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") return true;
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off") return false;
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

const analyzeTableField = z
  .string()
  .trim()
  .min(1, "Table name cannot be empty")
  .max(100, "Table name exceeds maximum allowed length of 100 characters");

const analyzeSchemaField = z
  .string()
  .trim()
  .min(1, "Schema cannot be empty")
  .max(100, "Schema name exceeds maximum allowed length of 100 characters");

export const AnalyzeSchema = z.preprocess(
  (val) =>
    stripNullOptionalFields(
      resolveAliasesMoved(val ?? {}, {
        tableName: "table", tbl: "table", target: "table", index: "table", indexName: "table", name: "table",
        database: "schema", db: "schema", alias: "schema",
      }),
      ["table", "tableName", "tbl", "target", "index", "indexName", "name", "schema", "database", "db", "alias"],
    ),
  z
    .object({
      table: analyzeTableField.optional().describe("Specific table or index to analyze (default: all)"),
      tableName: analyzeTableField.optional().describe("Alias for table"),
      tbl: analyzeTableField.optional().describe("Alias for table"),
      target: analyzeTableField.optional().describe("Alias for table"),
      index: analyzeTableField.optional().describe("Alias for table"),
      indexName: analyzeTableField.optional().describe("Alias for table"),
      name: analyzeTableField.optional().describe("Alias for table"),
      schema: analyzeSchemaField
        .optional()
        .describe("Specific schema to analyze within (e.g., 'main', 'temp', or an attached database name)."),
      database: analyzeSchemaField.optional().describe("Alias for schema"),
      db: analyzeSchemaField.optional().describe("Alias for schema"),
      alias: analyzeSchemaField.optional().describe("Alias for schema"),
    })
    .strict(),
);

export const OptimizeSchema = z.preprocess(
  (val) => {
    const pre = stripNullOptionalFields(val ?? {}, [
      "table", "tableName", "table_name", "tbl", "target", "index", "indexName", "index_name", "name",
      "schema", "database", "db", "alias", "reindex", "analyze",
    ]);
    if (isRecord(pre)) {
      const tblKeys = ["table", "tableName", "table_name", "tbl", "target", "index", "indexName", "index_name", "name"];
      if (tblKeys.some((k) => typeof pre[k] === "string" && pre[k].trim() !== "")) {
        for (const k of tblKeys) {
          if (typeof pre[k] === "string" && pre[k].trim() === "") Reflect.deleteProperty(pre, k);
        }
      }
      const schKeys = ["schema", "database", "db", "alias"];
      if (schKeys.some((k) => typeof pre[k] === "string" && pre[k].trim() !== "")) {
        for (const k of schKeys) {
          if (typeof pre[k] === "string" && pre[k].trim() === "") Reflect.deleteProperty(pre, k);
        }
      }
    }
    return resolveAliasesMoved(pre, {
      tableName: "table", table_name: "table", tbl: "table", target: "table",
      index: "table", indexName: "table", index_name: "table", name: "table",
      database: "schema", db: "schema", alias: "schema",
    });
  },
  z
    .object({
      table: analyzeTableField.optional().describe("Specific table or index to optimize"),
      tableName: analyzeTableField.optional().describe("Alias for table"),
      tbl: analyzeTableField.optional().describe("Alias for table"),
      target: analyzeTableField.optional().describe("Alias for table"),
      index: analyzeTableField.optional().describe("Alias for table"),
      indexName: analyzeTableField.optional().describe("Alias for table"),
      name: analyzeTableField.optional().describe("Alias for table"),
      schema: analyzeSchemaField
        .optional()
        .describe("Specific schema to optimize within (e.g., 'main', 'temp', or an attached database name)."),
      database: analyzeSchemaField.optional().describe("Alias for schema"),
      db: analyzeSchemaField.optional().describe("Alias for schema"),
      alias: analyzeSchemaField.optional().describe("Alias for schema"),
      reindex: z.preprocess(coerceBoolean, z.boolean().optional().default(false)).describe("Whether to reindex the database or table"),
      analyze: z.preprocess(coerceBoolean, z.boolean().optional().default(true)).describe("Whether to run ANALYZE"),
    })
    .strict(),
);

const vacuumSchemaField = z.preprocess(
  unwrapSingleItem,
  z
    .string()
    .trim()
    .min(1, "Schema cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters"),
);

const unwrapVacuumInput = (val: unknown): unknown => {
  if (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]") {
    return Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  const listVal =
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
      ? Array.from(val as Iterable<unknown>)
      : Array.isArray(val)
        ? (val as unknown[])
        : undefined;
  if (listVal !== undefined) {
    if (listVal.length === 0) return {};
    if (listVal.length === 1) {
      if (isRecord(listVal[0])) return listVal[0];
      return typeof coerceBoolean(listVal[0]) === "boolean" ? { analyze: listVal[0] } : { schema: listVal[0] };
    }
    if (listVal.length >= 2) {
      if (typeof coerceBoolean(listVal[0]) === "boolean") {
        return { analyze: listVal[0], ...(isRecord(listVal[1]) ? listVal[1] : { schema: listVal[1] }) };
      }
      return { schema: listVal[0], ...(isRecord(listVal[1]) ? listVal[1] : { analyze: listVal[1] }) };
    }
  }
  return val;
};

export const VacuumSchema = z.preprocess(
  (rawVal) => {
    const val = unwrapVacuumInput(rawVal);
    const resolved = stripNullOptionalFields(
      resolveAliasesMoved(val ?? {}, { database: "schema", alias: "schema", db: "schema" }),
      ["schema", "database", "alias", "db", "analyze"],
    );
    if (!isRecord(resolved)) return resolved;
    const copy: Record<string, unknown> = { ...resolved };
    const hasValidSchema =
      typeof copy["schema"] === "string" && copy["schema"].trim().length > 0;
    for (const k of ["database", "alias", "db"] as const) {
      const v = copy[k];
      if (v === null || v === undefined || (hasValidSchema && typeof v === "string" && v.trim().length === 0)) {
        Reflect.deleteProperty(copy, k);
      }
    }
    return copy;
  },
  z
    .object({
      schema: vacuumSchemaField.optional().describe("Specific schema to vacuum (e.g., 'main' or an attached database name). Defaults to main."),
      database: vacuumSchemaField.optional().describe("Alias for schema"),
      alias: vacuumSchemaField.optional().describe("Alias for schema"),
      db: vacuumSchemaField.optional().describe("Alias for schema"),
      analyze: z.preprocess(coerceBoolean, z.boolean().optional().default(true)).describe("Run ANALYZE after VACUUM"),
    })
    .strict(),
);

const unwrapPathQuotes = (val: unknown): unknown => {
  if (typeof val !== "string") return val;
  const trimmed = val.trim();
  const hasBalancedQuotes =
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"') && !trimmed.slice(1, -1).includes('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'") && !trimmed.slice(1, -1).includes("'")) ||
      (trimmed.startsWith("`") && trimmed.endsWith("`") && !trimmed.slice(1, -1).includes("`")));
  return hasBalancedQuotes ? trimmed.slice(1, -1).trim() : trimmed;
};

const vacuumPathField = z.preprocess(
  unwrapPathQuotes,
  z.string().trim().min(1, "Output path cannot be empty").max(1024, "Path exceeds maximum allowed length of 1024 characters"),
);

const VACUUM_INTO_PATH_ALIASES = [
  "output_path", "targetPath", "target_path", "backupPath", "backup_path",
  "filePath", "file_path", "filepath", "path", "file", "destination", "dest",
] as const;
const VACUUM_SCHEMA_ALIASES = ["database", "alias", "db"] as const;

export const VacuumIntoCopySchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      output_path: "outputPath",
      targetPath: "outputPath",
      target_path: "outputPath",
      backupPath: "outputPath",
      backup_path: "outputPath",
      filePath: "outputPath",
      file_path: "outputPath",
      filepath: "outputPath",
      path: "outputPath",
      file: "outputPath",
      destination: "outputPath",
      dest: "outputPath",
      database: "schema",
      alias: "schema",
      db: "schema",
    });
    if (!isRecord(resolved)) return resolved;
    const copy: Record<string, unknown> = { ...resolved };
    if (copy["schema"] === null) {
      copy["schema"] = undefined;
    }
    const hasValidOutputPath =
      typeof copy["outputPath"] === "string" &&
      String(unwrapPathQuotes(copy["outputPath"])).length > 0;
    for (const k of VACUUM_INTO_PATH_ALIASES) {
      const v = copy[k];
      if (
        v === null ||
        v === undefined ||
        (hasValidOutputPath &&
          typeof v === "string" &&
          String(unwrapPathQuotes(v)).length === 0)
      ) {
        Reflect.deleteProperty(copy, k);
      }
    }
    const hasValidSchema =
      typeof copy["schema"] === "string" && copy["schema"].trim().length > 0;
    for (const k of VACUUM_SCHEMA_ALIASES) {
      const v = copy[k];
      if (
        v === null ||
        v === undefined ||
        (hasValidSchema && typeof v === "string" && v.trim().length === 0)
      ) {
        Reflect.deleteProperty(copy, k);
      }
    }
    return copy;
  },
  z
    .object({
      schema: vacuumSchemaField
        .optional()
        .describe(
          "Specific schema to vacuum into (e.g., 'main' or an attached database name). Defaults to main.",
        ),
      database: vacuumSchemaField.optional().describe("Alias for schema"),
      alias: vacuumSchemaField.optional().describe("Alias for schema"),
      db: vacuumSchemaField.optional().describe("Alias for schema"),
      outputPath: vacuumPathField.describe(
        "Path for the output database file. Creates a compacted copy of the database.",
      ),
      targetPath: vacuumPathField.optional().describe("Alias for outputPath"),
      backupPath: vacuumPathField.optional().describe("Alias for outputPath"),
      filePath: vacuumPathField.optional().describe("Alias for outputPath"),
      filepath: vacuumPathField.optional().describe("Alias for outputPath"),
      path: vacuumPathField.optional().describe("Alias for outputPath"),
      file: vacuumPathField.optional().describe("Alias for outputPath"),
      destination: vacuumPathField.optional().describe("Alias for outputPath"),
      dest: vacuumPathField.optional().describe("Alias for outputPath"),
    })
    .strict(),
);

export const VacuumOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    durationMs: z.number().optional(),
    wasmLimitation: z.boolean().optional(),
    sizeChange: z
      .object({
        before: z.number(),
        after: z.number(),
        saved: z.number(),
      })
      .optional(),
  })
  .extend(ErrorResponseFields.shape);

export const AnalyzeOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    tablesAnalyzed: z.number().optional(),
    durationMs: z.number().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const OptimizeOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    operations: z.array(z.string()).optional(),
    durationMs: z.number().optional(),
  })
  .extend(ErrorResponseFields.shape);

export const VacuumIntoCopyOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    outputPath: z.string().optional(),
    sizeBytes: z.number().optional(),
    durationMs: z.number().optional(),
    wasmLimitation: z.boolean().optional(),
  })
  .extend(ErrorResponseFields.shape);

const reindexTargetField = z
  .string()
  .trim()
  .min(1, "Target cannot be empty")
  .max(100, "Target name exceeds maximum allowed length of 100 characters");

const reindexSchemaField = z
  .string()
  .trim()
  .min(1, "Schema cannot be empty")
  .max(100, "Schema name exceeds maximum allowed length of 100 characters");

export const ReindexSchema = z.preprocess(
  (val) =>
    stripNullOptionalFields(
      resolveAliasesMoved(val ?? {}, {
        table: "target", tableName: "target", table_name: "target", tbl: "target",
        index: "target", indexName: "target", index_name: "target", name: "target", collation: "target",
        database: "schema", db: "schema", alias: "schema",
      }),
      ["target", "table", "tableName", "tbl", "index", "indexName", "name", "collation", "schema", "database", "db", "alias"],
    ),
  z
    .object({
      target: reindexTargetField
        .optional()
        .describe("Index name, table name, or collation name to reindex. Omit to reindex the entire database."),
      table: reindexTargetField.optional().describe("Alias for target"),
      tableName: reindexTargetField.optional().describe("Alias for target"),
      tbl: reindexTargetField.optional().describe("Alias for target"),
      index: reindexTargetField.optional().describe("Alias for target"),
      indexName: reindexTargetField.optional().describe("Alias for target"),
      name: reindexTargetField.optional().describe("Alias for target"),
      collation: reindexTargetField.optional().describe("Alias for target"),
      schema: reindexSchemaField
        .optional()
        .describe("Specific schema to reindex within (e.g., 'main', 'temp', or an attached database name)."),
      database: reindexSchemaField.optional().describe("Alias for schema"),
      db: reindexSchemaField.optional().describe("Alias for schema"),
      alias: reindexSchemaField.optional().describe("Alias for schema"),
    })
    .strict(),
);

export const ReindexOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
    durationMs: z.number().optional(),
  })
  .extend(ErrorResponseFields.shape);

const walSchemaField = z
  .string()
  .trim()
  .min(1, "Schema cannot be empty")
  .max(100, "Schema name exceeds maximum allowed length of 100 characters");

const stripEnumQuotes = (val: string): string =>
  val.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();

const walCheckpointModeField = z.preprocess(
  (val) => (typeof val === "string" ? stripEnumQuotes(val).toUpperCase() : val),
  z.enum(["PASSIVE", "FULL", "RESTART", "TRUNCATE"]),
);

const walActionField = z.preprocess(
  (val) => (typeof val === "string" ? stripEnumQuotes(val).toLowerCase() : val),
  z.enum(["status", "enable", "disable", "checkpoint"]),
);

export const WalSchema = z.preprocess(
  (val) =>
    stripNullOptionalFields(
      resolveAliasesMoved(val, {
        database: "schema", alias: "schema", db: "schema",
        mode: "checkpointMode", checkpoint_mode: "checkpointMode", operation: "action",
      }),
      ["schema", "database", "alias", "db", "operation", "checkpointMode", "mode"],
    ),
  z
    .object({
      schema: walSchemaField
        .optional()
        .describe(
          "Specific schema to manage WAL for (e.g., 'main' or an attached database name). Defaults to all attached databases for checkpoint, and 'main' for others.",
        ),
      database: walSchemaField.optional().describe("Alias for schema"),
      alias: walSchemaField.optional().describe("Alias for schema"),
      db: walSchemaField.optional().describe("Alias for schema"),
      action: walActionField.describe(
        "WAL action: 'status' = check journal_mode, 'enable' = switch to WAL, 'disable' = switch to DELETE (default journal mode), 'checkpoint' = force WAL checkpoint",
      ),
      operation: walActionField.optional().describe("Alias for action"),
      checkpointMode: walCheckpointModeField
        .optional()
        .default("PASSIVE")
        .describe(
          "Checkpoint mode (only used with 'checkpoint' action). PASSIVE = checkpoint without blocking readers (default). FULL = wait for readers to finish. RESTART = same as FULL but restart WAL file. TRUNCATE = same as RESTART but truncate WAL file to zero bytes.",
        ),
      mode: walCheckpointModeField
        .optional()
        .describe("Alias for checkpointMode"),
    })
    .strict(),
);

export const WalOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    journalMode: z.string().optional(),
    previousMode: z.string().optional(),
    walPages: z.number().optional(),
    checkpointedPages: z.number().optional(),
    busy: z.boolean().optional(),
    durationMs: z.number().optional(),
  })
  .extend(ErrorResponseFields.shape);

export type AnalyzeInput = z.infer<typeof AnalyzeSchema>;

export type OptimizeInput = z.infer<typeof OptimizeSchema>;

export type VacuumInput = z.infer<typeof VacuumSchema>;

export type VacuumIntoCopyInput = z.infer<typeof VacuumIntoCopySchema>;

export type ReindexInput = z.infer<typeof ReindexSchema>;

export type WalInput = z.infer<typeof WalSchema>;

