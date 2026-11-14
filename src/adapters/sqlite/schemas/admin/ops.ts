import { z } from "zod";
import { ErrorResponseFields } from "../../../../utils/errors/error-response-fields.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  ADMIN_SCH_KEYS,
  ADMIN_TBL_KEYS,
  analyzeSchemaField,
  analyzeTableField,
  OptionalAdminString,
  preprocessAnalyzeInput,
  stripBlankAliasGroups,
  stripNullOptionalFields,
  unwrapAdminScalarItem as unwrapSingleItem,
} from "./backup-analyze-preprocess.js";
import {
  OptionalOptimizeBoolean,
  preprocessOptimizeInput,
} from "./integrity-optimize-preprocess.js";
import {
  adminOutputPathField,
  preprocessVacuumIntoInput,
} from "./vacuum-into-dump-preprocess.js";
import {
  preprocessVacuumInput,
  VacuumAnalyzeField,
  vacuumSchemaField,
} from "./vacuum-preprocess.js";

export const AnalyzeSchema = z
  .object({
    table: OptionalAdminString.describe("Specific table or index to analyze (default: all)"),
    tableName: OptionalAdminString.describe("Alias for table"),
    tbl: OptionalAdminString.describe("Alias for table"),
    target: OptionalAdminString.describe("Alias for table"),
    index: OptionalAdminString.describe("Alias for table"),
    indexName: OptionalAdminString.describe("Alias for table"),
    name: OptionalAdminString.describe("Alias for table"),
    schema: OptionalAdminString.describe(
      "Specific schema to analyze within (e.g., 'main', 'temp', or an attached database name).",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
  })
  .strict();

export const AnalyzePostPreprocessSchema = z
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
  .strict();

export const AnalyzeValidationSchema = z.preprocess(
  preprocessAnalyzeInput,
  AnalyzePostPreprocessSchema,
);

export const OptimizeSchema = z
  .object({
    table: OptionalAdminString.describe("Specific table or index to optimize"),
    tableName: OptionalAdminString.describe("Alias for table"),
    tbl: OptionalAdminString.describe("Alias for table"),
    target: OptionalAdminString.describe("Alias for table"),
    index: OptionalAdminString.describe("Alias for table"),
    indexName: OptionalAdminString.describe("Alias for table"),
    name: OptionalAdminString.describe("Alias for table"),
    schema: OptionalAdminString.describe(
      "Specific schema to optimize within (e.g., 'main', 'temp', or an attached database name).",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    reindex: OptionalOptimizeBoolean.describe(
      "Whether to reindex the database or table (default: false)",
    ),
    analyze: OptionalOptimizeBoolean.describe(
      "Whether to run ANALYZE (default: true)",
    ),
  })
  .strict();

export const OptimizePostPreprocessSchema = z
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
      .describe(
        "Specific schema to optimize within (e.g., 'main', 'temp', or an attached database name).",
      ),
    database: analyzeSchemaField.optional().describe("Alias for schema"),
    db: analyzeSchemaField.optional().describe("Alias for schema"),
    alias: analyzeSchemaField.optional().describe("Alias for schema"),
    reindex: OptionalOptimizeBoolean.default(false).describe(
      "Whether to reindex the database or table (default: false)",
    ),
    analyze: OptionalOptimizeBoolean.default(true).describe(
      "Whether to run ANALYZE (default: true)",
    ),
  })
  .strict();

export const OptimizeValidationSchema = z.preprocess(
  preprocessOptimizeInput,
  OptimizePostPreprocessSchema,
);

export const VacuumSchema = z
  .object({
    schema: OptionalAdminString.describe(
      "Specific schema to vacuum (e.g., 'main' or an attached database name). Defaults to main.",
    ),
    database: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    analyze: OptionalOptimizeBoolean.describe("Run ANALYZE after VACUUM"),
  })
  .strict();

export const VacuumPostPreprocessSchema = z
  .object({
    schema: vacuumSchemaField
      .optional()
      .describe(
        "Specific schema to vacuum (e.g., 'main' or an attached database name). Defaults to main.",
      ),
    database: vacuumSchemaField.optional().describe("Alias for schema"),
    alias: vacuumSchemaField.optional().describe("Alias for schema"),
    db: vacuumSchemaField.optional().describe("Alias for schema"),
    analyze: VacuumAnalyzeField.describe("Run ANALYZE after VACUUM"),
  })
  .strict();

