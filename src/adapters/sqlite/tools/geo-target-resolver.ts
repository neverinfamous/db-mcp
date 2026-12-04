/**
 * Geospatial Table and Column Target Resolution
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../utils/identifiers.js";
import { ResourceNotFoundError } from "../../../utils/errors/index.js";
import {
  buildWhereClause,
  getWhereClause,
  type WhereCondition,
} from "../../../utils/where-clause.js";
import { validateTableExists } from "./column-validation.js";
import { validateGeoIdentifierSyntax } from "./geo-math.js";

export interface ResolvedGeoTarget {
  safeTable: string;
  resolvedTableName: string;
  safeLatCol: string;
  safeLonCol: string;
  latIsNumeric: boolean;
  lonIsNumeric: boolean;
  actualLatKey: string;
  actualLonKey: string;
  selectCols: string;
  stripLat: boolean;
  stripLon: boolean;
  unshadowedRowid?: string;
  resolveColumnSql: (colRef: string) => string;
}

interface GeoColumnCandidate {
  candidate: string;
  validQualifier: boolean;
}

interface GeoColumnCtx {
  tableName: string;
  resolvedTableLower: string;
  effectiveSchema: string;
  tablePrefix: string;
  schemaTablePrefix: string;
  colMap: ReadonlyMap<string, string>;
  implicitRowidMap: ReadonlyMap<string, boolean>;
  includeCoordColsInSelect: boolean;
}

function validateGeoTargetInputs(
  tableName: string,
  latColumn: string,
  lonColumn: string,
  returnColumns: string[] | undefined,
  includeCoordColsInSelect: boolean,
  conditionColumns: string[] | undefined,
): void {
  validateGeoIdentifierSyntax(tableName, "table");
  validateGeoIdentifierSyntax(latColumn, "column");
  validateGeoIdentifierSyntax(lonColumn, "column");
  for (const col of returnColumns ?? []) {
    const trimmedCol = col.trim();
    if (trimmedCol !== "*" && (!includeCoordColsInSelect || trimmedCol.toLowerCase() !== "distance")) {
      validateGeoIdentifierSyntax(col, "column");
    }
  }
  for (const col of conditionColumns ?? []) {
    validateGeoIdentifierSyntax(col, "column");
  }
}

async function tryResolveDottedGeoFallback(
  adapter: SqliteAdapter,
  tableName: string,
  latColumn: string,
  lonColumn: string,
  originalErr: unknown,
): Promise<{ tableCheck: { schema: string; table: string }; tableName: string; latColumn: string }> {
  if (!(originalErr instanceof ResourceNotFoundError) || !tableName.includes(".") || latColumn.includes(".")) {
    throw originalErr;
  }
  const unquotedTbl = unquoteIdentifier(tableName.trim()).trim();
  const parsedTbl = parseTableReference(
    parseTableReference(tableName.trim()).schema !== undefined ? tableName.trim() : unquotedTbl,
  );
  const candSchema = unquoteIdentifier(latColumn.trim()).trim();
  const schemaPart = parsedTbl.schema?.trim() ?? "";
  const tablePart = parsedTbl.table.trim();
  if (schemaPart === "" || tablePart === "" || candSchema === "") {
    throw originalErr;
  }
  try {
    const tableCheck = await validateTableExists(
      adapter,
      `${quoteSingleIdentifier(candSchema)}.${quoteSingleIdentifier(schemaPart)}`,
    );
    return { tableCheck, tableName: schemaPart, latColumn: tablePart };
  } catch {
    // try next fallback
  }
  try {
    const tableCheck = await validateTableExists(adapter, quoteSingleIdentifier(schemaPart));
    return { tableCheck, tableName: schemaPart, latColumn: `${tablePart}.${candSchema}` };
  } catch {
    // try next fallback
  }
  const dottedTbl = `${schemaPart}.${tablePart}`;
  try {
    const tableCheck = await validateTableExists(adapter, quoteSingleIdentifier(dottedTbl));
    return { tableCheck, tableName: dottedTbl, latColumn };
  } catch {
    const cleanLon = unquoteIdentifier(lonColumn.trim()).trim().toLowerCase();
    if (cleanLon.startsWith(`${tablePart.toLowerCase()}.`) && !/^(?:main|temp)$/i.test(schemaPart)) {
      await validateTableExists(adapter, schemaPart);
    }
    throw originalErr;
  }
}

const NUMERIC_COL_TYPE_RE = /(?:INT|REAL|FLOA|DOUB|NUM|DEC)/i;

async function loadGeoTableColumns(
  adapter: SqliteAdapter,
  tableName: string,
  resolvedTable: string,
  schema: string,
): Promise<{
  colMap: Map<string, string>;
  visibleCols: string[];
  numericCols: Set<string>;
}> {
  const pragmaQuery =
    schema !== ""
      ? "SELECT name, hidden, type FROM pragma_table_xinfo(?, ?)"
      : "SELECT name, hidden, type FROM pragma_table_xinfo(?)";
  const pragmaParams: unknown[] = schema !== "" ? [resolvedTable, schema] : [resolvedTable];
  const colMap = new Map<string, string>();
  const visibleCols: string[] = [];
  const numericCols = new Set<string>();
  try {
    const pragmaResult = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
    for (const row of pragmaResult.rows ?? []) {
      const colName = row["name"];
      if (typeof colName === "string") {
        const lower = colName.toLowerCase();
        colMap.set(lower, colName);
        if (typeof row["type"] === "string" && NUMERIC_COL_TYPE_RE.test(row["type"])) {
          numericCols.add(lower);
        }
        if (row["hidden"] !== 1) visibleCols.push(colName);
      }
    }
  } catch {
    // Fallback to describeTable below
  }
  if (colMap.size === 0) {
    try {
      const desc = await adapter.describeTable(tableName);
      for (const col of desc.columns ?? []) {
        const lower = col.name.toLowerCase();
        colMap.set(lower, col.name);
        if (NUMERIC_COL_TYPE_RE.test(col.type)) {
          numericCols.add(lower);
        }
        visibleCols.push(col.name);
      }
    } catch {
      // Ignore describeTable fallback error
    }
  }
  return { colMap, visibleCols, numericCols };
}

function extractGeoCandidate(colRef: string, ctx: GeoColumnCtx): GeoColumnCandidate {
  const rawUnquoted = unquoteIdentifier(colRef);
  const rawLower = rawUnquoted.toLowerCase();
  if (rawLower.startsWith(ctx.schemaTablePrefix) && rawUnquoted.length > ctx.schemaTablePrefix.length) {
    return { candidate: unquoteIdentifier(rawUnquoted.slice(ctx.schemaTablePrefix.length)), validQualifier: true };
  }
  if (rawLower.startsWith(ctx.tablePrefix) && rawUnquoted.length > ctx.tablePrefix.length) {
    return { candidate: unquoteIdentifier(rawUnquoted.slice(ctx.tablePrefix.length)), validQualifier: true };
  }
  const colParsed = parseTableReference(colRef.trim());
  if (colParsed.schema === undefined || colParsed.schema === "") {
    return { candidate: colParsed.schema === "" ? rawUnquoted : colParsed.table, validQualifier: true };
  }
  if (colParsed.schema.toLowerCase() === ctx.resolvedTableLower) {
    return { candidate: colParsed.table, validQualifier: true };
  }
  if (colParsed.schema.toLowerCase() === ctx.effectiveSchema) {
    if (colParsed.table.toLowerCase().startsWith(ctx.tablePrefix) && colParsed.table.length > ctx.tablePrefix.length) {
      return { candidate: unquoteIdentifier(colParsed.table.slice(ctx.tablePrefix.length)), validQualifier: true };
    }
    const innerParsed = parseTableReference(colParsed.table.trim());
    if (innerParsed.schema?.toLowerCase() === ctx.resolvedTableLower) {
      return { candidate: innerParsed.table, validQualifier: true };
    }
  }
  return { candidate: rawUnquoted, validQualifier: false };
}

function isGeoWildcardRef(colRef: string, ctx: GeoColumnCtx): boolean {
  const trimmed = colRef.trim();
  if (trimmed === "*") return true;
  if (ctx.colMap.has("*") || ctx.colMap.has(unquoteIdentifier(trimmed).toLowerCase())) return false;
  const { candidate, validQualifier } = extractGeoCandidate(trimmed, ctx);
  return validQualifier && candidate.trim() === "*";
}

function isGeoDistanceRef(colRef: string, ctx: GeoColumnCtx): boolean {
  if (!ctx.includeCoordColsInSelect) return false;
  const trimmed = colRef.trim();
  if (ctx.colMap.has(unquoteIdentifier(trimmed).toLowerCase())) return false;
  if (trimmed.toLowerCase() === "distance") return true;
  const { candidate, validQualifier } = extractGeoCandidate(trimmed, ctx);
  const candLower = candidate.trim().toLowerCase();
  return validQualifier && !ctx.colMap.has(candLower) && candLower === "distance";
}

function resolveActualGeoColumn(colRef: string, ctx: GeoColumnCtx): string {
  const directMatch =
    ctx.colMap.get(unquoteIdentifier(colRef).toLowerCase()) ??
    ctx.colMap.get(unquoteIdentifier(colRef.trim()).trim().toLowerCase());
  if (directMatch !== undefined) return directMatch;

  const { candidate, validQualifier } = extractGeoCandidate(colRef, ctx);
  if (validQualifier) {
    const qualMatch = ctx.colMap.get(candidate.toLowerCase()) ?? ctx.colMap.get(candidate.trim().toLowerCase());
    if (qualMatch !== undefined) return qualMatch;
    const candLower = candidate.trim().toLowerCase();
    if (ctx.implicitRowidMap.get(candLower) === true && /^(rowid|_rowid_|oid)$/i.test(candLower)) {
      return candLower;
    }
  }
  throw new ResourceNotFoundError(`Column '${candidate}' not found in table '${ctx.tableName}'`, "COLUMN_NOT_FOUND", {
    suggestion: "Column not found. Use sqlite_describe_table to see available columns.",
    resourceType: "column",
    resourceName: candidate,
  });
}

async function preloadImplicitRowids(
  adapter: SqliteAdapter,
  safeTable: string,
  allColRefs: string[],
  ctx: GeoColumnCtx,
  implicitRowidMap: Map<string, boolean>,
): Promise<void> {
  const candidatesToProbe = new Set<string>();
  for (const ref of allColRefs) {
    if (ctx.colMap.has(unquoteIdentifier(ref).toLowerCase())) continue;
    const { candidate, validQualifier } = extractGeoCandidate(ref, ctx);
    const trimmedCand = candidate.trim();
    const lower = trimmedCand.toLowerCase();
    if (
      !validQualifier ||
      ctx.colMap.has(lower) ||
      !/^(rowid|_rowid_|oid)$/i.test(trimmedCand) ||
      implicitRowidMap.has(lower)
    ) {
      continue;
    }
    candidatesToProbe.add(lower);
  }
  if (candidatesToProbe.size === 0) return;

  await Promise.all(
    Array.from(candidatesToProbe, async (lower) => {
      try {
        await adapter.executeReadQuery(`SELECT ${lower} FROM ${safeTable} LIMIT 0`);
        implicitRowidMap.set(lower, true);
      } catch {
        implicitRowidMap.set(lower, false);
      }
    }),
  );
}

function formatSafeSelectCol(col: string): string {
  const q = quoteSingleIdentifier(col);
  return `CASE WHEN typeof(${q}) = 'integer' AND (${q} > 9007199254740991 OR ${q} < -9007199254740991) THEN CAST(${q} AS TEXT) ELSE ${q} END AS ${q}`;
}

function deduplicateColsCaseInsensitive(cols: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const col of cols) {
    const lower = col.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      unique.push(col);
    }
  }
  return unique;
}

function resolveGeoSelectClause(
  returnColumns: string[] | undefined,
  visibleCols: string[],
  actualLatKey: string,
  actualLonKey: string,
  ctx: GeoColumnCtx,
): { selectCols: string; stripLat: boolean; stripLon: boolean } {
  const visibleColsLower = new Set(visibleCols.map((c) => c.toLowerCase()));
  const baseSelectList = visibleCols.length > 0 ? visibleCols.map(formatSafeSelectCol) : ["*"];
  const defaultSelect = visibleCols.length > 0 ? baseSelectList.join(", ") : "*";

  if (returnColumns === undefined || returnColumns.length === 0) {
    if (!ctx.includeCoordColsInSelect) return { selectCols: defaultSelect, stripLat: false, stripLon: false };
    const extraCoords: string[] = [];
    const stripLat = !visibleColsLower.has(actualLatKey.toLowerCase());
    const stripLon = !visibleColsLower.has(actualLonKey.toLowerCase());
    if (stripLat) extraCoords.push(actualLatKey);
    if (stripLon && actualLonKey.toLowerCase() !== actualLatKey.toLowerCase()) extraCoords.push(actualLonKey);
    const selectCols =
      extraCoords.length > 0 ? [...baseSelectList, ...extraCoords.map(formatSafeSelectCol)].join(", ") : defaultSelect;
    return { selectCols, stripLat, stripLon };
  }

  const resolvedReturnActual = returnColumns
    .filter((c) => !isGeoWildcardRef(c, ctx) && !isGeoDistanceRef(c, ctx))
    .map((c) => resolveActualGeoColumn(c, ctx));
  const hasWildcard = returnColumns.some((c) => isGeoWildcardRef(c, ctx));
  const requestedLower = new Set(resolvedReturnActual.map((c) => c.toLowerCase()));

  if (!hasWildcard) {
    const colsToSelect = ctx.includeCoordColsInSelect
      ? [...resolvedReturnActual, actualLatKey, actualLonKey]
      : resolvedReturnActual;
    const stripLat = ctx.includeCoordColsInSelect && !requestedLower.has(actualLatKey.toLowerCase());
    const stripLon = ctx.includeCoordColsInSelect && !requestedLower.has(actualLonKey.toLowerCase());
    const selectCols =
      colsToSelect.length > 0 ? deduplicateColsCaseInsensitive(colsToSelect).map(formatSafeSelectCol).join(", ") : defaultSelect;
    return { selectCols, stripLat, stripLon };
  }

  const extras = resolvedReturnActual.filter((c) => !visibleColsLower.has(c.toLowerCase()));
  const stripLat = ctx.includeCoordColsInSelect && !visibleColsLower.has(actualLatKey.toLowerCase()) && !requestedLower.has(actualLatKey.toLowerCase());
  const stripLon = ctx.includeCoordColsInSelect && !visibleColsLower.has(actualLonKey.toLowerCase()) && !requestedLower.has(actualLonKey.toLowerCase());
  if (ctx.includeCoordColsInSelect) {
    if (!visibleColsLower.has(actualLatKey.toLowerCase())) extras.push(actualLatKey);
    if (!visibleColsLower.has(actualLonKey.toLowerCase())) extras.push(actualLonKey);
  }
  const selectCols =
    extras.length > 0
      ? [...baseSelectList, ...deduplicateColsCaseInsensitive(extras).map(formatSafeSelectCol)].join(", ")
      : defaultSelect;
  return { selectCols, stripLat, stripLon };
}

/**
 * Validate and resolve table, lat/lon columns, returnColumns, and optional condition columns.
 * Supports unquoted/quoted dotted table names (`dot.geo`, `.lead_geo`) and dotted column names (`my.lat`).
 */
