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
  actualLatKey: string;
  actualLonKey: string;
  selectCols: string;
  stripLat: boolean;
  stripLon: boolean;
  resolveColumnSql: (colRef: string) => string;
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
  validateGeoIdentifierSyntax(tableName, "table");
  validateGeoIdentifierSyntax(latColumn, "column");
  validateGeoIdentifierSyntax(lonColumn, "column");

  if (returnColumns !== undefined) {
    for (const col of returnColumns) {
      const trimmedCol = col.trim();
      if (trimmedCol !== "*" && (!includeCoordColsInSelect || trimmedCol.toLowerCase() !== "distance")) {
        validateGeoIdentifierSyntax(col, "column");
      }
    }
  }
  if (conditionColumns !== undefined) {
    for (const col of conditionColumns) validateGeoIdentifierSyntax(col, "column");
  }

  let tableCheck: { schema: string; table: string };
  try {
    tableCheck = await validateTableExists(adapter, tableName, isCodeMode);
  } catch (err: unknown) {
    if (
      isCodeMode &&
      err instanceof ResourceNotFoundError &&
      tableName.includes(".") &&
      !latColumn.includes(".")
    ) {
      const unquotedTbl = unquoteIdentifier(tableName.trim()).trim();
      const parsedTbl = parseTableReference(
        parseTableReference(tableName.trim()).schema !== undefined
          ? tableName.trim()
          : unquotedTbl,
      );
      const candSchema = unquoteIdentifier(latColumn.trim()).trim();
      if (
        parsedTbl.schema !== undefined &&
        parsedTbl.schema.trim() !== "" &&
        parsedTbl.table.trim() !== "" &&
        candSchema !== ""
      ) {
        try {
          tableCheck = await validateTableExists(
            adapter,
            `${quoteSingleIdentifier(candSchema)}.${quoteSingleIdentifier(parsedTbl.schema.trim())}`,
          );
          tableName = parsedTbl.schema.trim();
          latColumn = parsedTbl.table.trim();
        } catch {
          try {
            tableCheck = await validateTableExists(
              adapter,
              quoteSingleIdentifier(parsedTbl.schema.trim()),
            );
            tableName = parsedTbl.schema.trim();
            latColumn = `${parsedTbl.table.trim()}.${candSchema}`;
          } catch {
            try {
              const dottedTbl = `${parsedTbl.schema.trim()}.${parsedTbl.table.trim()}`;
              tableCheck = await validateTableExists(
                adapter,
                quoteSingleIdentifier(dottedTbl),
              );
              tableName = dottedTbl;
            } catch {
              const cleanLon = unquoteIdentifier(lonColumn.trim())
                .trim()
                .toLowerCase();
              const colPrefix = `${parsedTbl.table.trim().toLowerCase()}.`;
              if (
                cleanLon.startsWith(colPrefix) &&
                !/^(?:main|temp)$/i.test(parsedTbl.schema.trim())
              ) {
                await validateTableExists(adapter, parsedTbl.schema.trim());
              }
              throw err;
            }
          }
        }
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }
  const schema = tableCheck.schema;
  const resolvedTable = tableCheck.table;

  const safeTable =
    schema !== ""
      ? `${quoteSingleIdentifier(schema)}.${quoteSingleIdentifier(resolvedTable)}`
      : quoteSingleIdentifier(resolvedTable);

  // Fetch actual columns of the resolved table
  let pragmaQuery = "SELECT name, hidden FROM pragma_table_xinfo(?)";
  const pragmaParams: unknown[] = [resolvedTable];
  if (schema !== "") {
    pragmaQuery = "SELECT name, hidden FROM pragma_table_xinfo(?, ?)";
    pragmaParams.push(schema);
  }

  const colMap = new Map<string, string>();
  const visibleCols: string[] = [];
  try {
    const pragmaResult = await adapter.executeReadQuery(pragmaQuery, pragmaParams);
    for (const row of pragmaResult.rows ?? []) {
      const colName = row["name"];
      const hidden = row["hidden"];
      if (typeof colName === "string") {
        colMap.set(colName.toLowerCase(), colName);
        if (hidden !== 1) visibleCols.push(colName);
      }
    }
  } catch {
    // Fallback to describeTable below
  }

  if (colMap.size === 0) {
    try {
      const desc = await adapter.describeTable(tableName);
      for (const col of desc.columns ?? []) {
        colMap.set(col.name.toLowerCase(), col.name);
        visibleCols.push(col.name);
      }
    } catch {
      // Ignore describeTable fallback error
    }
  }

  const implicitRowidMap = new Map<string, boolean>();
  const checkImplicitRowid = async (alias: string): Promise<boolean> => {
    const lower = alias.toLowerCase();
    const cached = implicitRowidMap.get(lower);
    if (cached !== undefined) return cached;
    try {
      await adapter.executeReadQuery(`SELECT ${lower} FROM ${safeTable} LIMIT 0`);
      implicitRowidMap.set(lower, true);
      return true;
    } catch {
      implicitRowidMap.set(lower, false);
      return false;
    }
  };

  const tablePrefix = `${resolvedTable.toLowerCase()}.`;
  const effectiveSchema = (schema !== "" ? schema : "main").toLowerCase();
  const schemaTablePrefix = `${effectiveSchema}.${tablePrefix}`;
  const extractCandidate = (colRef: string): { candidate: string; validQualifier: boolean } => {
    const rawUnquoted = unquoteIdentifier(colRef);
    if (rawUnquoted.toLowerCase().startsWith(schemaTablePrefix) && rawUnquoted.length > schemaTablePrefix.length) {
      return { candidate: unquoteIdentifier(rawUnquoted.slice(schemaTablePrefix.length)), validQualifier: true };
    }
    if (rawUnquoted.toLowerCase().startsWith(tablePrefix) && rawUnquoted.length > tablePrefix.length) {
      return { candidate: unquoteIdentifier(rawUnquoted.slice(tablePrefix.length)), validQualifier: true };
    }
    const colParsed = parseTableReference(colRef.trim());
    if (colParsed.schema !== undefined && colParsed.schema !== "") {
      if (colParsed.schema.toLowerCase() === resolvedTable.toLowerCase()) {
        return { candidate: colParsed.table, validQualifier: true };
      }
      if (colParsed.schema.toLowerCase() === effectiveSchema) {
        if (colParsed.table.toLowerCase().startsWith(tablePrefix) && colParsed.table.length > tablePrefix.length) {
          return { candidate: unquoteIdentifier(colParsed.table.slice(tablePrefix.length)), validQualifier: true };
        }
        const innerParsed = parseTableReference(colParsed.table.trim());
        if (innerParsed.schema?.toLowerCase() === resolvedTable.toLowerCase()) {
          return { candidate: innerParsed.table, validQualifier: true };
        }
      }
      return {
        candidate: rawUnquoted,
        validQualifier: false,
      };
    }
    return { candidate: colParsed.schema === "" ? rawUnquoted : colParsed.table, validQualifier: true };
  };

  const isWildcardRef = (colRef: string): boolean => {
    const trimmed = colRef.trim();
    if (trimmed === "*") return true;
    const rawUnquoted = unquoteIdentifier(trimmed);
    if (colMap.has("*") || colMap.has(rawUnquoted.toLowerCase())) return false;
    const { candidate, validQualifier } = extractCandidate(trimmed);
    return validQualifier && candidate.trim() === "*";
  };

  const isDistanceSyntheticRef = (colRef: string): boolean => {
    if (!includeCoordColsInSelect) return false;
    const trimmed = colRef.trim();
    const rawUnquoted = unquoteIdentifier(trimmed);
    if (colMap.has(rawUnquoted.toLowerCase())) return false;
    if (trimmed.toLowerCase() === "distance") return true;
    const { candidate, validQualifier } = extractCandidate(trimmed);
    return (
      validQualifier &&
      !colMap.has(candidate.trim().toLowerCase()) &&
      candidate.trim().toLowerCase() === "distance"
    );
  };

  const allColRefs = [
    latColumn,
    lonColumn,
    ...(returnColumns ?? []).filter((c) => !isWildcardRef(c) && !isDistanceSyntheticRef(c)),
    ...(conditionColumns ?? []),
  ];

  for (const ref of allColRefs) {
    const rawUnquoted = unquoteIdentifier(ref);
    if (colMap.has(rawUnquoted.toLowerCase())) continue;
    const { candidate, validQualifier } = extractCandidate(ref);
    if (validQualifier && !colMap.has(candidate.toLowerCase()) && /^(rowid|_rowid_|oid)$/i.test(candidate.trim())) {
      await checkImplicitRowid(candidate.trim());
    }
  }

  const resolveActualColumn = (colRef: string): string => {
    const rawUnquoted = unquoteIdentifier(colRef);
    const directMatch =
      colMap.get(rawUnquoted.toLowerCase()) ??
      colMap.get(unquoteIdentifier(colRef.trim()).trim().toLowerCase());
    if (directMatch !== undefined) return directMatch;

    const { candidate, validQualifier } = extractCandidate(colRef);
    if (validQualifier) {
      const qualMatch = colMap.get(candidate.toLowerCase()) ?? colMap.get(candidate.trim().toLowerCase());
      if (qualMatch !== undefined) return qualMatch;
      const candLower = candidate.trim().toLowerCase();
      if (implicitRowidMap.get(candLower) === true && /^(rowid|_rowid_|oid)$/i.test(candLower)) {
        return candLower;
      }
    }

    throw new ResourceNotFoundError(
      `Column '${candidate}' not found in table '${tableName}'`,
      "COLUMN_NOT_FOUND",
      {
        suggestion: "Column not found. Use sqlite_describe_table to see available columns.",
        resourceType: "column",
        resourceName: candidate,
      },
    );
  };

  const actualLatKey = resolveActualColumn(latColumn);
  const actualLonKey = resolveActualColumn(lonColumn);
  const safeLatCol = quoteSingleIdentifier(actualLatKey);
  const safeLonCol = quoteSingleIdentifier(actualLonKey);

  if (conditionColumns !== undefined) {
    for (const col of conditionColumns) resolveActualColumn(col);
  }

  const formatSafeSelectCol = (col: string): string => {
    const q = quoteSingleIdentifier(col);
    return `CASE WHEN typeof(${q}) = 'integer' AND (${q} > 9007199254740991 OR ${q} < -9007199254740991) THEN CAST(${q} AS TEXT) ELSE ${q} END AS ${q}`;
  };

  const visibleColsLower = new Set(visibleCols.map((c) => c.toLowerCase()));
  let selectCols =
    visibleCols.length > 0 ? visibleCols.map(formatSafeSelectCol).join(", ") : "*";
  let stripLat = false;
  let stripLon = false;

  if (returnColumns !== undefined && returnColumns.length > 0) {
    const nonWildcardCols = returnColumns.filter((c) => !isWildcardRef(c));
    const colsToResolve = nonWildcardCols.filter((c) => !isDistanceSyntheticRef(c));
    const resolvedReturnActual = colsToResolve.map((c) => resolveActualColumn(c));
    const hasWildcard = returnColumns.some((c) => isWildcardRef(c));
    const requestedLower = new Set(resolvedReturnActual.map((c) => c.toLowerCase()));
    if (!hasWildcard) {
      const colsToSelect = includeCoordColsInSelect
        ? [...resolvedReturnActual, actualLatKey, actualLonKey]
        : resolvedReturnActual;
      if (includeCoordColsInSelect) {
        stripLat = !requestedLower.has(actualLatKey.toLowerCase());
        stripLon = !requestedLower.has(actualLonKey.toLowerCase());
      }
      if (colsToSelect.length > 0) {
        const seenLower = new Set<string>();
        const selectActual: string[] = [];
        for (const col of colsToSelect) {
          const lower = col.toLowerCase();
          if (!seenLower.has(lower)) {
            seenLower.add(lower);
            selectActual.push(formatSafeSelectCol(col));
          }
        }
        selectCols = selectActual.join(", ");
      }
    } else {
      const extraWildcardCols = resolvedReturnActual.filter(
        (c) => !visibleColsLower.has(c.toLowerCase()),
      );
      if (includeCoordColsInSelect) {
        if (!visibleColsLower.has(actualLatKey.toLowerCase())) {
          extraWildcardCols.push(actualLatKey);
          stripLat = !requestedLower.has(actualLatKey.toLowerCase());
        }
        if (!visibleColsLower.has(actualLonKey.toLowerCase())) {
          extraWildcardCols.push(actualLonKey);
          stripLon = !requestedLower.has(actualLonKey.toLowerCase());
        }
      }
      if (extraWildcardCols.length > 0) {
        const seenImplicit = new Set<string>();
        const uniqueImplicitCols: string[] = [];
        for (const col of extraWildcardCols) {
          const lower = col.toLowerCase();
          if (!seenImplicit.has(lower)) {
            seenImplicit.add(lower);
            uniqueImplicitCols.push(col);
          }
        }
        const baseSelect =
          visibleCols.length > 0 ? visibleCols.map(formatSafeSelectCol) : ["*"];
        selectCols = [
          ...baseSelect,
          ...uniqueImplicitCols.map(formatSafeSelectCol),
        ].join(", ");
      }
    }
  } else if (includeCoordColsInSelect) {
    const extraCoordCols: string[] = [];
    if (!visibleColsLower.has(actualLatKey.toLowerCase())) {
      extraCoordCols.push(actualLatKey);
      stripLat = true;
    }
    if (
      !visibleColsLower.has(actualLonKey.toLowerCase()) &&
      actualLonKey.toLowerCase() !== actualLatKey.toLowerCase()
    ) {
      extraCoordCols.push(actualLonKey);
      stripLon = true;
    } else if (!visibleColsLower.has(actualLonKey.toLowerCase())) {
      stripLon = true;
    }
    if (extraCoordCols.length > 0) {
      const baseSelect =
        visibleCols.length > 0 ? visibleCols.map(formatSafeSelectCol) : ["*"];
      selectCols = [
        ...baseSelect,
        ...extraCoordCols.map(formatSafeSelectCol),
      ].join(", ");
    }
  }

  const resolveColumnSql = (colRef: string): string =>
    quoteSingleIdentifier(resolveActualColumn(colRef));

  return {
    safeTable,
    resolvedTableName: resolvedTable,
    safeLatCol,
    safeLonCol,
    actualLatKey,
    actualLonKey,
    selectCols,
    stripLat,
    stripLon,
    resolveColumnSql,
  };
}

/**
 * Parse geo tool input via Code Mode preprocessing or direct MCP strict validation.
 */
export function parseGeoInput<T>(
  params: unknown,
  isCodeMode: boolean,
  postSchema: { parse: (val: unknown) => T },
  preprocess: (val: unknown, codeMode: boolean) => unknown,
  validationSchema: { parse: (val: unknown) => T },
): T {
  return isCodeMode
    ? postSchema.parse(preprocess(params, true))
    : validationSchema.parse(params);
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
