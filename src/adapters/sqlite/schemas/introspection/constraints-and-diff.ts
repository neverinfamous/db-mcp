import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  coerceBoolean,
  normalizeSections,
  SchemaSnapshotShape,
} from "./snapshot.js";

export const ColumnChangeSchema = z.object({
  type: z.enum([
    "column_added",
    "column_removed",
    "column_type_changed",
    "column_nullable_changed",
    "column_pk_changed",
    "column_default_changed",
    "column_count_changed",
  ]),
  column: z.string().optional(),
  baseline: z.string().optional(),
  target: z.string().optional(),
});

export const SqlBodyChangeSchema = z.object({
  name: z.string(),
  table: z.string().optional(),
  baselineSql: z.string(),
  targetSql: z.string(),
});

export const NamedWithTableSchema = z.object({
  name: z.string(),
  table: z.string(),
});

export const ConstraintAnalysisOutputSchema = z
  .object({
    success: z.boolean(),
    findings: z
      .array(
        z.object({
          type: z.string(),
          severity: z.enum(["info", "warning", "error"]),
          table: z.string(),
          description: z.string(),
          suggestion: z.string().optional(),
        }),
      )
      .optional(),
    summary: z
      .object({
        totalFindings: z.number(),
        byType: z.record(z.string(), z.number()),
        bySeverity: z.record(z.string(), z.number()),
      })
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const ConstraintAnalysisSchema = z
  .object({
    table: z
      .preprocess(
        (val) => (val === null ? undefined : val),
        z.string().trim().min(1, "Table name cannot be empty").optional(),
      )
      .describe("Analyze constraints for a specific table only"),
    checks: z
      .preprocess(
        normalizeSections,
        z
          .array(
            z.enum([
              "missing_pk",
              "missing_not_null",
              "unindexed_fk",
              "missing_fk",
            ]),
          )
          .optional(),
      )
      .optional()
      .describe("Specific checks to run (default: all)"),
    excludeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Exclude SpatiaLite system tables from constraint analysis (default: true)",
        ),
    ),
  })
  .strict()
  .default({});

export type ConstraintAnalysisInput = z.infer<typeof ConstraintAnalysisSchema>;

export const SchemaDiffOutputSchema = z
  .object({
    success: z.boolean(),
    sections: z
      .object({
        tables: z
          .object({
            added: z.array(z.object({ name: z.string() })),
            removed: z.array(z.object({ name: z.string() })),
            modified: z.array(
              z.object({
                name: z.string(),
                changes: z.array(ColumnChangeSchema),
              }),
            ),
          })
          .optional(),
        views: z
          .object({
            added: z.array(z.object({ name: z.string() })),
            removed: z.array(z.object({ name: z.string() })),
            modified: z.array(SqlBodyChangeSchema),
          })
          .optional(),
        indexes: z
          .object({
            added: z.array(NamedWithTableSchema),
            removed: z.array(NamedWithTableSchema),
            modified: z.array(SqlBodyChangeSchema),
          })
          .optional(),
        triggers: z
          .object({
            added: z.array(NamedWithTableSchema),
            removed: z.array(NamedWithTableSchema),
            modified: z.array(SqlBodyChangeSchema),
          })
          .optional(),
      })
      .optional(),
    summary: z
      .object({
        totalChanges: z.number(),
        added: z.number(),
        removed: z.number(),
        modified: z.number(),
        severity: z.enum(["none", "low", "medium", "high"]),
      })
      .optional(),
    comparedAt: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const normalizeDiffEndpoint = (val: unknown): unknown => {
  let resolved = val;
  if (typeof resolved === "string") {
    const trimmed = resolved.trim();
    const unquoted = trimmed.replace(/^["'`]|["'`]$/g, "").trim();
    if (unquoted.toLowerCase() === "current") return "current";
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        resolved = JSON.parse(trimmed) as unknown;
      } catch {
        return val;
      }
    }
  }
  if (resolved !== null && resolved !== undefined && typeof resolved === "object") {
    if ("snapshot" in resolved) return resolved["snapshot" as keyof typeof resolved];
    if (Array.isArray(resolved)) return resolved.length === 0 ? {} : { tables: resolved };
    const obj: Record<string, unknown> = { ...resolved };
    const hasSnapshotSection =
      Array.isArray(obj["tables"]) ||
      Array.isArray(obj["views"]) ||
      Array.isArray(obj["indexes"]) ||
      Array.isArray(obj["triggers"]);
    if (hasSnapshotSection) {
      if (typeof obj["success"] === "boolean") delete obj["success"];
      if (typeof obj["count"] === "number") delete obj["count"];
      return obj;
    }
  }
  return resolved;
};

export const SchemaDiffSchema = z
  .object({
    baseline: z
      .preprocess(
        normalizeDiffEndpoint,
        z.union([z.literal("current"), SchemaSnapshotShape]),
      )
      .describe(
        "Baseline schema — 'current' to snapshot live DB, or an inline snapshot object from a previous sqlite_schema_snapshot call",
      ),
    target: z
      .preprocess(
        normalizeDiffEndpoint,
        z.union([z.literal("current"), SchemaSnapshotShape]),
      )
      .describe(
        "Target schema to compare against baseline — 'current' to snapshot live DB, or an inline snapshot object",
      ),
    sections: z
      .preprocess(
        normalizeSections,
        z.array(z.enum(["tables", "views", "indexes", "triggers"])).optional(),
      )
      .optional()
      .describe("Sections to compare (default: all)"),
    excludeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Exclude SpatiaLite system tables when capturing live schema (default: true)",
        ),
    ),
  })
  .strict();

export type SchemaDiffInput = z.infer<typeof SchemaDiffSchema>;
