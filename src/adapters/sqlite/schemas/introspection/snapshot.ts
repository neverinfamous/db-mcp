import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers-quoting.js";

export const coerceBoolean = (val: unknown): unknown => {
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

export const coerceOptionalCount = (val: unknown): unknown => {
  if (val === null || val === undefined) return undefined;
  if (typeof val === "bigint") return Number(val);
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^["'`]|["'`]$/g, "").trim();
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
  }
  return val;
};

export const coerceOptionalSnapshotArray = (val: unknown): unknown => {
  if (val === null || val === undefined) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>);
  }
  return val;
};

const toPlainRecordIfMap = (val: unknown): unknown => {
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return Object.fromEntries(
      Array.from((val as Map<unknown, unknown>).entries(), ([k, v]) => [
        String(k),
        v,
      ]),
    );
  }
  return val;
};

export const normalizeSnapshotColumn = (val: unknown): unknown => {
  const resolved = toPlainRecordIfMap(val);
  if (
    typeof resolved !== "object" ||
    resolved === null ||
    Array.isArray(resolved)
  ) {
    return val;
  }
  const obj: Record<string, unknown> = { ...resolved };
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
  if (typeof obj["table"] === "string") delete obj["table"];
  if (typeof obj["tableName"] === "string") delete obj["tableName"];
  if (typeof obj["success"] === "boolean") delete obj["success"];
  if (typeof obj["type"] === "string") delete obj["type"];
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
  if (typeof obj["strict"] === "boolean") delete obj["strict"];
  if (typeof obj["withoutRowid"] === "boolean") delete obj["withoutRowid"];
  return obj;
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
  if (typeof obj["type"] === "string") delete obj["type"];
  if (Array.isArray(obj["columns"])) delete obj["columns"];
  if (obj["sql"] === null) obj["sql"] = "";
  return obj;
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
  if (typeof obj["tableName"] === "string") delete obj["tableName"];
  if (typeof obj["partial"] === "boolean") delete obj["partial"];
  if (Array.isArray(obj["columns"])) delete obj["columns"];
  if (obj["sql"] === null || (obj["sql"] === undefined && hasIndexMetadata)) {
    obj["sql"] = "";
  }
  return obj;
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
  if (typeof obj["tableName"] === "string") delete obj["tableName"];
  if (typeof obj["timing"] === "string") delete obj["timing"];
  if (typeof obj["event"] === "string") delete obj["event"];
  if (obj["sql"] === null || (obj["sql"] === undefined && hasTriggerMetadata)) {
    obj["sql"] = "";
  }
  return obj;
};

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
                name: z.string(),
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
            z.object({ name: z.string(), sql: z.string() }).strict(),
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
                name: z.string(),
                table: z.string(),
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
                name: z.string(),
                table: z.string(),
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

export const SECTION_ALIAS_MAP: Record<string, string> = {
  table: "tables",
  view: "views",
  index: "indexes",
  indices: "indexes",
  trigger: "triggers",
  "missing-pk": "missing_pk",
  "missing-not-null": "missing_not_null",
  "unindexed-fk": "unindexed_fk",
  "missing-fk": "missing_fk",
};

export const unquoteSectionItem = (s: string): string => {
  const raw = s.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase();
  return SECTION_ALIAS_MAP[raw] ?? raw;
};

export const unwrapWildcardSections = (arr: unknown[]): unknown =>
  arr.length > 0 && arr.every((x) => x === "all" || x === "*") ? undefined : arr;

export const normalizeSections = (val: unknown): unknown => {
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

// [INVARIANT]: Keep top-level schemas as z.object(...) without trailing .default(...)
// so McpServer.normalizeObjectSchema() emits full JSON Schema properties in tools/list.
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

export type SchemaSnapshotInput = z.infer<typeof SchemaSnapshotSchema>;