export const VacuumValidationSchema = z.preprocess(
  preprocessVacuumInput,
  VacuumPostPreprocessSchema,
);

const VACUUM_INTO_SCHEMA_DESC =
  "Specific schema to vacuum into (e.g., 'main' or an attached database name). Defaults to main.";
const VACUUM_INTO_PATH_DESC =
  "Path for the output database file. Creates a compacted copy of the database.";

export const VacuumIntoCopySchema = z
  .object({
    schema: OptionalAdminString.describe(VACUUM_INTO_SCHEMA_DESC),
    database: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    outputPath: OptionalAdminString.describe(VACUUM_INTO_PATH_DESC),
    targetPath: OptionalAdminString.describe("Alias for outputPath"),
    backupPath: OptionalAdminString.describe("Alias for outputPath"),
    filePath: OptionalAdminString.describe("Alias for outputPath"),
    filepath: OptionalAdminString.describe("Alias for outputPath"),
    path: OptionalAdminString.describe("Alias for outputPath"),
    file: OptionalAdminString.describe("Alias for outputPath"),
    destination: OptionalAdminString.describe("Alias for outputPath"),
    dest: OptionalAdminString.describe("Alias for outputPath"),
  })
  .strict();

export const VacuumIntoCopyPostPreprocessSchema = z
  .object({
    schema: vacuumSchemaField.optional().describe(VACUUM_INTO_SCHEMA_DESC),
    database: vacuumSchemaField.optional().describe("Alias for schema"),
    alias: vacuumSchemaField.optional().describe("Alias for schema"),
    db: vacuumSchemaField.optional().describe("Alias for schema"),
    outputPath: adminOutputPathField.describe(VACUUM_INTO_PATH_DESC),
    targetPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    backupPath: adminOutputPathField.optional().describe("Alias for outputPath"),
    filePath: adminOutputPathField.optional().describe("Alias for outputPath"),
    filepath: adminOutputPathField.optional().describe("Alias for outputPath"),
    path: adminOutputPathField.optional().describe("Alias for outputPath"),
    file: adminOutputPathField.optional().describe("Alias for outputPath"),
    destination: adminOutputPathField.optional().describe("Alias for outputPath"),
    dest: adminOutputPathField.optional().describe("Alias for outputPath"),
  })
  .strict();

export const VacuumIntoCopyValidationSchema = z.preprocess(
  preprocessVacuumIntoInput,
  VacuumIntoCopyPostPreprocessSchema,
);

export const VacuumOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  durationMs: z.number().optional(),
  wasmLimitation: z.boolean().optional(),
  sizeChange: z.object({ before: z.number(), after: z.number(), saved: z.number() }).optional(),
}).extend(ErrorResponseFields.shape);

export const AnalyzeOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  tablesAnalyzed: z.number().optional(),
  durationMs: z.number().optional(),
}).extend(ErrorResponseFields.shape);

export const OptimizeOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  operations: z.array(z.string()).optional(),
  durationMs: z.number().optional(),
}).extend(ErrorResponseFields.shape);

export const VacuumIntoCopyOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  outputPath: z.string().optional(),
  sizeBytes: z.number().optional(),
  durationMs: z.number().optional(),
  wasmLimitation: z.boolean().optional(),
}).extend(ErrorResponseFields.shape);

const reindexTargetField = z.preprocess(unwrapSingleItem, z.string().trim().min(1, "Target cannot be empty").max(100, "Target name exceeds maximum allowed length of 100 characters"));
const reindexSchemaField = z.preprocess(unwrapSingleItem, z.string().trim().min(1, "Schema cannot be empty").max(100, "Schema name exceeds maximum allowed length of 100 characters"));
const REINDEX_TARGET_KEYS = [...ADMIN_TBL_KEYS, "collation"] as const;

