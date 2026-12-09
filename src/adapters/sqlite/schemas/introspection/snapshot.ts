import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { setSafeOwnProp } from "../../../sqlite-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers-quoting.js";
import {
  INVALID_GRAPH_DIRECT_INPUT,
  preprocessGraphCodeModeContainer,
} from "./dependencies-preprocess.js";
import {
  INVALID_SNAPSHOT_DIRECT_INPUT,
  SECTION_ALIAS_MAP,
  coerceOptionalCount,
  coerceOptionalSnapshotArray,
  coerceSnapshotBoolean as coerceBoolean,
  directSnapshotNullToUndefined,
  normalizeSections,
  normalizeSnapshotColumn,
  preprocessSchemaSnapshotDirectInput,
  toPlainRecordIfMap,
  unquoteSectionItem,
  unwrapWildcardSections,
} from "./snapshot-preprocess.js";

export {
  SECTION_ALIAS_MAP,
  coerceBoolean,
  coerceOptionalCount,
  coerceOptionalSnapshotArray,
  normalizeSections,
  normalizeSnapshotColumn,
  unquoteSectionItem,
  unwrapWildcardSections,
};

export const normalizeSnapshotTable = (val: unknown): unknown => {
  const resolved = toPlainRecordIfMap(val);
  if (
    typeof resolved !== "object" ||
    resolved === null ||
    Array.isArray(resolved)
  ) {
    return val;
  }
  const obj: Record<string, unknown> = { ...resolved };
  const isFromDescribeOrList =
    typeof obj["type"] === "string" ||
    typeof obj["table"] === "string" ||
    typeof obj["tableName"] === "string" ||
    typeof obj["strict"] === "boolean" ||
    typeof obj["withoutRowid"] === "boolean" ||
    typeof obj["success"] === "boolean";
  if (obj["name"] === undefined) {
    if (typeof obj["table"] === "string") {
      obj["name"] = obj["table"];
    } else if (typeof obj["tableName"] === "string") {
      obj["name"] = obj["tableName"];
    }
  }
  const skipTable = typeof obj["table"] === "string";
  const skipTableName = typeof obj["tableName"] === "string";
  const skipSuccess = typeof obj["success"] === "boolean";
  const skipType = typeof obj["type"] === "string";
  const skipStrict = typeof obj["strict"] === "boolean";
  const skipWithoutRowid = typeof obj["withoutRowid"] === "boolean";
  if (isFromDescribeOrList && typeof obj["name"] === "string") {
    const trimmed = obj["name"].trim();
    const unquoted = unquoteIdentifier(trimmed);
    if (unquoted !== trimmed) {
      obj["name"] = unquoted;
    } else if (trimmed.includes(".")) {
      const parsed = parseTableReference(trimmed);
      if (parsed.schema?.toLowerCase() === "main" && parsed.table.trim() !== "") {
        obj["name"] = parsed.table;
      }
    }
  }
  const out: Record<string, unknown> = {};
  for (const k in obj) {
    if (!Object.hasOwn(obj, k)) continue;
    if (
      (k === "table" && skipTable) ||
      (k === "tableName" && skipTableName) ||
      (k === "success" && skipSuccess) ||
      (k === "type" && skipType) ||
      (k === "strict" && skipStrict) ||
      (k === "withoutRowid" && skipWithoutRowid)
    ) {
      continue;
    }
    setSafeOwnProp(out, k, obj[k]);
  }
  return out;
};

