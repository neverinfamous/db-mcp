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

const unwrapSingleTableInput = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
    return val[0];
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    const arr = Array.from(val as Iterable<unknown>);
    if (arr.length === 1 && typeof arr[0] === "string") {
      return arr[0];
    }
  }
  return val;
};

// [INVARIANT]: Keep top-level schemas as z.object(...) without trailing .default({})
// so McpServer.normalizeObjectSchema() emits full JSON Schema properties in tools/list.
export const ConstraintAnalysisSchema = z
  .object({
    table: z
      .preprocess(
        unwrapSingleTableInput,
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
  .strict();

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
  if (
    resolved instanceof Set ||
    Object.prototype.toString.call(resolved) === "[object Set]"
  ) {
    resolved = Array.from(resolved as Iterable<unknown>);
  }
  if (Array.isArray(resolved) && resolved.length === 1) {
    const first: unknown = resolved[0];
    if (typeof first === "string") {
      const u = first.trim().replace(/^["'`]|["'`]$/g, "").trim();
      if (u.toLowerCase() === "current") return "current";
    }
  }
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
  if (
    resolved instanceof Map ||
    Object.prototype.toString.call(resolved) === "[object Map]"
  ) {
    resolved = Object.fromEntries(
      Array.from((resolved as Map<unknown, unknown>).entries(), ([k, v]) => [
        String(k),
        v,
      ]),
    );
  }
  if (
    resolved !== null &&
    resolved !== undefined &&
    typeof resolved === "object"
  ) {
    if ("snapshot" in resolved) {
      const inner = resolved["snapshot" as keyof typeof resolved];
      return inner !== undefined && inner !== null
        ? normalizeDiffEndpoint(inner)
        : inner;
    }
    if (Array.isArray(resolved)) {
      if (resolved.length === 0) return {};
      return normalizeDiffEndpoint({ tables: resolved });
    }
    if (Object.prototype.toString.call(resolved) !== "[object Object]") {
      return { __invalidDiffEndpoint: true };
    }
    const obj: Record<string, unknown> = {};
    for (const key of Object.keys(resolved)) {
      obj[key] = resolved[key as keyof typeof resolved];
    }
    for (const secKey of ["tables", "views", "indexes", "triggers"] as const) {
      if (obj[secKey] === null) {
        Reflect.deleteProperty(obj, secKey);
      } else if (
        obj[secKey] instanceof Set ||
        Object.prototype.toString.call(obj[secKey]) === "[object Set]"
      ) {
        obj[secKey] = Array.from(obj[secKey] as Iterable<unknown>);
      }
    }
    if (
      obj["tables"] === undefined &&
      obj["views"] === undefined &&
      obj["indexes"] === undefined &&
      obj["triggers"] === undefined &&
      Array.isArray(obj["columns"]) &&
      (typeof obj["name"] === "string" ||
        typeof obj["table"] === "string" ||
        typeof obj["tableName"] === "string")
    ) {
      return { tables: [obj] };
    }
    if (Array.isArray(obj["tables"])) {
      const rawTables = obj["tables"] as unknown[];
      const hasListTableItems = rawTables.some(
        (t) =>
          typeof t === "object" &&
          t !== null &&
          typeof Reflect.get(t, "type") === "string",
      );
      if (hasListTableItems) {
        obj["tables"] = rawTables.filter((t) => {
          if (typeof t === "object" && t !== null) {
            const tType: unknown = Reflect.get(t, "type");
            if (typeof tType === "string" && tType.toLowerCase() === "view") {
              return false;
            }
          }
          return true;
        });
      }
    }
    if (Array.isArray(obj["indexes"])) {
      const rawIndexes = obj["indexes"] as unknown[];
      const isGetIndexesResult =
        typeof obj["success"] === "boolean" ||
        rawIndexes.some(
          (idx) =>
            typeof idx === "object" &&
            idx !== null &&
            (typeof Reflect.get(idx, "partial") === "boolean" ||
              Array.isArray(Reflect.get(idx, "columns")) ||
              typeof Reflect.get(idx, "tableName") === "string"),
        );
      if (isGetIndexesResult) {
        obj["indexes"] = rawIndexes.filter((idx) => {
          if (typeof idx === "object" && idx !== null) {
            const idxName: unknown = Reflect.get(idx, "name");
            if (typeof idxName === "string") {
              const lower = idxName.toLowerCase();
              if (lower.startsWith("sqlite_") || lower.startsWith("_mcp_")) {
                return false;
              }
            }
          }
          return true;
        });
      }
    }
    const hasSnapshotSection =
      Array.isArray(obj["tables"]) ||
      Array.isArray(obj["views"]) ||
      Array.isArray(obj["indexes"]) ||
      Array.isArray(obj["triggers"]);
    if (hasSnapshotSection) {
      if (typeof obj["success"] === "boolean") delete obj["success"];
      if (typeof obj["count"] === "number") delete obj["count"];
      if (typeof obj["viewCount"] === "number") delete obj["viewCount"];
      if (typeof obj["totalCount"] === "number") delete obj["totalCount"];
      if (typeof obj["stats"] === "object") delete obj["stats"];
      if (typeof obj["generatedAt"] === "string") delete obj["generatedAt"];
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
