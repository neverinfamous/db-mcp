/**
 * SpatiaLite Table Creation Helpers
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  rowString,
  rowNumber,
  rowNumberOrNull,
} from "../../../../utils/row-accessors.js";

export const RESERVED_SPATIAL_COLUMNS = new Set([
  "id",
  "rowid",
  "_rowid_",
  "oid",
]);

export function normalizeSpatialTableName(raw: string): string {
  let trimmed = raw.trim().replace(/\s*\.\s*/g, ".");
  const outerUnquoted = unquoteIdentifier(trimmed);
  if (outerUnquoted !== trimmed && outerUnquoted.trim() !== "") {
    trimmed = outerUnquoted.trim().replace(/\s*\.\s*/g, ".");
  }
  const parsedRef = parseTableReference(trimmed);
  if (parsedRef.schema !== undefined) {
    if (parsedRef.schema.trim().toLowerCase() === "main") {
      const tbl = parsedRef.table.trim();
      const unquotedTbl = unquoteIdentifier(tbl);
      return unquotedTbl !== tbl && unquotedTbl.trim() !== ""
        ? unquotedTbl
        : tbl;
    }
    return trimmed;
  }
  const unquoted = unquoteIdentifier(trimmed);
  if (unquoted !== trimmed && unquoted.trim() !== "") {
    return unquoted;
  }
  return trimmed;
}

function quoteIfDottedSegment(ident: string): string {
  return ident.includes(".") || ident.startsWith(".")
    ? `"${ident.replace(/"/g, '""')}"`
    : ident;
}

