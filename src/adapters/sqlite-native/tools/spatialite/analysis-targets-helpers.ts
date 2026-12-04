/**
 * SpatiaLite Analysis Target Helper Utilities
 */

import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";

/**
 * Quote an identifier segment if it contains or starts with a dot.
 */
export function quoteIfDotted(ident: string): string {
  return ident.includes(".") || ident.startsWith(".")
    ? `"${ident.replace(/"/g, '""')}"`
    : ident;
}

/**
 * Format a schema-qualified table reference, quoting dotted table names.
 */
export function qualifyWithSchema(schemaName: string, rawTable: string): string {
  const trimmed = rawTable.trim();
  const parsed = parseTableReference(trimmed);
  if (parsed.schema === undefined || parsed.schema === "") {
    const cleanTbl = unquoteIdentifier(trimmed).trim();
    return `${schemaName}.${quoteIfDotted(cleanTbl)}`;
  }
  if (parsed.schema.toLowerCase() === schemaName.toLowerCase()) {
    return trimmed;
  }
  const cleanWhole = unquoteIdentifier(trimmed).trim();
  return `${schemaName}."${cleanWhole.replace(/"/g, '""')}"`;
}

/**
 * Split top-level unquoted dot segments from a table/column reference string.
 */
export function splitUnquotedDots(raw: string): string[] {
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

/**
 * Return all known database schema names (lowercased) from `pragma_database_list`.
 */
export async function getKnownSchemas(
  adapter: NativeSqliteAdapter,
): Promise<string[]> {
  const schemas = new Set<string>(["main", "temp"]);
  try {
    const res = await adapter.executeReadQuery(
      "SELECT name FROM pragma_database_list",
    );
    for (const row of res.rows ?? []) {
      if (typeof row["name"] === "string" && row["name"].trim() !== "") {
        schemas.add(row["name"].trim().toLowerCase());
      }
    }
  } catch {
    // Ignore pragma_database_list errors
  }
  return Array.from(schemas);
}

/**
 * Check if a table or view exists and return its column names (lowercased).
 */
export async function getSpatialTableColumnNames(
  adapter: NativeSqliteAdapter,
  tableName: string,
  schemaName = "main",
): Promise<string[]> {
  try {
    const res = await adapter.executeReadQuery(
      "SELECT name, hidden FROM pragma_table_xinfo(?, ?)",
      [tableName, schemaName],
    );
    return (res.rows ?? [])
      .filter((r) => Number(r["hidden"] ?? 0) !== 1)
      .map((r) =>
        typeof r["name"] === "string" ? r["name"].toLowerCase() : "",
      )
      .filter((n) => n !== "");
  } catch {
    return [];
  }
}

/**
 * Check if a literal table/view name exists in `temp` or `main` (or an explicit schema).
 */
export function literalTableExists(
  adapter: NativeSqliteAdapter,
  literalName: string,
  schemaName?: string,
): Promise<boolean> {
  const schemas =
    schemaName !== undefined ? [schemaName.toLowerCase()] : ["temp", "main"];
  return schemas.reduce<Promise<boolean>>(
    (foundPromise, s) =>
      foundPromise.then(async (found) => {
        if (found) return true;
        const cols = await getSpatialTableColumnNames(adapter, literalName, s);
        return cols.length > 0;
      }),
    Promise.resolve(false),
  );
}

async function splitUnquotedThreeSegmentInner(
  adapter: NativeSqliteAdapter,
  s0: string,
  s1: string,
  s2: string,
): Promise<{ table: string; column: string } | null> {
  const c0 = unquoteIdentifier(s0).trim();
  const c1 = unquoteIdentifier(s1).trim();
  const c2 = unquoteIdentifier(s2).trim();
  if (
    c0 === "" ||
    c1 === "" ||
    c2 === "" ||
    (await literalTableExists(adapter, `${c1}.${c2}`, c0))
  ) {
    return null;
  }
  const cols = await getSpatialTableColumnNames(adapter, c1, c0);
  if (cols.length > 0) {
    return { table: `${c0}.${quoteIfDotted(c1)}`, column: quoteIfDotted(c2) };
  }
  return null;
}

export async function splitSingleSegmentShorthand(
  adapter: NativeSqliteAdapter,
  trimmed: string,
): Promise<{ table: string; column: string } | null> {
  const unquoted = unquoteIdentifier(trimmed).trim();
  if (
    unquoted === trimmed ||
    !unquoted.includes(".") ||
    unquoted.startsWith(".")
  ) {
    return null;
  }
  if (await literalTableExists(adapter, unquoted)) {
    return null;
  }
  const subParts = splitUnquotedDots(unquoted).filter((p) => p !== "");
  if (subParts.length === 3) {
    const [s0, s1, s2] = subParts;
    if (s0 !== undefined && s1 !== undefined && s2 !== undefined) {
      return splitUnquotedThreeSegmentInner(adapter, s0, s1, s2);
    }
    return null;
  }
  if (subParts.length === 2) {
    const [s0, s1] = subParts;
    if (s0 === undefined || s1 === undefined) return null;
    const c0 = unquoteIdentifier(s0).trim();
    const c1 = unquoteIdentifier(s1).trim();
    if (
      c0 === "" ||
      c1 === "" ||
      c0.toLowerCase() === "main" ||
      c0.toLowerCase() === "temp"
    ) {
      return null;
    }
    const mainCols = await getSpatialTableColumnNames(adapter, c0, "main");
    const cols =
      mainCols.length > 0
        ? mainCols
        : await getSpatialTableColumnNames(adapter, c0, "temp");
    if (cols.length > 0) {
      return { table: quoteIfDotted(c0), column: quoteIfDotted(c1) };
    }
  }
  return null;
}

export async function splitThreePartShorthand(
  adapter: NativeSqliteAdapter,
  rawSchema: string,
  rawTbl: string,
  rawCol: string,
): Promise<{ table: string; column: string } | null> {
  const schemaClean = unquoteIdentifier(rawSchema).trim();
  const tblClean = unquoteIdentifier(rawTbl).trim();
  const colClean = unquoteIdentifier(rawCol).trim();
  if (schemaClean === "" || tblClean === "" || colClean === "") return null;
  if (await literalTableExists(adapter, `${tblClean}.${colClean}`, schemaClean)) {
    return null;
  }
  if (
    schemaClean.toLowerCase() !== "main" &&
    schemaClean.toLowerCase() !== "temp" &&
    (await literalTableExists(adapter, `${schemaClean}.${tblClean}`))
  ) {
    return {
      table: quoteIfDotted(`${schemaClean}.${tblClean}`),
      column: quoteIfDotted(colClean),
    };
  }
  return {
    table: `${schemaClean}.${quoteIfDotted(tblClean)}`,
    column: quoteIfDotted(colClean),
  };
}

async function splitQuotedUnderKnownSchema(
  adapter: NativeSqliteAdapter,
  clean0: string,
  clean1: string,
): Promise<{ table: string; column: string } | null> {
  if (await literalTableExists(adapter, clean1, clean0)) {
    return null;
  }
  const subRef = parseTableReference(clean1);
  if (subRef.schema === undefined || subRef.table === "") {
    return null;
  }
  if (
    subRef.schema.toLowerCase() === clean0.toLowerCase() &&
    subRef.table.includes(".") &&
    !(await literalTableExists(adapter, subRef.table, clean0))
  ) {
    const innerRef = parseTableReference(subRef.table);
    if (innerRef.schema !== undefined && innerRef.table !== "") {
      const innerCols = await getSpatialTableColumnNames(
        adapter,
        innerRef.schema,
        clean0,
      );
      if (innerCols.length > 0) {
        return {
          table: `${clean0}.${quoteIfDotted(innerRef.schema)}`,
          column: quoteIfDotted(innerRef.table),
        };
      }
    }
  }
  const cols = await getSpatialTableColumnNames(adapter, subRef.schema, clean0);
  if (cols.length > 0) {
    return {
      table: `${clean0}.${quoteIfDotted(subRef.schema)}`,
      column: quoteIfDotted(subRef.table),
    };
  }
  return null;
}

export async function splitTwoPartShorthand(
  adapter: NativeSqliteAdapter,
  part0: string,
  part1: string,
): Promise<{ table: string; column: string } | null> {
  const clean0 = unquoteIdentifier(part0).trim();
  const clean1 = unquoteIdentifier(part1).trim();
  if (clean0 === "" || clean1 === "") return null;

  const knownSchemas = await getKnownSchemas(adapter);
  const isKnownSchema0 = knownSchemas.includes(clean0.toLowerCase());

  if (
    isKnownSchema0 &&
    clean1 !== part1 &&
    clean1.includes(".") &&
    !clean1.startsWith(".")
  ) {
    return splitQuotedUnderKnownSchema(adapter, clean0, clean1);
  }
  if (clean0.toLowerCase() === "main" || clean0.toLowerCase() === "temp") {
    return null;
  }
  if (isKnownSchema0 && (await literalTableExists(adapter, clean1, clean0))) {
    return null;
  }
  if (
    part0 === clean0 &&
    part1 === clean1 &&
    (await literalTableExists(adapter, `${clean0}.${clean1}`))
  ) {
    return null;
  }
  const mainCols = await getSpatialTableColumnNames(adapter, clean0, "main");
  const tempCols =
    mainCols.length > 0
      ? mainCols
      : await getSpatialTableColumnNames(adapter, clean0, "temp");
  if (tempCols.length > 0) {
    return {
      table: quoteIfDotted(clean0),
      column: quoteIfDotted(clean1),
    };
  }
  return null;
}

export interface ShiftedSchemaInput {
  sourceTable: string;
  targetTable?: string | undefined;
  geometryColumn: string;
  targetGeometryColumn?: string | undefined;
}

export async function normalizeSpatialExtentShiftedArgs(
  adapter: NativeSqliteAdapter,
  input: ShiftedSchemaInput,
  knownSchemas: string[],
  s0: string,
  s0IsSchema: boolean,
  effectiveTgtGeomProvided: boolean,
): Promise<{
  handled: boolean;
  effectiveGeomProvided: boolean;
  effectiveTgtGeomProvided: boolean;
}> {
  const s1 = unquoteIdentifier(input.geometryColumn.trim()).trim();
  const s1IsSchema =
    s1 !== "" &&
    knownSchemas.includes(s1.toLowerCase()) &&
    !(await literalTableExists(adapter, s0));

  if (s0IsSchema && s1 !== "") {
    input.sourceTable = qualifyWithSchema(s0, input.geometryColumn);
    if (
      effectiveTgtGeomProvided &&
      input.targetGeometryColumn !== undefined &&
      input.targetGeometryColumn !== ""
    ) {
      input.geometryColumn = input.targetGeometryColumn;
      input.targetGeometryColumn = undefined;
      return {
        handled: true,
        effectiveGeomProvided: true,
        effectiveTgtGeomProvided: false,
      };
    }
    input.geometryColumn = "geom";
    return {
      handled: true,
      effectiveGeomProvided: false,
      effectiveTgtGeomProvided: false,
    };
  }

  if (s1IsSchema && s0 !== "") {
    input.sourceTable = qualifyWithSchema(s1, input.sourceTable);
    if (
      effectiveTgtGeomProvided &&
      input.targetGeometryColumn !== undefined &&
      input.targetGeometryColumn !== ""
    ) {
      input.geometryColumn = input.targetGeometryColumn;
      input.targetGeometryColumn = undefined;
      return {
        handled: true,
        effectiveGeomProvided: true,
        effectiveTgtGeomProvided: false,
      };
    }
    input.geometryColumn = "geom";
    return {
      handled: true,
      effectiveGeomProvided: false,
      effectiveTgtGeomProvided: false,
    };
  }

  return {
    handled: false,
    effectiveGeomProvided: true,
    effectiveTgtGeomProvided,
  };
}