const unwrapReindexInput = (val: unknown): unknown => {
  if (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]") {
    return Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  const listVal =
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
      ? Array.from(val as Iterable<unknown>)
      : Array.isArray(val) ? (val as unknown[]) : undefined;
  if (listVal === undefined) return val;
  if (listVal.length === 0) return {};
  if (listVal.length === 1) return isRecord(listVal[0]) ? listVal[0] : { target: listVal[0] };
  const s0 = typeof listVal[0] === "string" ? listVal[0].trim().replace(/^["'`[]|["'`\]]$/g, "").trim() : "";
  const s1 = typeof listVal[1] === "string" ? listVal[1].trim().replace(/^["'`[]|["'`\]]$/g, "").trim() : "";
  const isSchemaFirst =
    typeof listVal[0] === "string" &&
    ((typeof listVal[1] === "string" && ((["main", "temp"].includes(s0.toLowerCase()) && !["main", "temp"].includes(s1.toLowerCase())) || (!["main", "temp"].includes(s1.toLowerCase()) && !s0.includes(".") && s1.includes(".")))) ||
      (isRecord(listVal[1]) && !ADMIN_SCH_KEYS.some((k) => k in (listVal[1] as object)) && (["main", "temp"].includes(s0.toLowerCase()) || REINDEX_TARGET_KEYS.some((k) => k in (listVal[1] as object)))));
  return isSchemaFirst
    ? { schema: listVal[0], ...(isRecord(listVal[1]) ? listVal[1] : { target: listVal[1] }) }
    : { target: listVal[0], ...(isRecord(listVal[1]) ? listVal[1] : { schema: listVal[1] }) };
};

export const ReindexSchema = z.preprocess(
  (rawVal) => {
    const val = unwrapReindexInput(rawVal);
    const pre = stripBlankAliasGroups(
      stripNullOptionalFields(val ?? {}, [...REINDEX_TARGET_KEYS, ...ADMIN_SCH_KEYS]),
      [REINDEX_TARGET_KEYS, ADMIN_SCH_KEYS],
    );
    return stripBlankAliasGroups(
      resolveAliasesMoved(pre, {
        table: "target", tableName: "target", table_name: "target", tbl: "target",
        index: "target", indexName: "target", index_name: "target", name: "target", collation: "target",
        database: "schema", db: "schema", alias: "schema",
      }),
      [],
      ["table_name", "index_name"],
    );
  },
  z
    .object({
      target: reindexTargetField.optional().describe("Index name, table name, or collation name to reindex. Omit to reindex the entire database."),
      table: reindexTargetField.optional().describe("Alias for target"),
      tableName: reindexTargetField.optional().describe("Alias for target"),
      tbl: reindexTargetField.optional().describe("Alias for target"),
      index: reindexTargetField.optional().describe("Alias for target"),
      indexName: reindexTargetField.optional().describe("Alias for target"),
      name: reindexTargetField.optional().describe("Alias for target"),
      collation: reindexTargetField.optional().describe("Alias for target"),
      schema: reindexSchemaField.optional().describe("Specific schema to reindex within (e.g., 'main', 'temp', or an attached database name)."),
      database: reindexSchemaField.optional().describe("Alias for schema"),
      db: reindexSchemaField.optional().describe("Alias for schema"),
      alias: reindexSchemaField.optional().describe("Alias for schema"),
    })
    .strict(),
);

export const ReindexOutputSchema = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  sql: z.string().optional(),
  durationMs: z.number().optional(),
}).extend(ErrorResponseFields.shape);

const walSchemaField = z.preprocess(unwrapSingleItem, z.string().trim().min(1, "Schema cannot be empty").max(100, "Schema name exceeds maximum allowed length of 100 characters"));
const stripEnumQuotes = (val: string): string => val.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
const walCheckpointModeField = z.preprocess((rawVal) => {
  const val = unwrapSingleItem(rawVal);
  return typeof val === "string" ? stripEnumQuotes(val).toUpperCase() : val;
}, z.enum(["PASSIVE", "FULL", "RESTART", "TRUNCATE"]));
const walActionField = z.preprocess((rawVal) => {
  const val = unwrapSingleItem(rawVal);
  return typeof val === "string" ? stripEnumQuotes(val).toLowerCase() : val;
}, z.enum(["status", "enable", "disable", "checkpoint"]));

const unwrapWalInput = (val: unknown): unknown => {
  if (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]") {
    return Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  const listVal =
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
      ? Array.from(val as Iterable<unknown>)
      : Array.isArray(val) ? (val as unknown[]) : undefined;
  if (listVal === undefined) return val;
  if (listVal.length === 0) return {};
  if (listVal.length === 1) return isRecord(listVal[0]) ? listVal[0] : { action: listVal[0] };
  const validActions = ["status", "enable", "disable", "checkpoint"];
  const validModes = ["PASSIVE", "FULL", "RESTART", "TRUNCATE"];
  const c0 = typeof listVal[0] === "string" ? stripEnumQuotes(listVal[0]) : "";
  const c1 = typeof listVal[1] === "string" ? stripEnumQuotes(listVal[1]) : "";
  if (validModes.includes(c0.toUpperCase()) && validActions.includes(c1.toLowerCase())) {
    return { checkpointMode: listVal[0], action: listVal[1], ...(listVal[2] !== undefined ? (isRecord(listVal[2]) ? listVal[2] : { schema: listVal[2] }) : {}) };
  }
  if (!validActions.includes(c0.toLowerCase()) && validActions.includes(c1.toLowerCase())) {
    return { schema: listVal[0], action: listVal[1], ...(listVal[2] !== undefined ? (isRecord(listVal[2]) ? listVal[2] : { checkpointMode: listVal[2] }) : {}) };
  }
  if (validActions.includes(c0.toLowerCase()) && c0.toLowerCase() !== "checkpoint") {
    return { action: listVal[0], ...(isRecord(listVal[1]) ? listVal[1] : { schema: listVal[1] }) };
  }
  return {
    action: listVal[0],
    ...(isRecord(listVal[1])
      ? listVal[1]
      : { checkpointMode: listVal[1], ...(listVal[2] !== undefined ? (isRecord(listVal[2]) ? listVal[2] : { schema: listVal[2] }) : {}) }),
  };
};

export const WalSchema = z.preprocess(
  (rawVal) => {
    const val = unwrapWalInput(rawVal);
    const pre = stripBlankAliasGroups(
      stripNullOptionalFields(val, ["schema", "database", "alias", "db", "action", "operation", "checkpointMode", "checkpoint_mode", "mode"]),
      [ADMIN_SCH_KEYS, ["action", "operation"], ["checkpointMode", "checkpoint_mode", "mode"]],
    );
    return stripBlankAliasGroups(
      resolveAliasesMoved(pre, {
        database: "schema", alias: "schema", db: "schema",
        mode: "checkpointMode", checkpoint_mode: "checkpointMode", operation: "action",
      }),
      [],
      ["checkpoint_mode"],
    );
  },
  z
    .object({
      schema: walSchemaField.optional().describe("Specific schema to manage WAL for (e.g., 'main' or an attached database name). Defaults to all attached databases for checkpoint, and 'main' for others."),
      database: walSchemaField.optional().describe("Alias for schema"),
      alias: walSchemaField.optional().describe("Alias for schema"),
      db: walSchemaField.optional().describe("Alias for schema"),
      action: walActionField.describe("WAL action: 'status' = check journal_mode, 'enable' = switch to WAL, 'disable' = switch to DELETE (default journal mode), 'checkpoint' = force WAL checkpoint"),
      operation: walActionField.optional().describe("Alias for action"),
      checkpointMode: walCheckpointModeField.optional().default("PASSIVE").describe("Checkpoint mode (only used with 'checkpoint' action). PASSIVE = checkpoint without blocking readers (default). FULL = wait for readers to finish. RESTART = same as FULL but restart WAL file. TRUNCATE = same as RESTART but truncate WAL file to zero bytes."),
      mode: walCheckpointModeField.optional().describe("Alias for checkpointMode"),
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

export type AnalyzeInput = z.infer<typeof AnalyzeValidationSchema>;
export type OptimizeInput = z.infer<typeof OptimizeValidationSchema>;
export type VacuumInput = z.infer<typeof VacuumValidationSchema>;
export type VacuumIntoCopyInput = z.infer<typeof VacuumIntoCopyValidationSchema>;
export type ReindexInput = z.infer<typeof ReindexSchema>;
export type WalInput = z.infer<typeof WalSchema>;


