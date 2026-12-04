/**
 * SpatiaLite Analysis Target & Shorthand Resolution
 *
 * Resolves `table.column` / `schema.table.column` shorthands, attached-database
 * positional `(schema, sourceTable)` shifts/swaps, and 3-arg positional
 * `(analysisType, sourceTable, geometryColumn)` calls for `sqlite_spatialite_analyze`.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  getKnownSchemas,
  literalTableExists,
  normalizeSpatialExtentShiftedArgs,
  qualifyWithSchema,
  splitSingleSegmentShorthand,
  splitThreePartShorthand,
  splitTwoPartShorthand,
  splitUnquotedDots,
  type ShiftedSchemaInput,
} from "./analysis-targets-helpers.js";

export {
  getKnownSchemas,
  getSpatialTableColumnNames,
  literalTableExists,
  qualifyWithSchema,
} from "./analysis-targets-helpers.js";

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
    return splitSingleSegmentShorthand(adapter, trimmed);
  }
  if (parts.length === 3) {
    const [rawSchema, rawTbl, rawCol] = parts;
    if (rawSchema === undefined || rawTbl === undefined || rawCol === undefined) {
      return null;
    }
    return splitThreePartShorthand(adapter, rawSchema, rawTbl, rawCol);
  }
  if (parts.length === 2) {
    const [part0, part1] = parts;
    if (part0 === undefined || part1 === undefined) return null;
    return splitTwoPartShorthand(adapter, part0, part1);
  }
  return null;
}

async function normalizeBinaryAnalysisShiftedArgs(
  adapter: NativeSqliteAdapter,
  input: ShiftedSchemaInput,
  knownSchemas: string[],
  s0: string,
  s0IsSchema: boolean,
  effectiveGeomProvided: boolean,
  effectiveTgtGeomProvided: boolean,
): Promise<{
  effectiveGeomProvided: boolean;
  effectiveTgtGeomProvided: boolean;
} | null> {
  if (input.targetTable === undefined || input.targetTable === "") {
    return null;
  }
  const s1 = unquoteIdentifier(input.targetTable.trim()).trim();
  const s1IsSchema =
    s1 !== "" &&
    knownSchemas.includes(s1.toLowerCase()) &&
    !(await literalTableExists(adapter, s1)) &&
    !(await literalTableExists(adapter, s0));

  if ((!s0IsSchema || s1 === "") && (!s1IsSchema || s0 === "")) {
    return null;
  }
  const schemaName = s0IsSchema ? s0 : s1;
  const rawSrcTbl = s0IsSchema ? input.targetTable : input.sourceTable;
  input.sourceTable = qualifyWithSchema(schemaName, rawSrcTbl);

  if (!effectiveGeomProvided) {
    input.targetTable = undefined;
    return { effectiveGeomProvided: false, effectiveTgtGeomProvided };
  }
  if (
    effectiveTgtGeomProvided &&
    input.targetGeometryColumn !== undefined &&
    input.targetGeometryColumn !== ""
  ) {
    input.targetTable = qualifyWithSchema(schemaName, input.geometryColumn);
    input.geometryColumn = input.targetGeometryColumn;
    input.targetGeometryColumn = undefined;
    return { effectiveGeomProvided: true, effectiveTgtGeomProvided: false };
  }
  const candidateTgt = unquoteIdentifier(input.geometryColumn.trim()).trim();
  input.targetTable =
    candidateTgt !== "" &&
    (await literalTableExists(adapter, candidateTgt, schemaName))
      ? qualifyWithSchema(schemaName, input.geometryColumn)
      : input.geometryColumn;
  input.geometryColumn = "geom";
  return { effectiveGeomProvided: false, effectiveTgtGeomProvided: false };
}

/**
 * Normalize positional `(schema, sourceTable)` or `(sourceTable, schema)` pairs
 * for attached or built-in schemas before resolving table/column targets.
 */
export async function normalizeShiftedSchemaArgs(
  adapter: NativeSqliteAdapter,
  input: ShiftedSchemaInput,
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
    const res = await normalizeSpatialExtentShiftedArgs(
      adapter,
      input,
      knownSchemas,
      s0,
      s0IsSchema,
      effectiveTgtGeomProvided,
    );
    if (res.handled) {
      return {
        effectiveGeomProvided: res.effectiveGeomProvided,
        effectiveTgtGeomProvided: res.effectiveTgtGeomProvided,
      };
    }
  } else if (analysisType !== "spatial_extent") {
    const binaryRes = await normalizeBinaryAnalysisShiftedArgs(
      adapter,
      input,
      knownSchemas,
      s0,
      s0IsSchema,
      effectiveGeomProvided,
      effectiveTgtGeomProvided,
    );
    if (binaryRes !== null) {
      return binaryRes;
    }
  }

  return { effectiveGeomProvided, effectiveTgtGeomProvided };
}