function splitTopLevelUnquotedDots(raw: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && raw[i + 1] === quoteChar) {
          current += raw[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
}

function resolveDottedParts(
  raw: string,
  isTblSchemaPrefix: boolean,
  rawTblSchema: string,
): { tableName: string; colName: string } | null {
  let trimmed = raw.trim().replace(/\s*\.\s*/g, ".");
  const outerUnquoted = unquoteIdentifier(trimmed);
  if (outerUnquoted !== trimmed && outerUnquoted.trim() !== "") {
    trimmed = outerUnquoted.trim().replace(/\s*\.\s*/g, ".");
  }
  const dotParts = splitTopLevelUnquotedDots(trimmed).filter((p) => p !== "");
  if (dotParts.length === 3) {
    const [p0, p1, p2] = dotParts;
    if (p0 !== undefined && p1 !== undefined && p2 !== undefined) {
      const cleanSchema = unquoteIdentifier(p0).trim();
      const cleanTbl = unquoteIdentifier(p1).trim();
      const cleanCol = unquoteIdentifier(p2).trim();
      if (cleanSchema !== "" && cleanTbl !== "" && cleanCol !== "") {
        const effectiveSchema =
          isTblSchemaPrefix && rawTblSchema !== "main"
            ? rawTblSchema
            : cleanSchema;
        return {
          tableName: `${effectiveSchema}.${quoteIfDottedSegment(cleanTbl)}`,
          colName: quoteIfDottedSegment(cleanCol),
        };
      }
    }
  } else if (dotParts.length === 2) {
    const [p0, p1] = dotParts;
    if (p0 !== undefined && p1 !== undefined) {
      const cleanTbl = unquoteIdentifier(p0).trim();
      const cleanCol = unquoteIdentifier(p1).trim();
      if (cleanTbl !== "" && cleanCol !== "") {
        const quotedTbl = quoteIfDottedSegment(cleanTbl);
        return {
          tableName: isTblSchemaPrefix
            ? `${rawTblSchema}.${quotedTbl}`
            : quotedTbl,
          colName: quoteIfDottedSegment(cleanCol),
        };
      }
    }
  }
  return null;
}

export function deriveTableNameFromGeometryColumn(
  aliased: Record<string, unknown>,
  rawSchema: unknown,
): void {
  const unwrapSingleToken = (val: unknown): unknown => {
    if (
      val instanceof Set ||
      Object.prototype.toString.call(val) === "[object Set]"
    ) {
      const arr = Array.from(val as Iterable<unknown>);
      return arr.length === 1 ? unwrapSingleToken(arr[0]) : val;
    }
    if (Array.isArray(val)) {
      return val.length === 1 ? unwrapSingleToken(val[0]) : val;
    }
    return val;
  };
  for (const key of ["tableName", "geometryColumn"] as const) {
    const unwrapped = unwrapSingleToken(aliased[key]);
    if (typeof unwrapped === "string") {
      aliased[key] = unwrapped;
    }
  }
  const rawTblVal = aliased["tableName"];
  const rawTblSchema =
    typeof rawTblVal === "string"
      ? unquoteIdentifier(rawTblVal.trim()).trim().toLowerCase()
      : "";
  const isTblSchemaPrefix =
    rawSchema === undefined &&
    (rawTblSchema === "main" || rawTblSchema === "temp") &&
    ((typeof aliased["geometryColumn"] === "string" &&
      aliased["geometryColumn"].includes(".")) ||
      aliased["additionalColumns"] !== undefined);
  const hasTableName =
    typeof rawTblVal === "string" &&
    rawTblVal.trim() !== "" &&
    !isTblSchemaPrefix;
  if (!hasTableName && typeof aliased["geometryColumn"] === "string") {
    const resolved = resolveDottedParts(
      aliased["geometryColumn"],
      isTblSchemaPrefix,
      rawTblSchema,
    );
    if (resolved !== null) {
      aliased["tableName"] = resolved.tableName;
      aliased["geometryColumn"] = resolved.colName;
      return;
    }
  }
  if (!hasTableName && aliased["additionalColumns"] !== undefined) {
    const rawAddCols = aliased["additionalColumns"];
    const firstColCandidate: unknown = Array.isArray(rawAddCols)
      ? (rawAddCols as unknown[])[0]
      : rawAddCols instanceof Set ||
          Object.prototype.toString.call(rawAddCols) === "[object Set]"
        ? Array.from(rawAddCols as Iterable<unknown>)[0]
        : typeof rawAddCols === "string"
          ? rawAddCols.split(",")[0]
          : typeof rawAddCols === "object" && rawAddCols !== null
            ? (rawAddCols as Record<string, unknown>)["name"] ??
              (rawAddCols as Record<string, unknown>)["column"] ??
              (rawAddCols as Record<string, unknown>)["col"] ??
              (rawAddCols as Record<string, unknown>)["field"] ??
              Object.keys(rawAddCols)[0]
            : undefined;
    const rawColName =
      typeof firstColCandidate === "string"
        ? firstColCandidate.trim().split(/\s+/)[0]
        : Array.isArray(firstColCandidate) &&
            typeof firstColCandidate[0] === "string"
          ? firstColCandidate[0].trim()
          : typeof firstColCandidate === "object" &&
              firstColCandidate !== null &&
              typeof (firstColCandidate as Record<string, unknown>)["name"] ===
                "string"
            ? ((firstColCandidate as Record<string, unknown>)["name"] as string)
            : undefined;
    if (typeof rawColName === "string" && rawColName.includes(".")) {
      const resolved = resolveDottedParts(
        rawColName,
        isTblSchemaPrefix,
        rawTblSchema,
      );
      if (resolved !== null) {
        aliased["tableName"] = resolved.tableName;
      }
    }
  }
}

export function normalizeSpatialColumnName(
  raw: string,
  tableName: string,
): string {
  let trimmed = raw.trim().replace(/\s*\.\s*/g, ".");
  const outerUnquoted = unquoteIdentifier(trimmed);
  if (outerUnquoted !== trimmed && outerUnquoted.trim() !== "") {
    trimmed = outerUnquoted.trim().replace(/\s*\.\s*/g, ".");
  }
  const parsedRef = parseTableReference(trimmed);
  if (parsedRef.schema !== undefined) {
    if (parsedRef.schema.trim().toLowerCase() === "main") {
      const innerRef = parseTableReference(parsedRef.table.trim());
      if (innerRef.schema?.trim().toLowerCase() === tableName.toLowerCase()) {
        const col = innerRef.table.trim();
        const unquotedCol = unquoteIdentifier(col);
        return unquotedCol !== col && unquotedCol.trim() !== ""
          ? unquotedCol
          : col;
      }
    }
    if (parsedRef.schema.trim().toLowerCase() === tableName.toLowerCase()) {
      const col = parsedRef.table.trim();
      const unquotedCol = unquoteIdentifier(col);
      return unquotedCol !== col && unquotedCol.trim() !== ""
        ? unquotedCol
        : col;
    }
  }
  const unquoted = unquoteIdentifier(trimmed);
  if (unquoted !== trimmed && unquoted.trim() !== "") {
    return unquoted;
  }
  return trimmed;
}

export interface SpatialTableVerificationParams {
  tableName: string;
  geometryColumn: string;
  geometryType: string;
  dimension: string;
  srid: number;
  additionalColumns: { name: string; type: string }[];
}

const GEOMETRY_TYPE_MAP: Record<number, string> = {
  0: "GEOMETRY",
  1: "POINT",
  2: "LINESTRING",
  3: "POLYGON",
  4: "MULTIPOINT",
  5: "MULTILINESTRING",
  6: "MULTIPOLYGON",
  7: "GEOMETRYCOLLECTION",
};

/**
 * Check if the target table/view already exists in `main` or `temp`, or has
 * existing/orphaned SpatiaLite metadata. Returns an early handler response
 * object if table creation should not proceed, or `null` if ready to create.
 */
export async function verifyExistingSpatialTable(
  adapter: NativeSqliteAdapter,
  params: SpatialTableVerificationParams,
): Promise<unknown> {
  const {
    tableName,
    geometryColumn,
    geometryType,
    dimension,
    srid,
    additionalColumns,
  } = params;

  // Check if table or view already exists in main schema (case-insensitive to match SQLite behavior)
  const existsCheck = await adapter.executeReadQuery(
    `SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND LOWER(name)=LOWER(?)`,
    [tableName],
  );
  const alreadyExists =
    existsCheck.rows != null && existsCheck.rows.length > 0;
  const existingObjType = rowString(existsCheck.rows?.[0], "type", "table");

  if (alreadyExists && existingObjType === "view") {
    return {
      success: false,
      error: `Cannot create spatial table '${tableName}' because a view already exists with that name.`,
      code: "VIEW_ALREADY_EXISTS",
      category: "resource" as const,
      suggestion:
        "Drop the existing view first or choose a different table name.",
      recoverable: false,
    };
  }

  // Check spatial metadata
  const spatialCheck = await adapter.executeReadQuery(
    `SELECT f_table_name, f_geometry_column, geometry_type, srid FROM geometry_columns WHERE LOWER(f_table_name)=LOWER(?)`,
    [tableName],
  );
  const spatialRows = spatialCheck.rows;

  if (alreadyExists) {
    if (spatialRows && spatialRows.length > 0) {
      let matchedRow = null;
      const existingGeomCols = [];

      // Search for the requested geometry column among all geometry columns
      for (const row of spatialRows) {
        const geomCol = rowString(row, "f_geometry_column");
        existingGeomCols.push(geomCol);
        if (geomCol.toLowerCase() === geometryColumn.toLowerCase()) {
          matchedRow = row;
          break;
        }
      }

      if (matchedRow) {
        // Verify the geometry column ACTUALLY exists on the main table
        // (If a column was dropped manually without DiscardGeometryColumn, metadata is orphaned)
        const pragmaCheck = await adapter.executeReadQuery(
          `SELECT name FROM pragma_table_info(?, 'main') WHERE LOWER(name) = LOWER(?)`,
          [tableName, geometryColumn],
        );
        if (!pragmaCheck.rows || pragmaCheck.rows.length === 0) {
          return {
            success: false,
            error: `Table '${tableName}' exists and has orphaned spatial metadata for column '${geometryColumn}'. Please clean up geometry_columns first.`,
            code: "VALIDATION_ERROR",
            category: "validation" as const,
            recoverable: false,
          };
        }

        const existingSrid = rowNumber(matchedRow, "srid");
        const rawTypeInt = rowNumberOrNull(matchedRow, "geometry_type");
        const typeInt = rawTypeInt ?? 1;
        const baseType = typeInt % 1000;
        const existingGeomType = GEOMETRY_TYPE_MAP[baseType] ?? "UNKNOWN";

        let existingDim = "XY";
        if (typeInt >= 1000 && typeInt < 2000) existingDim = "XYZ";
        else if (typeInt >= 2000 && typeInt < 3000) existingDim = "XYM";
        else if (typeInt >= 3000 && typeInt < 4000) existingDim = "XYZM";

        const normalizeDim = (d: string): string =>
          d === "2D" ? "XY" : d === "3D" ? "XYZ" : d;

        if (existingSrid !== srid) {
          return formatHandlerError(
            new Error(
              `Table '${tableName}' already exists with SRID ${existingSrid} for column '${geometryColumn}', which differs from requested SRID ${srid}.`,
            ),
          );
        }

        if (rawTypeInt !== null && existingGeomType !== geometryType) {
          return formatHandlerError(
            new Error(
              `Table '${tableName}' already exists with geometry type ${existingGeomType} for column '${geometryColumn}', which differs from requested type ${geometryType}.`,
            ),
          );
        }

        if (
          rawTypeInt !== null &&
          normalizeDim(existingDim) !== normalizeDim(dimension)
        ) {
          return formatHandlerError(
            new Error(
              `Table '${tableName}' already exists with dimension ${existingDim} for column '${geometryColumn}', which differs from requested dimension ${dimension}.`,
            ),
          );
        }

        if (additionalColumns.length > 0) {
          const allColsCheck = await adapter.executeReadQuery(
            `SELECT name FROM pragma_table_info(?, 'main')`,
            [tableName],
          );
          const existingColNames = new Set(
            (allColsCheck.rows ?? []).map((r) =>
              rowString(r, "name").toLowerCase(),
            ),
          );
          if (existingColNames.size > 1) {
            let missingCols = additionalColumns
              .map((c) => normalizeSpatialColumnName(c.name, tableName))
              .filter((cName) => !existingColNames.has(cName.toLowerCase()));
            if (missingCols.length > 0) {
              try {
                const xinfoCheck = await adapter.executeReadQuery(
                  `SELECT name, hidden FROM pragma_table_xinfo(?, 'main')`,
                  [tableName],
                );
                for (const r of xinfoCheck.rows ?? []) {
                  if (Number(r["hidden"] ?? 0) !== 1) {
                    const xName = rowString(r, "name").toLowerCase();
                    if (xName !== "") existingColNames.add(xName);
                  }
                }
                missingCols = missingCols.filter(
                  (cName) => !existingColNames.has(cName.toLowerCase()),
                );
              } catch {
                // Ignore pragma_table_xinfo errors and preserve missingCols
              }
            }
            if (missingCols.length > 0) {
              return formatHandlerError(
                new Error(
                  `Table '${tableName}' already exists without requested column(s) '${missingCols.join(", ")}'.`,
                ),
              );
            }
          }
        }

        return {
          success: true,
          message: `Spatial table '${tableName}' already exists`,
          alreadyExists: true,
          tableName,
          geometryColumn,
          geometryType:
            rawTypeInt !== null && existingGeomType !== "UNKNOWN"
              ? existingGeomType
              : geometryType,
          dimension: rawTypeInt !== null ? existingDim : dimension,
          srid: existingSrid,
        };
      }
      return formatHandlerError(
        new Error(
          `Table '${tableName}' already exists with geometry column(s) '${existingGeomCols.join(", ")}', which differs from requested '${geometryColumn}'.`,
        ),
      );
    }
    return formatHandlerError(
      new Error(`Table '${tableName}' already exists but is not a spatial table.`),
    );
  } else if (spatialRows && spatialRows.length > 0) {
    return {
      success: false,
      error: `Table '${tableName}' does not exist, but orphaned spatial metadata was found in geometry_columns. Please clean up geometry_columns first.`,
      code: "VALIDATION_ERROR",
      category: "validation" as const,
      recoverable: false,
    };
  }

  // Guard against temp schema shadowing: SpatiaLite's AddGeometryColumn issues unqualified
  // ALTER TABLE / CREATE TRIGGER statements which SQLite resolves against temp before main.
  const tempConflictCheck = await adapter.executeReadQuery(
    `SELECT name, type FROM sqlite_temp_master WHERE type IN ('table', 'view') AND LOWER(name)=LOWER(?)`,
    [tableName],
  );
  if (tempConflictCheck.rows != null && tempConflictCheck.rows.length > 0) {
    const tempType = rowString(tempConflictCheck.rows[0], "type", "table");
    return {
      success: false,
      error: `Cannot create spatial table '${tableName}' because a temporary ${tempType} with that name exists in the temp schema and would shadow SpatiaLite DDL operations.`,
      code:
        tempType === "view" ? "VIEW_ALREADY_EXISTS" : "TABLE_ALREADY_EXISTS",
      category: "resource" as const,
      suggestion: `Drop the temporary ${tempType} 'temp.${tableName}' first or choose a different table name.`,
      recoverable: false,
    };
  }

  return null;
}