export async function resolveGeoTableAndColumns(
  adapter: SqliteAdapter,
  tableName: string,
  latColumn: string,
  lonColumn: string,
  returnColumns?: string[],
  includeCoordColsInSelect = false,
  conditionColumns?: string[],
  isCodeMode = false,
): Promise<ResolvedGeoTarget> {
  validateGeoTargetInputs(tableName, latColumn, lonColumn, returnColumns, includeCoordColsInSelect, conditionColumns);

  let tableCheck: { schema: string; table: string };
  try {
    tableCheck = await validateTableExists(adapter, tableName, isCodeMode);
  } catch (err: unknown) {
    if (!isCodeMode) throw err;
    const fallback = await tryResolveDottedGeoFallback(adapter, tableName, latColumn, lonColumn, err);
    tableCheck = fallback.tableCheck;
    tableName = fallback.tableName;
    latColumn = fallback.latColumn;
  }

  const { schema, table: resolvedTable } = tableCheck;
  const safeTable =
    schema !== "" ? `${quoteSingleIdentifier(schema)}.${quoteSingleIdentifier(resolvedTable)}` : quoteSingleIdentifier(resolvedTable);
  const { colMap, visibleCols, numericCols } = await loadGeoTableColumns(adapter, tableName, resolvedTable, schema);

  const implicitRowidMap = new Map<string, boolean>();
  const resolvedTableLower = resolvedTable.toLowerCase();
  const tablePrefix = `${resolvedTableLower}.`;
  const effectiveSchema = (schema !== "" ? schema : "main").toLowerCase();
  const ctx: GeoColumnCtx = {
    tableName,
    resolvedTableLower,
    effectiveSchema,
    tablePrefix,
    schemaTablePrefix: `${effectiveSchema}.${tablePrefix}`,
    colMap,
    implicitRowidMap,
    includeCoordColsInSelect,
  };

  const allColRefs = [
    latColumn,
    lonColumn,
    ...(returnColumns ?? []).filter((c) => !isGeoWildcardRef(c, ctx) && !isGeoDistanceRef(c, ctx)),
    ...(conditionColumns ?? []),
  ];
  await preloadImplicitRowids(adapter, safeTable, allColRefs, ctx, implicitRowidMap);

  const actualLatKey = resolveActualGeoColumn(latColumn, ctx);
  const actualLonKey = resolveActualGeoColumn(lonColumn, ctx);
  for (const col of conditionColumns ?? []) resolveActualGeoColumn(col, ctx);

  const { selectCols, stripLat, stripLon } = resolveGeoSelectClause(returnColumns, visibleCols, actualLatKey, actualLonKey, ctx);
  const unshadowedRowid = (["rowid", "_rowid_", "oid"] as const).find(
    (alias) => !colMap.has(alias),
  );
  return {
    safeTable,
    resolvedTableName: resolvedTable,
    safeLatCol: quoteSingleIdentifier(actualLatKey),
    safeLonCol: quoteSingleIdentifier(actualLonKey),
    latIsNumeric: numericCols.has(actualLatKey.toLowerCase()),
    lonIsNumeric: numericCols.has(actualLonKey.toLowerCase()),
    actualLatKey,
    actualLonKey,
    selectCols,
    stripLat,
    stripLon,
    ...(unshadowedRowid !== undefined ? { unshadowedRowid } : {}),
    resolveColumnSql: (colRef: string): string => quoteSingleIdentifier(resolveActualGeoColumn(colRef, ctx)),
  };
}

/**
 * Build an optional SQL AND filter clause from validated geo conditions/whereClause.
 */
export function buildGeoExtraWhere(
  input: {
    conditions?: WhereCondition[] | undefined;
    whereClause?: string | undefined;
  },
  target: ResolvedGeoTarget,
  queryParams: unknown[],
): string {
  if (input.conditions === undefined && input.whereClause === undefined) {
    return "";
  }
  const normalizedConds = input.conditions?.map((cond) =>
    cond.isExpression === true
      ? cond
      : { ...cond, column: target.resolveColumnSql(cond.column) },
  );
  const { sql: wSql, params: wParams } = buildWhereClause(
    normalizedConds,
    getWhereClause(input),
  );
  if (wSql === "") {
    return "";
  }
  queryParams.push(...wParams);
  return ` AND (${wSql})`;
}
