/**
 * SpatiaLite Zod Schemas
 *
 * Input validation schemas for all SpatiaLite tool parameters.
 */

import { z } from "zod";

/**
 * Coerce string-typed numbers to actual numbers, rejecting hex/binary/octal literals.
 */
const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    const unquoted =
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith("`") && trimmed.endsWith("`"))
        ? trimmed.slice(1, -1).trim()
        : trimmed;
    if (unquoted === "") return undefined;
    if (!/^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(unquoted)) {
      return val;
    }
    const num = Number(unquoted);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

/**
 * Coerce string-typed booleans to actual booleans.
 * Returns undefined for empty strings so the schema default kicks in.
 */
const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return undefined;
    const unquoted =
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith("`") && trimmed.endsWith("`"))
        ? trimmed.slice(1, -1).trim().toLowerCase()
        : trimmed.toLowerCase();
    if (unquoted === "") return undefined;
    if (unquoted === "true" || unquoted === "1") return true;
    if (unquoted === "false" || unquoted === "0") return false;
  }
  return val;
};

/**
 * Coerce Set, Map, numeric TypedArrays, and JSON strings into bind parameter arrays/records.
 */
const coerceBindParams = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>);
  }
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return Object.fromEntries((val as Map<unknown, unknown>).entries());
  }
  if (
    ArrayBuffer.isView(val) &&
    !(val instanceof DataView) &&
    !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
    !(val instanceof Uint8Array)
  ) {
    return Array.from(val as unknown as ArrayLike<unknown>);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) ||
          (typeof parsed === "object" && parsed !== null)
        ) {
          return parsed;
        }
      } catch {
        // Leave as original string so Zod rejects invalid JSON string for params
      }
    }
  }
  return val;
};


const VALID_GEOMETRY_TYPES = [
  "POINT",
  "LINESTRING",
  "POLYGON",
  "MULTIPOINT",
  "MULTILINESTRING",
  "MULTIPOLYGON",
  "GEOMETRY",
  "GEOMETRYCOLLECTION",
] as const;
const VALID_ANALYSIS_TYPES = [
  "nearest_neighbor",
  "point_in_polygon",
  "distance_matrix",
  "spatial_extent",
] as const;
const VALID_INDEX_ACTIONS = ["create", "drop", "check"] as const;
const VALID_FORMATS = ["wkt", "geojson"] as const;
const VALID_OPERATIONS = [
  "buffer",
  "intersection",
  "union",
  "difference",
  "centroid",
  "envelope",
  "simplify",
] as const;

const VALID_COLUMN_TYPES = [
  "TEXT",
  "INTEGER",
  "INT",
  "BIGINT",
  "SMALLINT",
  "TINYINT",
  "REAL",
  "FLOAT",
  "DOUBLE",
  "DECIMAL",
  "NUMBER",
  "BLOB",
  "NUMERIC",
  "VARCHAR",
  "NVARCHAR",
  "CHAR",
  "CLOB",
  "BOOLEAN",
  "BOOL",
  "DATE",
  "DATETIME",
  "TIMESTAMP",
  "JSON",
  "JSONB",
  "UUID",
  "ANY",
] as const;


// Required enum constants exported for handler-level validation.
// Required enums can't use z.preprocess coercion because the SDK's .partial()
// wraps the preprocess in .optional(), but the inner z.enum() still rejects
// undefined — producing raw MCP -32602 errors. Instead, use z.string() in
// the schema and validate in the handler's try/catch.
export {
  VALID_GEOMETRY_TYPES,
  VALID_ANALYSIS_TYPES,
  VALID_INDEX_ACTIONS,
  VALID_FORMATS,
  VALID_OPERATIONS,
  VALID_COLUMN_TYPES,
};

export const LoadSpatialiteSchema = z.object({
  forceReload: z.preprocess(
    coerceBoolean,
    z
      .boolean()
      .optional()
      .default(false)
      .describe("Force reload if already loaded"),
  ),
});

