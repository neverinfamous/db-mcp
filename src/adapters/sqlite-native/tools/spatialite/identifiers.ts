/**
 * SpatiaLite Table & Column Identifier Resolution Helpers
 *
 * Supports standard identifiers, outer-quoted identifiers, schema-qualified
 * tables (`main.places`, `temp.places`), and dotted names (`dot.table`, `.lead_table`, `my.geom`).
 */

import { ValidationError } from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";

const IDENT_SEGMENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export interface ParsedSpatialIdentifier {
  unquoted: string;
  wasSingleQuoted: boolean;
  schema?: string;
  name: string;
}

export interface ResolvedSpatialTable {
  sqlExpr: string;
  canonicalKey: string;
  pragmaSchema: string;
  pragmaTable: string;
  hasExplicitSchema?: boolean;
}

/**
 * Validate a table or column identifier, supporting standard identifiers,
 * outer-quoted identifiers, schema-qualified tables, and dotted names (`dot.table`, `.lead_table`, `my.geom`).
 */
export function parseSpatialIdentifier(raw: string): ParsedSpatialIdentifier {
  if (typeof raw !== "string") {
    throw new ValidationError("Invalid identifier", "VALIDATION_ERROR");
  }
  const trimmed = raw.trim();
  if (trimmed === "" || raw.includes("\x00") || trimmed.length > 255) {
    throw new ValidationError(
      `Invalid identifier "${raw.slice(0, 50)}"`,
      "VALIDATION_ERROR",
    );
  }

  const parsedRef = parseTableReference(trimmed);
  const unquotedWhole = unquoteIdentifier(trimmed);
  const wasOuterQuoted =
    parsedRef.schema === undefined && unquotedWhole !== trimmed;

  if (wasOuterQuoted) {
    if (unquotedWhole.trim() === "" || unquotedWhole.length > 255) {
      throw new ValidationError(
        `Invalid identifier "${raw.slice(0, 50)}"`,
        "VALIDATION_ERROR",
      );
    }
    const checkStr = unquotedWhole.startsWith(".")
      ? unquotedWhole.slice(1)
      : unquotedWhole;
    const parts = checkStr.split(".");
    if (
      parts.length === 0 ||
      parts.some((p) => !IDENT_SEGMENT_RE.test(p))
    ) {
      throw new ValidationError(
        `Invalid identifier "${unquotedWhole.slice(0, 50)}"`,
        "VALIDATION_ERROR",
      );
    }
    return {
      unquoted: unquotedWhole,
      wasSingleQuoted: true,
      name: unquotedWhole,
    };
  }

  if (trimmed.startsWith(".")) {
    const rest = trimmed.slice(1);
    if (!IDENT_SEGMENT_RE.test(rest)) {
      throw new ValidationError(
        `Invalid identifier "${trimmed.slice(0, 50)}"`,
        "VALIDATION_ERROR",
      );
    }
    return {
      unquoted: trimmed,
      wasSingleQuoted: true,
      name: trimmed,
    };
  }

  if (parsedRef.schema !== undefined) {
    if (!IDENT_SEGMENT_RE.test(parsedRef.schema)) {
      throw new ValidationError(
        `Invalid identifier "${trimmed.slice(0, 50)}"`,
        "VALIDATION_ERROR",
      );
    }
    const dotIdx = trimmed.indexOf(".");
    const rawTablePart = dotIdx >= 0 ? trimmed.slice(dotIdx + 1).trim() : "";
    const tablePartWasQuoted =
      rawTablePart !== "" &&
      unquoteIdentifier(rawTablePart) !== rawTablePart;
    if (tablePartWasQuoted) {
      const tableCheckStr = parsedRef.table.startsWith(".")
        ? parsedRef.table.slice(1)
        : parsedRef.table;
      const tableParts = tableCheckStr.split(".");
      if (
        tableParts.length === 0 ||
        tableParts.some((p) => !IDENT_SEGMENT_RE.test(p))
      ) {
        throw new ValidationError(
          `Invalid identifier "${trimmed.slice(0, 50)}"`,
          "VALIDATION_ERROR",
        );
      }
    } else if (!IDENT_SEGMENT_RE.test(parsedRef.table)) {
      throw new ValidationError(
        `Invalid identifier "${trimmed.slice(0, 50)}"`,
        "VALIDATION_ERROR",
      );
    }
    return {
      unquoted: `${parsedRef.schema}.${parsedRef.table}`,
      wasSingleQuoted: false,
      schema: parsedRef.schema,
      name: parsedRef.table,
    };
  }

  if (!IDENT_SEGMENT_RE.test(unquotedWhole)) {
    throw new ValidationError(
      `Invalid identifier "${trimmed.slice(0, 50)}"`,
      "VALIDATION_ERROR",
    );
  }

  return {
    unquoted: unquotedWhole,
    wasSingleQuoted: false,
    name: unquotedWhole,
  };
}