export const normalizeSnapshotView = (val: unknown): unknown => {
  const resolved = toPlainRecordIfMap(val);
  if (
    typeof resolved !== "object" ||
    resolved === null ||
    Array.isArray(resolved)
  ) {
    return val;
  }
  const obj: Record<string, unknown> = { ...resolved };
  if (typeof obj["name"] === "string") {
    const trimmed = obj["name"].trim();
    const unquoted = unquoteIdentifier(trimmed);
    if (unquoted !== trimmed) {
      obj["name"] = unquoted;
    } else if (trimmed.includes(".")) {
      const parsed = parseTableReference(trimmed);
      if (parsed.schema?.toLowerCase() === "main" && parsed.table.trim() !== "") {
        obj["name"] = parsed.table;
      }
    }
  }
  const skipType = typeof obj["type"] === "string";
  const skipCols = Array.isArray(obj["columns"]);
  const out: Record<string, unknown> = {};
  for (const k in obj) {
    if (!Object.hasOwn(obj, k)) continue;
    if ((k === "type" && skipType) || (k === "columns" && skipCols)) continue;
    setSafeOwnProp(out, k, k === "sql" && obj[k] === null ? "" : obj[k]);
  }
  return out;
};

export const normalizeSnapshotIndex = (val: unknown): unknown => {
  const resolved = toPlainRecordIfMap(val);
  if (
    typeof resolved !== "object" ||
    resolved === null ||
    Array.isArray(resolved)
  ) {
    return val;
  }
  const obj: Record<string, unknown> = { ...resolved };
  const hasIndexMetadata =
    typeof obj["tableName"] === "string" ||
    typeof obj["partial"] === "boolean" ||
    Array.isArray(obj["columns"]);
  if (obj["table"] === undefined && typeof obj["tableName"] === "string") {
    obj["table"] = obj["tableName"];
  }
  const skipTableName = typeof obj["tableName"] === "string";
  const skipPartial = typeof obj["partial"] === "boolean";
  const skipCols = Array.isArray(obj["columns"]);
  const out: Record<string, unknown> = {};
  for (const k in obj) {
    if (!Object.hasOwn(obj, k)) continue;
    if (
      (k === "tableName" && skipTableName) ||
      (k === "partial" && skipPartial) ||
      (k === "columns" && skipCols)
    ) {
      continue;
    }
    setSafeOwnProp(out, k, obj[k]);
  }
  if (out["sql"] === null || (out["sql"] === undefined && hasIndexMetadata)) {
    out["sql"] = "";
  }
  return out;
};

export const normalizeSnapshotTrigger = (val: unknown): unknown => {
  const resolved = toPlainRecordIfMap(val);
  if (
    typeof resolved !== "object" ||
    resolved === null ||
    Array.isArray(resolved)
  ) {
    return val;
  }
  const obj: Record<string, unknown> = { ...resolved };
  const hasTriggerMetadata =
    typeof obj["tableName"] === "string" ||
    typeof obj["timing"] === "string" ||
    typeof obj["event"] === "string";
  if (obj["table"] === undefined && typeof obj["tableName"] === "string") {
    obj["table"] = obj["tableName"];
  }
  const skipTableName = typeof obj["tableName"] === "string";
  const skipTiming = typeof obj["timing"] === "string";
  const skipEvent = typeof obj["event"] === "string";
  const out: Record<string, unknown> = {};
  for (const k in obj) {
    if (!Object.hasOwn(obj, k)) continue;
    if (
      (k === "tableName" && skipTableName) ||
      (k === "timing" && skipTiming) ||
      (k === "event" && skipEvent)
    ) {
      continue;
    }
    setSafeOwnProp(out, k, obj[k]);
  }
  if (out["sql"] === null || (out["sql"] === undefined && hasTriggerMetadata)) {
    out["sql"] = "";
  }
  return out;
};

export const NonEmptySnapshotNameSchema = z
  .string()
  .refine((val) => val.trim().length > 0, "Name cannot be empty");