const COLUMN_ITEM_NAME_KEYS = [
  "name",
  "column",
  "col",
  "field",
  "columnName",
  "column_name",
  "colName",
  "col_name",
] as const;
const COLUMN_ITEM_TYPE_KEYS = [
  "type",
  "dataType",
  "data_type",
  "colType",
  "col_type",
  "columnType",
  "column_type",
  "kind",
  "sqlType",
  "sql_type",
] as const;
const COLUMN_ITEM_ALL_KEYS = new Set<string>([
  ...COLUMN_ITEM_NAME_KEYS,
  ...COLUMN_ITEM_TYPE_KEYS,
]);

function splitColumnDefStrings(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  for (const ch of input) {
    if (ch === "(") {
      depth++;
      current += ch;
    } else if (ch === ")" && depth > 0) {
      depth--;
      current += ch;
    } else if (ch === "," && depth === 0) {
      const trimmed = current.trim();
      if (trimmed.length > 0) parts.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }
  const finalTrimmed = current.trim();
  if (finalTrimmed.length > 0) parts.push(finalTrimmed);
  return parts;
}

const AdditionalColumnItemSchema = z.preprocess(
  (raw: unknown) => {
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      const spaceIdx = trimmed.search(/\s/);
      if (spaceIdx > 0) {
        return {
          name: trimmed.slice(0, spaceIdx).trim(),
          type: trimmed.slice(spaceIdx + 1).trim(),
        };
      }
      return { name: trimmed, type: "TEXT" };
    }
    if (
      Array.isArray(raw) &&
      raw.length >= 1 &&
      raw.length <= 2 &&
      typeof raw[0] === "string" &&
      (raw.length === 1 ||
        typeof raw[1] === "string" ||
        raw[1] === null ||
        raw[1] === undefined)
    ) {
      return {
        name: raw[0],
        type:
          typeof raw[1] === "string" && raw[1].trim() !== ""
            ? raw[1]
            : "TEXT",
      };
    }
    if (
      typeof raw === "object" &&
      raw !== null &&
      !Array.isArray(raw) &&
      Object.prototype.toString.call(raw) === "[object Object]"
    ) {
      const record: Record<string, unknown> = { ...raw };
      if (
        !("name" in record) ||
        record["name"] === undefined ||
        record["name"] === null
      ) {
        for (const k of COLUMN_ITEM_NAME_KEYS) {
          if (k in record && record[k] !== undefined && record[k] !== null) {
            record["name"] = record[k];
            break;
          }
        }
      }
      if (
        !("type" in record) ||
        record["type"] === undefined ||
        record["type"] === null
      ) {
        for (const k of COLUMN_ITEM_TYPE_KEYS) {
          if (k in record && record[k] !== undefined && record[k] !== null) {
            record["type"] = record[k];
            break;
          }
        }
      }
      if (
        record["type"] === null ||
        (typeof record["type"] === "string" && record["type"].trim() === "")
      ) {
        delete record["type"];
      }
      return record;
    }
    return raw;
  },
  z.object({
    name: z.string().describe("Column name"),
    type: z.preprocess(
      (val: unknown) =>
        val === null || (typeof val === "string" && val.trim() === "")
          ? undefined
          : val,
      z.string().optional().default("TEXT").describe("Column data type"),
    ),
  }),
);

const coerceAdditionalColumns = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (val instanceof Set) {
    return coerceAdditionalColumns(Array.from(val));
  }
  if (val instanceof Map) {
    return Array.from(val.entries()).map(([k, v]: [unknown, unknown]) =>
      typeof v === "object" && v !== null && !Array.isArray(v)
        ? v
        : {
            name: typeof k === "string" ? k : String(k),
            type:
              typeof v === "string" && v.trim() === "" ? "TEXT" : (v ?? "TEXT"),
          },
    );
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [];
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return coerceAdditionalColumns(parsed);
      } catch {
        // Fall through to comma-split
      }
    }
    return splitColumnDefStrings(trimmed);
  }
  if (
    typeof val === "object" &&
    !Array.isArray(val) &&
    Object.prototype.toString.call(val) === "[object Object]"
  ) {
    const record = val as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 0) return [];
    const hasNameKey = COLUMN_ITEM_NAME_KEYS.some(
      (k) => k in record && typeof record[k] === "string",
    );
    if (hasNameKey && keys.every((k) => COLUMN_ITEM_ALL_KEYS.has(k))) {
      return [record];
    }
    if (
      keys.every(
        (k) =>
          typeof record[k] === "string" ||
          record[k] === null ||
          record[k] === undefined,
      )
    ) {
      return keys.map((name) => {
        const rawType = record[name];
        return {
          name,
          type:
            typeof rawType === "string" && rawType.trim() !== ""
              ? rawType
              : "TEXT",
        };
      });
    }
  }
  return val;
};