/**
 * Resolve table identifier into safe SQL expression and canonical comparison key.
 * Only executes a catalog lookup when an unquoted dot is present (e.g. `main.places` vs `dot.places`).
 */
export async function resolveSpatialTable(
  adapter: NativeSqliteAdapter,
  rawTable: string,
): Promise<ResolvedSpatialTable> {
  const hasMatchingName = (
    rows: Record<string, unknown>[] | undefined,
    target: string,
  ): boolean =>
    Array.isArray(rows) &&
    rows.some(
      (r) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === target.toLowerCase(),
    );

  const parsed = parseSpatialIdentifier(rawTable);
  if (parsed.schema === undefined || parsed.wasSingleQuoted) {
    if (parsed.wasSingleQuoted) {
      const schemaPrefixMatch = /^(main|temp)\.(.+)$/i.exec(parsed.unquoted);
      if (
        schemaPrefixMatch?.[1] !== undefined &&
        schemaPrefixMatch[2] !== undefined
      ) {
        const schemaCandidate = schemaPrefixMatch[1];
        const tableCandidate = schemaPrefixMatch[2];
        let literalExists = false;
        try {
          const tempCheck = await adapter.executeReadQuery(
            "SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?)",
            [parsed.unquoted],
          );
          if (hasMatchingName(tempCheck.rows, parsed.unquoted)) {
            literalExists = true;
          } else {
            const mainCheck = await adapter.executeReadQuery(
              "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?)",
              [parsed.unquoted],
            );
            if (hasMatchingName(mainCheck.rows, parsed.unquoted)) {
              literalExists = true;
            }
          }
        } catch {
          // Ignore catalog check errors
        }
        if (!literalExists) {
          return {
            sqlExpr: `${quoteSingleIdentifier(schemaCandidate)}.${quoteSingleIdentifier(tableCandidate)}`,
            canonicalKey: `${schemaCandidate.toLowerCase()}.${tableCandidate.toLowerCase()}`,
            pragmaSchema: schemaCandidate,
            pragmaTable: tableCandidate,
            hasExplicitSchema: true,
          };
        }
      }
    }
    return {
      sqlExpr: quoteSingleIdentifier(parsed.unquoted),
      canonicalKey: `main.${parsed.unquoted.toLowerCase()}`,
      pragmaSchema: "main",
      pragmaTable: parsed.unquoted,
      hasExplicitSchema: false,
    };
  }

  // Unquoted `prefix.name`: check if a literal table/view `prefix.name` exists in temp or main
  const literalName = parsed.unquoted;
  const prefixLower = parsed.schema.toLowerCase();
  if (prefixLower !== "main" && prefixLower !== "temp") {
    try {
      const tempCheck = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?)",
        [literalName],
      );
      if (hasMatchingName(tempCheck.rows, literalName)) {
        return {
          sqlExpr: `"temp".${quoteSingleIdentifier(literalName)}`,
          canonicalKey: `temp.${literalName.toLowerCase()}`,
          pragmaSchema: "temp",
          pragmaTable: literalName,
          hasExplicitSchema: false,
        };
      }
      const mainCheck = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?)",
        [literalName],
      );
      if (hasMatchingName(mainCheck.rows, literalName)) {
        return {
          sqlExpr: quoteSingleIdentifier(literalName),
          canonicalKey: `main.${literalName.toLowerCase()}`,
          pragmaSchema: "main",
          pragmaTable: literalName,
          hasExplicitSchema: false,
        };
      }
    } catch {
      // Fall through to schema.table interpretation
    }
  }

  const sqlExpr = `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.name)}`;
  return {
    sqlExpr,
    canonicalKey: `${prefixLower}.${parsed.name.toLowerCase()}`,
    pragmaSchema: parsed.schema,
    pragmaTable: parsed.name,
    hasExplicitSchema: true,
  };
}

