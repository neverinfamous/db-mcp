/**
 * SpatiaLite Analysis Target & Shorthand Resolution
 *
 * Resolves `table.column` / `schema.table.column` shorthands, attached-database
 * positional `(schema, sourceTable)` shifts/swaps, and 3-arg positional
 * `(analysisType, sourceTable, geometryColumn)` calls for `sqlite_spatialite_analyze`.
 */

import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";

/**
 * Quote an identifier segment if it contains or starts with a dot.
 */
function quoteIfDotted(ident: string): string {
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
function splitUnquotedDots(raw: string): string[] {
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
export async function literalTableExists(
  adapter: NativeSqliteAdapter,
  literalName: string,
  schemaName?: string,
): Promise<boolean> {
  const schemas =
    schemaName !== undefined ? [schemaName.toLowerCase()] : ["temp", "main"];
  for (const s of schemas) {
    const cols = await getSpatialTableColumnNames(adapter, literalName, s);
    if (cols.length > 0) return true;
  }
  return false;
}

/**
 * When a caller passes a `table.column` or `schema.table.column` shorthand in `sourceTable`
 * or `targetTable` without explicitly specifying `geometryColumn`, split into `{ table, column }`
 * if the table exists and has that column (and no literal dotted table with the full name exists).
 */
export async function trySplitTableAndColumnShorthand(
  adapter: NativeSqliteAdapter,
  rawTable: string,
): Promise<{ table: string; column: string } | null> {
  const trimmed = rawTable.trim();
  if (trimmed === "" || trimmed.startsWith(".")) return null;

  const parts = splitUnquotedDots(trimmed).filter((p) => p !== "");

  if (parts.length === 1) {
    const unquoted = unquoteIdentifier(trimmed).trim();
    if (
      unquoted !== trimmed &&
      unquoted.includes(".") &&
      !unquoted.startsWith(".")
    ) {
      if (await literalTableExists(adapter, unquoted)) {
        return null;
      }
      const subParts = splitUnquotedDots(unquoted).filter((p) => p !== "");
      if (subParts.length === 3) {
        const [s0, s1, s2] = subParts;
        if (s0 !== undefined && s1 !== undefined && s2 !== undefined) {
          const c0 = unquoteIdentifier(s0).trim();
          const c1 = unquoteIdentifier(s1).trim();
          const c2 = unquoteIdentifier(s2).trim();
          if (
            c0 !== "" &&
            c1 !== "" &&
            c2 !== "" &&
            !(await literalTableExists(adapter, `${c1}.${c2}`, c0))
          ) {
            const cols = await getSpatialTableColumnNames(adapter, c1, c0);
            if (cols.includes(c2.toLowerCase())) {
              return {
                table: `${c0}.${quoteIfDotted(c1)}`,
                column: quoteIfDotted(c2),
              };
            }
          }
        }
      } else if (subParts.length === 2) {
        const [s0, s1] = subParts;
        if (s0 !== undefined && s1 !== undefined) {
          const c0 = unquoteIdentifier(s0).trim();
          const c1 = unquoteIdentifier(s1).trim();
          if (
            c0 !== "" &&
            c1 !== "" &&
            c0.toLowerCase() !== "main" &&
            c0.toLowerCase() !== "temp"
          ) {
            const mainCols = await getSpatialTableColumnNames(
              adapter,
              c0,
              "main",
            );
            const cols =
              mainCols.length > 0
                ? mainCols
                : await getSpatialTableColumnNames(adapter, c0, "temp");
            if (cols.includes(c1.toLowerCase())) {
              return {
                table: quoteIfDotted(c0),
                column: quoteIfDotted(c1),
              };
            }
          }
        }
      }
    }
    return null;
  }

  if (parts.length === 3) {
    const [rawSchema, rawTbl, rawCol] = parts;
    if (
      rawSchema === undefined ||
      rawTbl === undefined ||
      rawCol === undefined
    ) {
      return null;
    }
    const schemaClean = unquoteIdentifier(rawSchema).trim();
    const tblClean = unquoteIdentifier(rawTbl).trim();
    const colClean = unquoteIdentifier(rawCol).trim();
    if (schemaClean === "" || tblClean === "" || colClean === "") return null;
    if (
      await literalTableExists(adapter, `${tblClean}.${colClean}`, schemaClean)
    ) {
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

  if (parts.length === 2) {
    const [part0, part1] = parts;
    if (part0 === undefined || part1 === undefined) return null;
    const clean0 = unquoteIdentifier(part0).trim();
    const clean1 = unquoteIdentifier(part1).trim();
    if (clean0 === "" || clean1 === "") return null;

    const knownSchemas = await getKnownSchemas(adapter);
    const isKnownSchema0 = knownSchemas.includes(clean0.toLowerCase());

    // Check if part1 was a quoted "table.column" under a known schema (e.g., produced by qualifyTableWithSchema)
    if (
      isKnownSchema0 &&
      clean1 !== part1 &&
      clean1.includes(".") &&
      !clean1.startsWith(".")
    ) {
      if (await literalTableExists(adapter, clean1, clean0)) {
        return null;
      }
      const subRef = parseTableReference(clean1);
      if (subRef.schema !== undefined && subRef.table !== "") {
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
        const cols = await getSpatialTableColumnNames(
          adapter,
          subRef.schema,
          clean0,
        );
        if (cols.length > 0) {
          return {
            table: `${clean0}.${quoteIfDotted(subRef.schema)}`,
            column: quoteIfDotted(subRef.table),
          };
        }
      }
      return null;
    }

    if (clean0.toLowerCase() === "main" || clean0.toLowerCase() === "temp") {
      return null;
    }

    // If clean0 is an attached schema and clean1 is a table in clean0, do not treat as table.column
    if (isKnownSchema0 && (await literalTableExists(adapter, clean1, clean0))) {
      return null;
    }

    // `table.column` where part0 is a table in main/temp (including quoted dotted table `"_adv_g4.dot"."my.geom"`)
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
  }

  return null;
}

/**
 * Normalize positional `(schema, sourceTable)` or `(sourceTable, schema)` pairs
 * for attached or built-in schemas before resolving table/column targets.
 */
export async function normalizeShiftedSchemaArgs(
  adapter: NativeSqliteAdapter,
  input: {
    sourceTable: string;
    targetTable?: string | undefined;
    geometryColumn: string;
    targetGeometryColumn?: string | undefined;
  },
  analysisType: string,
  effectiveGeomProvided: boolean,
  effectiveTgtGeomProvided: boolean,
): Promise<{
  effectiveGeomProvided: boolean;
  effectiveTgtGeomProvided: boolean;
}> {
  const knownSchemas = await getKnownSchemas(adapter);
  const s0 = unquoteIdentifier(input.sourceTable.trim()).trim();
  const s0IsSchema =
    s0 !== "" &&
    knownSchemas.includes(s0.toLowerCase()) &&
    !(await literalTableExists(adapter, s0));

  if (analysisType === "spatial_extent" && effectiveGeomProvided) {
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
          effectiveGeomProvided: true,
          effectiveTgtGeomProvided: false,
        };
      }
      input.geometryColumn = "geom";
      return {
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
          effectiveGeomProvided: true,
          effectiveTgtGeomProvided: false,
        };
      }
      input.geometryColumn = "geom";
      return {
        effectiveGeomProvided: false,
        effectiveTgtGeomProvided: false,
      };
    }
  } else if (
    analysisType !== "spatial_extent" &&
    input.targetTable !== undefined &&
    input.targetTable !== ""
  ) {
    const s1 = unquoteIdentifier(input.targetTable.trim()).trim();
    const s1IsSchema =
      s1 !== "" &&
      knownSchemas.includes(s1.toLowerCase()) &&
      !(await literalTableExists(adapter, s1)) &&
      !(await literalTableExists(adapter, s0));

    if ((s0IsSchema && s1 !== "") || (s1IsSchema && s0 !== "")) {
      const schemaName = s0IsSchema ? s0 : s1;
      const rawSrcTbl = s0IsSchema ? input.targetTable : input.sourceTable;
      input.sourceTable = qualifyWithSchema(schemaName, rawSrcTbl);

      if (effectiveGeomProvided) {
        if (
          effectiveTgtGeomProvided &&
          input.targetGeometryColumn !== undefined &&
          input.targetGeometryColumn !== ""
        ) {
          input.targetTable = qualifyWithSchema(
            schemaName,
            input.geometryColumn,
          );
          input.geometryColumn = input.targetGeometryColumn;
          input.targetGeometryColumn = undefined;
          return {
            effectiveGeomProvided: true,
            effectiveTgtGeomProvided: false,
          };
        }
        const candidateTgt = unquoteIdentifier(
          input.geometryColumn.trim(),
        ).trim();
        input.targetTable =
          candidateTgt !== "" &&
          (await literalTableExists(adapter, candidateTgt, schemaName))
            ? qualifyWithSchema(schemaName, input.geometryColumn)
            : input.geometryColumn;
        input.geometryColumn = "geom";
        return {
          effectiveGeomProvided: false,
          effectiveTgtGeomProvided: false,
        };
      }

      input.targetTable = undefined;
      return {
        effectiveGeomProvided: false,
        effectiveTgtGeomProvided,
      };
    }
  }

  return {
    effectiveGeomProvided,
    effectiveTgtGeomProvided,
  };
}
