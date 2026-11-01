import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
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
const ColumnChangeSchema = z.object({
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

const SqlBodyChangeSchema = z.object({
  name: z.string(),
  table: z.string().optional(),
  baselineSql: z.string(),
  targetSql: z.string(),
});

const NamedWithTableSchema = z.object({
  name: z.string(),
  table: z.string(),
});

const normalizeSnapshotColumn = (val: unknown): unknown => {
  if (typeof val !== "object" || val === null || Array.isArray(val)) {
    return val;
  }
  const obj: Record<string, unknown> = { ...val };
  if (obj["primaryKey"] === undefined) {
    const rawPk = obj["pk"] ?? obj["primary_key"];
    if (rawPk !== undefined && rawPk !== null) {
      obj["primaryKey"] = typeof rawPk === "number" ? rawPk > 0 : rawPk;
    }
  }
  if (obj["nullable"] === undefined) {
    const rawNotNull = obj["notNull"] ?? obj["notnull"] ?? obj["not_null"];
    if (rawNotNull !== undefined && rawNotNull !== null) {
      const coerced = coerceBoolean(rawNotNull);
      if (typeof coerced === "boolean") {
        obj["nullable"] = !coerced;
      }
    }
  }
  if (obj["defaultValue"] === undefined) {
    const rawDef =
      obj["dflt_value"] ?? obj["default_value"] ?? obj["default"];
    if (rawDef !== undefined) {
      obj["defaultValue"] = rawDef;
    }
  }
  return obj;
};

const normalizeSnapshotTable = (val: unknown): unknown => {
  if (typeof val !== "object" || val === null || Array.isArray(val)) return val;
  const obj: Record<string, unknown> = { ...val };
  if (typeof obj["type"] === "string") {
    if (
      typeof obj["name"] === "string" &&
      obj["name"].length >= 2 &&
      obj["name"].startsWith('"') &&
      obj["name"].endsWith('"')
    ) {
      obj["name"] = obj["name"].slice(1, -1).replace(/""/g, '"');
    }
    delete obj["type"];
  }
  if (typeof obj["strict"] === "boolean") delete obj["strict"];
  if (typeof obj["withoutRowid"] === "boolean") delete obj["withoutRowid"];
  return obj;
};

const normalizeSnapshotView = (val: unknown): unknown => {
  if (typeof val !== "object" || val === null || Array.isArray(val)) return val;
  const obj: Record<string, unknown> = { ...val };
  if (typeof obj["type"] === "string") delete obj["type"];
  if (Array.isArray(obj["columns"])) delete obj["columns"];
  if (obj["sql"] === null) obj["sql"] = "";
  return obj;
};

const normalizeSnapshotIndex = (val: unknown): unknown => {
  if (typeof val !== "object" || val === null || Array.isArray(val)) return val;
  const obj: Record<string, unknown> = { ...val };
  const hasIndexMetadata =
    typeof obj["tableName"] === "string" ||
    typeof obj["partial"] === "boolean" ||
    Array.isArray(obj["columns"]);
  if (obj["table"] === undefined && typeof obj["tableName"] === "string") {
    obj["table"] = obj["tableName"];
  }
  if (typeof obj["tableName"] === "string") delete obj["tableName"];
  if (typeof obj["partial"] === "boolean") delete obj["partial"];
  if (Array.isArray(obj["columns"])) delete obj["columns"];
  if (obj["sql"] === null || (obj["sql"] === undefined && hasIndexMetadata)) {
    obj["sql"] = "";
  }
  return obj;
};

const normalizeSnapshotTrigger = (val: unknown): unknown => {
  if (typeof val !== "object" || val === null || Array.isArray(val)) return val;
  const obj: Record<string, unknown> = { ...val };
  const hasTriggerMetadata =
    typeof obj["tableName"] === "string" ||
    typeof obj["timing"] === "string" ||
    typeof obj["event"] === "string";
  if (obj["table"] === undefined && typeof obj["tableName"] === "string") {
    obj["table"] = obj["tableName"];
  }
  if (typeof obj["tableName"] === "string") delete obj["tableName"];
  if (typeof obj["timing"] === "string") delete obj["timing"];
  if (typeof obj["event"] === "string") delete obj["event"];
  if (obj["sql"] === null || (obj["sql"] === undefined && hasTriggerMetadata)) {
    obj["sql"] = "";
  }
  return obj;
};

export const SchemaSnapshotShape = z.object({
  tables: z
    .array(
      z.preprocess(
        normalizeSnapshotTable,
        z.object({
          name: z.string(),
          columnCount: z.number().optional(),
          rowCount: z.number().optional(),
          columns: z
            .array(
              z.preprocess(
                normalizeSnapshotColumn,
                z.object({
                  name: z.string(),
                  type: z.string().optional().default("UNKNOWN"),
                  nullable: z.preprocess(
                    coerceBoolean,
                    z.boolean().optional().default(true),
                  ),
                  primaryKey: z.preprocess(
                    coerceBoolean,
                    z.boolean().optional().default(false),
                  ),
                  defaultValue: z.unknown().optional(),
                }),
              ),
            )
            .optional(),
        }).strict(),
      ),
    )
    .optional(),
  views: z
    .array(
      z.preprocess(
        normalizeSnapshotView,
        z.object({ name: z.string(), sql: z.string() }).strict(),
      ),
    )
    .optional(),
  indexes: z
    .array(
      z.preprocess(
        normalizeSnapshotIndex,
        z.object({
          name: z.string(),
          table: z.string(),
          unique: z.preprocess(
            coerceBoolean,
            z.boolean().optional().default(false),
          ),
          sql: z.string(),
        }).strict(),
      ),
    )
    .optional(),
  triggers: z
    .array(
      z.preprocess(
        normalizeSnapshotTrigger,
        z.object({
          name: z.string(),
          table: z.string(),
          sql: z.string(),
        }).strict(),
      ),
    )
    .optional(),
}).strict();

export const SchemaSnapshotOutputSchema = z
  .object({
    success: z.boolean(),
    snapshot: SchemaSnapshotShape.optional(),
    stats: z
      .object({
        tables: z.number(),
        views: z.number(),
        indexes: z.number(),
        triggers: z.number(),
      })
      .optional(),
    generatedAt: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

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

const SECTION_ALIAS_MAP: Record<string, string> = {
  table: "tables",
  view: "views",
  index: "indexes",
  indices: "indexes",
  trigger: "triggers",
};

const unquoteSectionItem = (s: string): string => {
  const raw = s.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase();
  return SECTION_ALIAS_MAP[raw] ?? raw;
};

const unwrapWildcardSections = (arr: unknown[]): unknown =>
  arr.length > 0 && arr.every((x) => x === "all" || x === "*") ? undefined : arr;

const normalizeSections = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return normalizeSections(Array.from(val as Iterable<unknown>));
  }
  if (typeof val === "string") {
    const rawTrimmed = val.trim();
    if (rawTrimmed.startsWith("[") && rawTrimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(rawTrimmed);
        if (Array.isArray(parsed)) {
          return normalizeSections(parsed);
        }
      } catch {
        // Fall through to comma/string handling
      }
    }
    const trimmed = unquoteSectionItem(rawTrimmed);
    if (trimmed.includes(",")) {
      const parts = rawTrimmed
        .split(",")
        .map(unquoteSectionItem)
        .filter((s) => s.length > 0);
      return unwrapWildcardSections(parts.length > 0 ? parts : [trimmed]);
    }
    return unwrapWildcardSections([trimmed]);
  }
  if (Array.isArray(val)) {
    const mapped = val.flatMap((item: unknown) => {
      if (typeof item === "string") {
        const rawTrimmed = item.trim();
        if (rawTrimmed.startsWith("[") && rawTrimmed.endsWith("]")) {
          try {
            const parsed: unknown = JSON.parse(rawTrimmed);
            if (Array.isArray(parsed)) {
              const nested = normalizeSections(parsed);
              return Array.isArray(nested)
                ? (nested as unknown[])
                : nested === undefined
                  ? ["all"]
                  : [nested];
            }
          } catch {
            // Fall through
          }
        }
        const trimmed = unquoteSectionItem(rawTrimmed);
        if (trimmed.includes(",")) {
          const parts = rawTrimmed
            .split(",")
            .map(unquoteSectionItem)
            .filter((s) => s.length > 0);
          return parts.length > 0 ? parts : [trimmed];
        }
        return [trimmed];
      }
      return [item];
    });
    return unwrapWildcardSections(mapped);
  }
  return val;
};

export const SchemaSnapshotSchema = z
  .object({
    sections: z
      .preprocess(
        normalizeSections,
        z.array(z.enum(["tables", "views", "indexes", "triggers"])).optional(),
      )
      .optional()
      .describe("Specific sections to include (default: all)"),
    compact: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe(
          "Omit column details from tables section for reduced payload (default: false)",
        )
    ),
    excludeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Exclude SpatiaLite system tables, views, indexes, and triggers (default: true)",
        )
    ),
  })
  .strict()
  .default({ compact: false });

export type SchemaSnapshotInput = z.infer<typeof SchemaSnapshotSchema>;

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
        )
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

const normalizeDiffEndpoint = (val: unknown): unknown => {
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
        )
    ),
  })
  .strict();

export type SchemaDiffInput = z.infer<typeof SchemaDiffSchema>;