/**
 * Resolve column identifier into safe quoted SQL identifier and unquoted column name.
 */
export function resolveSpatialColumn(
  rawColumn: string,
  tableNameForQualifier?: string,
  rawTableQualifier?: string,
): { sqlIdent: string; colName: string } {
  let effectiveRaw = rawColumn;
  if (
    typeof rawColumn === "string" &&
    tableNameForQualifier !== undefined &&
    tableNameForQualifier !== ""
  ) {
    const trimmed = rawColumn.trim();
    const parsedRef = parseTableReference(trimmed);
    const unquotedWhole = unquoteIdentifier(trimmed);
    const wasOuterQuoted =
      parsedRef.schema === undefined && unquotedWhole !== trimmed;
    if (!wasOuterQuoted) {
      let candidate = trimmed;
      const qualifierCandidates = [tableNameForQualifier.toLowerCase()];
      if (rawTableQualifier !== undefined && rawTableQualifier.trim() !== "") {
        const unquotedRawTbl = unquoteIdentifier(
          rawTableQualifier.trim(),
        ).toLowerCase();
        if (
          unquotedRawTbl !== "" &&
          !qualifierCandidates.includes(unquotedRawTbl)
        ) {
          qualifierCandidates.unshift(unquotedRawTbl);
        }
      }
      const tblPrefixes: string[] = [];
      for (const tblLower of qualifierCandidates) {
        tblPrefixes.push(
          `${tblLower}.`,
          `"${tblLower}".`,
          `'${tblLower}'.`,
          `\`${tblLower}\`.`,
          `[${tblLower}].`,
        );
      }
      const schemaMatch = /^(?:["'`[]?(main|temp)["'`\]]?)\s*\.\s*(.+)$/i.exec(
        candidate,
      );
      if (schemaMatch?.[2] !== undefined) {
        const afterSchema = schemaMatch[2];
        if (
          tblPrefixes.some((prefix) =>
            afterSchema.toLowerCase().startsWith(prefix),
          )
        ) {
          candidate = afterSchema;
        }
      }
      for (const prefix of tblPrefixes) {
        if (candidate.toLowerCase().startsWith(prefix)) {
          const rest = candidate.slice(prefix.length).trim();
          if (rest !== "") {
            effectiveRaw =
              rest.includes(".") && unquoteIdentifier(rest) === rest
                ? `"${rest}"`
                : rest;
          }
          break;
        }
      }
    }
  }
  const parsed = parseSpatialIdentifier(effectiveRaw);
  if (
    parsed.schema !== undefined &&
    !parsed.wasSingleQuoted &&
    parsed.schema.toLowerCase() === tableNameForQualifier?.toLowerCase()
  ) {
    return {
      sqlIdent: quoteSingleIdentifier(parsed.name),
      colName: parsed.name,
    };
  }
  return {
    sqlIdent: quoteSingleIdentifier(parsed.unquoted),
    colName: parsed.unquoted,
  };
}

export interface AutoDetectGeometryColumnsParams {
  adapter: NativeSqliteAdapter;
  srcTableInfo: ResolvedSpatialTable;
  tgtTableInfo: ResolvedSpatialTable | undefined;
  geomColInfo: { sqlIdent: string; colName: string };
  tgtGeomColInfo: { sqlIdent: string; colName: string } | undefined;
  sourceTableRaw: string;
  targetTableRaw: string | undefined;
  effectiveGeomProvided: boolean;
  effectiveTgtGeomProvided: boolean;
  getTableColumns: (
    adapter: NativeSqliteAdapter,
    table: string,
    schema: string,
  ) => Promise<string[]>;
}

/**
 * Look up a single registered geometry column in `geometry_columns` when
 * the fallback column does not exist on the physical table.
 */
export async function detectRegisteredGeometryColumn(
  adapter: NativeSqliteAdapter,
  tableInfo: ResolvedSpatialTable,
  fallbackColumn: string,
  getTableColumns: (
    adapter: NativeSqliteAdapter,
    table: string,
    schema: string,
  ) => Promise<string[]>,
): Promise<string | undefined> {
  const cols = await getTableColumns(
    adapter,
    tableInfo.pragmaTable,
    tableInfo.pragmaSchema,
  );
  const allCols =
    cols.length > 0 || tableInfo.hasExplicitSchema === true
      ? cols
      : await getTableColumns(adapter, tableInfo.pragmaTable, "temp");
  if (allCols.length === 0 || allCols.includes(fallbackColumn.toLowerCase())) {
    return undefined;
  }
  const schemaLower = tableInfo.pragmaSchema.toLowerCase();
  const metaTable =
    tableInfo.hasExplicitSchema === true &&
    schemaLower !== "main" &&
    schemaLower !== "temp"
      ? `${quoteSingleIdentifier(tableInfo.pragmaSchema)}.geometry_columns`
      : "geometry_columns";
  try {
    const res = await adapter.executeReadQuery(
      `SELECT f_geometry_column FROM ${metaTable} WHERE LOWER(f_table_name) = LOWER(?)`,
      [tableInfo.pragmaTable],
    );
    const registered = (res.rows ?? [])
      .map((row) =>
        typeof row["f_geometry_column"] === "string"
          ? row["f_geometry_column"].trim()
          : "",
      )
      .filter((col) => col !== "" && allCols.includes(col.toLowerCase()));
    if (registered.length === 1) {
      return registered[0];
    }
  } catch {
    // Ignore when geometry_columns metadata table is unavailable
  }
  return undefined;
}

/**
 * Resolve omitted `geometryColumn` / `targetGeometryColumn` via `geometry_columns`
 * so custom-named spatial columns (e.g. `shape`) work when `"geom"` is absent.
 */
export async function resolveAutoDetectedGeometryColumns(
  params: AutoDetectGeometryColumnsParams,
): Promise<{
  geomColInfo: { sqlIdent: string; colName: string };
  tgtGeomColInfo: { sqlIdent: string; colName: string } | undefined;
}> {
  let { geomColInfo, tgtGeomColInfo } = params;
  if (!params.effectiveGeomProvided) {
    const detected = await detectRegisteredGeometryColumn(
      params.adapter,
      params.srcTableInfo,
      geomColInfo.colName,
      params.getTableColumns,
    );
    if (detected !== undefined) {
      const colExpr = detected.includes(".")
        ? quoteSingleIdentifier(detected)
        : detected;
      geomColInfo = resolveSpatialColumn(
        colExpr,
        params.srcTableInfo.pragmaTable,
        params.sourceTableRaw,
      );
    }
  }
  if (
    params.tgtTableInfo !== undefined &&
    tgtGeomColInfo === undefined &&
    !params.effectiveTgtGeomProvided
  ) {
    const detectedTgt = await detectRegisteredGeometryColumn(
      params.adapter,
      params.tgtTableInfo,
      geomColInfo.colName,
      params.getTableColumns,
    );
    if (detectedTgt !== undefined) {
      const colExpr = detectedTgt.includes(".")
        ? quoteSingleIdentifier(detectedTgt)
        : detectedTgt;
      tgtGeomColInfo = resolveSpatialColumn(
        colExpr,
        params.tgtTableInfo.pragmaTable,
        params.targetTableRaw ?? params.sourceTableRaw,
      );
    }
  }
  return { geomColInfo, tgtGeomColInfo };
}

export {
  getSpatialTableColumnNames,
  resolveFallbackRowIdExpr,
  resolveSpatialAnalysisTargets,
  trySplitTableAndColumnShorthand,
} from "./fallback-rowid.js";