export const CreateSpatialTableSchema = z.object({
  tableName: z.string().describe("Name of the spatial table to create"),
  geometryColumn: z.preprocess(
    (val: unknown) => (val === null ? undefined : val),
    z
      .string()
      .optional()
      .default("geom")
      .describe("Name of the geometry column"),
  ),
  geometryType: z.preprocess(
    (val: unknown) => (val === null ? undefined : val),
    z
      .string()
      .optional()
      .default("POINT")
      .describe("Type of geometry to store (e.g., POINT, LINESTRING, POLYGON, MULTIPOINT, MULTILINESTRING, MULTIPOLYGON, GEOMETRY)"),
  ),
  srid: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .min(-1)
      .max(9999999)
      .optional()
      .default(4326)
      .describe("Spatial Reference System ID (4326 for WGS84)"),
  ),
  dimension: z.preprocess(
    (val: unknown) => (val === null ? undefined : val),
    z
      .string()
      .optional()
      .default("XY")
      .describe("Coordinate dimension (XY, XYZ, XYM, XYZM, 2D, 3D)"),
  ),
  additionalColumns: z.preprocess(
    coerceAdditionalColumns,
    z
      .array(AdditionalColumnItemSchema)
      .optional()
      .default([])
      .describe("Additional non-spatial columns"),
  ),
});

export const SpatialQuerySchema = z.object({
  query: z.string().describe("Spatial SQL query using SpatiaLite functions"),
  params: z.preprocess(
    coerceBindParams,
    z
      .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
      .optional()
      .describe("Query parameters (array or object)"),
  ),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().nonnegative().optional().default(100).describe("Maximum rows to return"),
  ),
});

export const SpatialAnalysisSchema = z.object({
  analysisType: z
    .string()
    .describe(
      "Type of spatial analysis: nearest_neighbor, point_in_polygon, distance_matrix, spatial_extent",
    ),
  sourceTable: z.string().describe("Source table for analysis"),
  targetTable: z.preprocess(
    (val: unknown) => (val === null ? undefined : val),
    z
      .string()
      .optional()
      .describe(
        "Target table for operations. For point_in_polygon, this should contain POLYGON geometries while sourceTable contains POINTs",
      ),
  ),
  geometryColumn: z.preprocess(
    (val: unknown) => (val === null ? undefined : val),
    z
      .string()
      .optional()
      .default("geom")
      .describe("Geometry column name for source table"),
  ),
  targetGeometryColumn: z.preprocess(
    (val: unknown) => (val === null ? undefined : val),
    z
      .string()
      .optional()
      .describe("Geometry column name for target table (defaults to geometryColumn)"),
  ),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().nonnegative().optional().default(100).describe("Limit results"),
  ),
  excludeSelf: z.preprocess(
    coerceBoolean,
    z
      .boolean()
      .optional()
      .default(true)
      .describe(
        "For nearest_neighbor and distance_matrix: exclude self-matches when source and target tables are the same (default: true)",
      ),
  ),
  includeGeometry: z.preprocess(
    coerceBoolean,
    z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "Include full WKT geometry in results (default: false to reduce payload size)",
      ),
  ),
});