export const SchemaSnapshotShape = z
  .object({
    tables: z.preprocess(
      coerceOptionalSnapshotArray,
      z
        .array(
          z.preprocess(
            normalizeSnapshotTable,
            z
              .object({
                name: NonEmptySnapshotNameSchema,
                columnCount: z.preprocess(
                  coerceOptionalCount,
                  z.number().optional(),
                ),
                rowCount: z.preprocess(
                  coerceOptionalCount,
                  z.number().optional(),
                ),
                columns: z.preprocess(
                  coerceOptionalSnapshotArray,
                  z
                    .array(
                      z.preprocess(
                        normalizeSnapshotColumn,
                        z.object({
                          name: NonEmptySnapshotNameSchema,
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
                ),
              })
              .strict(),
          ),
        )
        .optional(),
    ),
    views: z.preprocess(
      coerceOptionalSnapshotArray,
      z
        .array(
          z.preprocess(
            normalizeSnapshotView,
            z.object({ name: NonEmptySnapshotNameSchema, sql: z.string() }).strict(),
          ),
        )
        .optional(),
    ),
    indexes: z.preprocess(
      coerceOptionalSnapshotArray,
      z
        .array(
          z.preprocess(
            normalizeSnapshotIndex,
            z
              .object({
                name: NonEmptySnapshotNameSchema,
                table: NonEmptySnapshotNameSchema,
                unique: z.preprocess(
                  coerceBoolean,
                  z.boolean().optional().default(false),
                ),
                sql: z.string(),
              })
              .strict(),
          ),
        )
        .optional(),
    ),
    triggers: z.preprocess(
      coerceOptionalSnapshotArray,
      z
        .array(
          z.preprocess(
            normalizeSnapshotTrigger,
            z
              .object({
                name: NonEmptySnapshotNameSchema,
                table: NonEmptySnapshotNameSchema,
                sql: z.string(),
              })
              .strict(),
          ),
        )
        .optional(),
    ),
  })
  .strict();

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

const SNAPSHOT_SECTIONS = ["tables", "views", "indexes", "triggers"] as const;

// [INVARIANT]: Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess, field-level .default(...), or Code Mode coercers
// so McpServer.normalizeObjectSchema() emits full JSON Schema properties in tools/list
// and Direct MCP validates literal inputs deterministically.
export const SchemaSnapshotSchema = z
  .object({
    sections: z
      .preprocess(
        directSnapshotNullToUndefined,
        z.array(z.enum(SNAPSHOT_SECTIONS)).optional(),
      )
      .describe("Specific sections to include (default: all)"),
    compact: z
      .preprocess(directSnapshotNullToUndefined, z.boolean().optional())
      .describe(
        "Omit column details from tables section for reduced payload (default: false)",
      ),
    excludeSystemTables: z
      .preprocess(directSnapshotNullToUndefined, z.boolean().optional())
      .describe(
        "Exclude SpatiaLite system tables, views, indexes, and triggers (default: true)",
      ),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_schema_snapshot`. */
export const SchemaSnapshotDirectPostPreprocessSchema = z
  .object({
    sections: z
      .array(z.enum(SNAPSHOT_SECTIONS))
      .optional()
      .describe("Specific sections to include (default: all)"),
    compact: z
      .boolean()
      .optional()
      .describe(
        "Omit column details from tables section for reduced payload (default: false)",
      ),
    excludeSystemTables: z
      .boolean()
      .optional()
      .describe(
        "Exclude SpatiaLite system tables, views, indexes, and triggers (default: true)",
      ),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_schema_snapshot`. */
export const SchemaSnapshotValidationSchema = buildValidatedPreprocessSchema(
  preprocessSchemaSnapshotDirectInput,
  INVALID_SNAPSHOT_DIRECT_INPUT,
  SchemaSnapshotDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_schema_snapshot`. */
export const SchemaSnapshotPostPreprocessSchema = z
  .object({
    sections: z
      .preprocess(
        normalizeSections,
        z.array(z.enum(SNAPSHOT_SECTIONS)).optional(),
      )
      .describe("Specific sections to include (default: all)"),
    compact: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Omit column details from tables section for reduced payload (default: false)",
        ),
    ),
    excludeSystemTables: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .describe(
          "Exclude SpatiaLite system tables, views, indexes, and triggers (default: true)",
        ),
    ),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_schema_snapshot`. */
export const SchemaSnapshotCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessGraphCodeModeContainer,
    INVALID_GRAPH_DIRECT_INPUT,
    SchemaSnapshotPostPreprocessSchema,
  );

export type SchemaSnapshotInput = z.infer<typeof SchemaSnapshotSchema>;
