import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  INVALID_GRAPH_DIRECT_INPUT,
  preprocessGraphCodeModeContainer,
} from "./dependencies-preprocess.js";
import {
  INVALID_MIGRATION_RISKS_DIRECT_INPUT,
  INVALID_STORAGE_DIRECT_INPUT,
  directRisksStorageNullToUndefined,
  preprocessMigrationRisksDirectInput,
  preprocessStorageAnalysisDirectInput,
} from "./risks-storage-preprocess.js";

const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^([`"'])(.*)\1$/, "$2").trim();
    if (trimmed === "") return undefined;
    if (!/^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isNaN(num) ? val : Object.is(num, -0) ? 0 : num;
  }
  return val;
};

export const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim()
      .toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  if (val === 1 || val === 1n) return true;
  if (val === 0 || val === 0n) return false;
  return val;
};

export const MigrationRisksOutputSchema = z
  .object({
    success: z.boolean(),
    risks: z
      .array(
        z.object({
          statement: z.string(),
          statementIndex: z.number(),
          riskLevel: z.enum(["low", "medium", "high", "critical"]),
          category: z.string(),
          description: z.string(),
          mitigation: z.string().optional(),
        }),
      )
      .optional(),
    summary: z
      .object({
        totalStatements: z.number(),
        totalRisks: z.number(),
        highestRisk: z.string(),
      })
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StorageAnalysisOutputSchema = z
  .object({
    success: z.boolean(),
    database: z
      .object({
        totalSizeBytes: z.number(),
        pageSize: z.number(),
        totalPages: z.number(),
        freePages: z.number(),
        fragmentationPct: z.number(),
        journalMode: z.string(),
        autoVacuum: z.string(),
      })
      .optional(),
    tables: z
      .array(
        z.object({
          name: z.string(),
          sizeBytes: z.number(),
          pctOfTotal: z.number(),
          pageCount: z.number(),
          rowCount: z.number(),
          avgRowBytes: z.number(),
        }),
      )
      .optional(),
    recommendations: z
      .array(
        z.object({
          type: z.string(),
          severity: z.enum(["info", "warning", "error"]),
          message: z.string(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess, field-level .default(...), .superRefine(), or Code Mode
// coercers so McpServer.normalizeObjectSchema() emits full JSON Schema properties in
// tools/list and Direct MCP validates literal inputs deterministically.
export const StorageAnalysisSchema = z
  .object({
    includeTableDetails: z
      .preprocess(directRisksStorageNullToUndefined, z.boolean().optional())
      .describe("Include per-table size breakdown (default: true)"),
    excludeSystemTables: z
      .preprocess(directRisksStorageNullToUndefined, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite system tables from per-table breakdown (default: true)",
      ),
    limit: z
      .preprocess(
        directRisksStorageNullToUndefined,
        z.number().int().min(1).max(500).optional(),
      )
      .describe("Maximum number of tables to include (default: 50)"),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_storage_analysis`. */
export const StorageAnalysisDirectPostPreprocessSchema = z
  .object({
    includeTableDetails: z
      .boolean()
      .optional()
      .describe("Include per-table size breakdown (default: true)"),
    excludeSystemTables: z
      .boolean()
      .optional()
      .describe(
        "Exclude SpatiaLite system tables from per-table breakdown (default: true)",
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .optional()
      .describe("Maximum number of tables to include (default: 50)"),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_storage_analysis`. */
export const StorageAnalysisValidationSchema = buildValidatedPreprocessSchema(
  preprocessStorageAnalysisDirectInput,
  INVALID_STORAGE_DIRECT_INPUT,
  StorageAnalysisDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_storage_analysis`. */
export const StorageAnalysisPostPreprocessSchema = z
  .object({
    includeTableDetails: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe("Include per-table size breakdown (default: true)"),
    excludeSystemTables: z
      .preprocess(coerceBoolean, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite system tables from per-table breakdown (default: true)",
      ),
    limit: z
      .preprocess(coerceNumber, z.number().int().min(1).max(500).optional())
      .describe("Maximum number of tables to include (default: 50)"),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_storage_analysis`. */
export const StorageAnalysisCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessGraphCodeModeContainer,
    INVALID_GRAPH_DIRECT_INPUT,
    StorageAnalysisPostPreprocessSchema,
  );

export type StorageAnalysisInput = z.infer<typeof StorageAnalysisSchema>;

function isSetLike(val: unknown): val is Iterable<unknown> {
  return (
    val instanceof Set ||
    (typeof val === "object" &&
      val !== null &&
      Object.prototype.toString.call(val) === "[object Set]" &&
      Symbol.iterator in val)
  );
}

const unwrapStatementItems = (items: readonly unknown[]): unknown[] => {
  const out: unknown[] = [];
  for (const item of items) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            out.push(...unwrapStatementItems(parsed));
            continue;
          }
        } catch {
          // Fall through to single-string element
        }
      }
    }
    out.push(item);
  }
  return out;
};

const coerceStatements = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (isSetLike(val)) {
    return unwrapStatementItems(Array.from(val));
  }
  if (Array.isArray(val)) {
    return unwrapStatementItems(val);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return unwrapStatementItems(parsed);
      } catch {
        // Fall through to single-string statement array
      }
    }
    return [val];
  }
  return val;
};

const coerceAliasStatements = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return unwrapStatementItems(parsed);
      } catch {
        // Fall through to single-string statement
      }
    }
    return val;
  }
  return coerceStatements(val);
};

const statementArrayValidator = z
  .array(z.string().trim().min(1, "statement cannot be empty string"))
  .max(100, "Maximum 100 statements can be analyzed at once")
  .optional();

const singleOrArrayStatementValidator = z
  .union([
    z.string().trim().min(1, "statement cannot be empty string"),
    z
      .array(z.string().trim().min(1, "statement cannot be empty string"))
      .max(100, "Maximum 100 statements can be analyzed at once"),
  ])
  .optional();

const ensureNonEmptyMigrationStatements = (
  data: {
    statements?: string[] | undefined;
    statement?: string | string[] | undefined;
    sql?: string | string[] | undefined;
  },
  ctx: z.RefinementCtx,
): void => {
  const hasStatements = (data.statements?.length ?? 0) > 0;
  const hasStatement =
    typeof data.statement === "string"
      ? data.statement.length > 0
      : (data.statement?.length ?? 0) > 0;
  const hasSql =
    typeof data.sql === "string"
      ? data.sql.length > 0
      : (data.sql?.length ?? 0) > 0;
  if (!hasStatements && !hasStatement && !hasSql) {
    ctx.addIssue({
      code: "custom",
      path: ["statements"],
      message: "statements array cannot be empty",
    });
  }
};

const ensureNonEmptyDirectMigrationStatements = (
  data: {
    statements?: string[] | undefined;
    statement?: string | string[] | undefined;
    sql?: string | string[] | undefined;
  },
  ctx: z.RefinementCtx,
): void => {
  if (
    data.statements === undefined &&
    data.statement === undefined &&
    data.sql === undefined
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["statements"],
      message: "statements array cannot be empty",
    });
  }
};

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess, field-level .default(...), .superRefine(), or Code Mode
// coercers so McpServer.normalizeObjectSchema() emits full JSON Schema properties in
// tools/list and Direct MCP validates literal inputs deterministically.
export const MigrationRisksSchema = z
  .object({
    statements: z
      .preprocess(
        directRisksStorageNullToUndefined,
        z
          .array(z.string())
          .max(100, "Maximum 100 statements can be analyzed at once")
          .optional(),
      )
      .describe("Array of DDL statements to analyze for risks"),
    statement: z
      .preprocess(
        directRisksStorageNullToUndefined,
        z
          .union([
            z.string(),
            z
              .array(z.string())
              .max(100, "Maximum 100 statements can be analyzed at once"),
          ])
          .optional(),
      )
      .describe("Single DDL statement to analyze (alias for statements)"),
    sql: z
      .preprocess(
        directRisksStorageNullToUndefined,
        z
          .union([
            z.string(),
            z
              .array(z.string())
              .max(100, "Maximum 100 statements can be analyzed at once"),
          ])
          .optional(),
      )
      .describe(
        "Single DDL statement or script to analyze (alias for statements)",
      ),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_migration_risks`. */
export const MigrationRisksDirectPostPreprocessSchema = z
  .object({
    statements: z
      .array(z.string().trim().min(1, "statement cannot be empty string"))
      .min(1, "statements array cannot be empty")
      .max(100, "Maximum 100 statements can be analyzed at once")
      .optional()
      .describe("Array of DDL statements to analyze for risks"),
    statement: z
      .union([
        z.string().trim().min(1, "statement cannot be empty string"),
        z
          .array(z.string().trim().min(1, "statement cannot be empty string"))
          .min(1, "statements array cannot be empty")
          .max(100, "Maximum 100 statements can be analyzed at once"),
      ])
      .optional()
      .describe("Single DDL statement to analyze (alias for statements)"),
    sql: z
      .union([
        z.string().trim().min(1, "statement cannot be empty string"),
        z
          .array(z.string().trim().min(1, "statement cannot be empty string"))
          .min(1, "statements array cannot be empty")
          .max(100, "Maximum 100 statements can be analyzed at once"),
      ])
      .optional()
      .describe(
        "Single DDL statement or script to analyze (alias for statements)",
      ),
  })
  .strict()
  .superRefine(ensureNonEmptyDirectMigrationStatements);

/** Direct MCP handler-side validation schema for `sqlite_migration_risks`. */
export const MigrationRisksValidationSchema = buildValidatedPreprocessSchema(
  preprocessMigrationRisksDirectInput,
  INVALID_MIGRATION_RISKS_DIRECT_INPUT,
  MigrationRisksDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_migration_risks`. */
export const MigrationRisksPostPreprocessSchema = z
  .object({
    statements: z
      .preprocess(coerceStatements, statementArrayValidator)
      .describe("Array of DDL statements to analyze for risks"),
    statement: z
      .preprocess(coerceAliasStatements, singleOrArrayStatementValidator)
      .describe("Single DDL statement to analyze (alias for statements)"),
    sql: z
      .preprocess(coerceAliasStatements, singleOrArrayStatementValidator)
      .describe(
        "Single DDL statement or script to analyze (alias for statements)",
      ),
  })
  .strict()
  .superRefine(ensureNonEmptyMigrationStatements);

/** Code Mode handler-side validation schema for `sqlite_migration_risks`. */
export const MigrationRisksCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessGraphCodeModeContainer,
    INVALID_GRAPH_DIRECT_INPUT,
    MigrationRisksPostPreprocessSchema,
  );

export type MigrationRisksInput = z.infer<typeof MigrationRisksSchema>;