export const SpatialIndexSchema = z.object({
  tableName: z.string().describe("Name of the spatial table"),
  geometryColumn: z.preprocess(
    (val: unknown) =>
      val === null || (typeof val === "string" && val.trim() === "")
        ? undefined
        : val,
    z
      .string()
      .optional()
      .default("geom")
      .describe("Geometry column name"),
  ),
  action: z.preprocess(
    (val: unknown) =>
      val === null || (typeof val === "string" && val.trim() === "")
        ? undefined
        : val,
    z
      .string()
      .optional()
      .default("create")
      .describe("Action to perform: create, drop, check"),
  ),
});

/**
 * Coerce object-typed GeoJSON to JSON string for SpatiaLite import/transform.
 */
const coerceGeometryData = (val: unknown): unknown => {
  if (
    typeof val === "object" &&
    val !== null &&
    !Array.isArray(val) &&
    Object.prototype.toString.call(val) === "[object Object]" &&
    !Buffer.isBuffer(val) &&
    !ArrayBuffer.isView(val)
  ) {
    try {
      return JSON.stringify(val, (_k, v: unknown) =>
        typeof v === "bigint" ? v.toString() : v,
      );
    } catch {
      return val;
    }
  }
  return val;
};

export const GeometryTransformSchema = z.preprocess(
  (raw: unknown) => {
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
      const record: Record<string, unknown> = { ...raw };
      if (!("distance" in record)) {
        if ("tolerance" in record) {
          record["distance"] = record["tolerance"];
        } else if ("radius" in record) {
          record["distance"] = record["radius"];
        } else if ("width" in record) {
          record["distance"] = record["width"];
        }
      } else if (!("simplifyTolerance" in record) && "tolerance" in record) {
        record["simplifyTolerance"] = record["tolerance"];
      }
      return record;
    }
    return raw;
  },
  z.object({
    operation: z
      .string()
      .describe(
        "Geometry operation: buffer, intersection, union, difference, centroid, envelope, simplify",
      ),
    geometry1: z.preprocess(
      coerceGeometryData,
      z
        .string()
        .max(50000, "WKT geometry exceeds maximum length of 50,000 characters")
        .describe("First geometry (WKT format)"),
    ),
    geometry2: z.preprocess(
      (val: unknown) => (val === null ? undefined : coerceGeometryData(val)),
      z
        .string()
        .max(50000, "WKT geometry exceeds maximum length of 50,000 characters")
        .optional()
        .describe("Second geometry for binary ops"),
    ),
    distance: z.preprocess(
      coerceNumber,
      z
        .number()
        .optional()
        .default(0.001)
        .describe("Distance for buffer or simplify tolerance"),
    ),
    srid: z.preprocess(
      coerceNumber,
      z.number().int().min(-1).max(9999999).optional().default(4326).describe("SRID for result"),
    ),
    simplifyTolerance: z.preprocess(
      coerceNumber,
      z
        .number()
        .optional()
        .describe(
          "For buffer operation: apply ST_Simplify to reduce vertices in output polygon. Recommended: 0.0001-0.001 for lat/lon",
        ),
    ),
  }),
);

export const SpatialImportSchema = z.object({
  tableName: z.string().describe("Target table name"),
  format: z.string().describe("Input format: wkt or geojson"),
  data: z.preprocess(
    coerceGeometryData,
    z.string().describe("Geometry data (WKT string or GeoJSON)"),
  ),
  geometryColumn: z.preprocess(
    (val: unknown) => (val === null ? undefined : val),
    z
      .string()
      .optional()
      .default("geom")
      .describe("Name of the geometry column to insert into"),
  ),
  srid: z.preprocess(
    coerceNumber,
    z.number().int().min(-1).max(9999999).optional().default(4326).describe("SRID of input data"),
  ),
  additionalData: z.preprocess(
    (val: unknown): unknown => {
      if (val === null) return undefined;
      if (val instanceof Map) {
        const rec: Record<string, unknown> = {};
        for (const [k, v] of val.entries()) {
          rec[typeof k === "string" ? k : String(k)] = v;
        }
        return rec;
      }
      return val;
    },
    z
      .record(z.string(), z.unknown())
      .optional()
      .describe("Additional column values"),
  ),
});
