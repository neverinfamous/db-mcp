/**
 * Vector Dimension Validation
 *
 * Inspect table schema, DDL, and existing vector rows to determine expected
 * vector dimensions and column presence.
 */

import {
  parseVector,
  getVectorSelectExpression,
  getJsonArrayValidCondition,
  getBlobVectorValidCondition,
} from "./helpers.js";
import { isPragmaTableInfoRows } from "./table-resolution.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { rowStringOrNull } from "../../../../utils/row-accessors.js";

export interface ValidateDimensionsResult {
  expectedDims?: number;
  hasDimsColumn: boolean;
  isDimsGenerated?: boolean;
  hasStandardVectorCol?: boolean;
  inferred: boolean;
  uniform?: boolean;
  tableExists?: boolean;
  idColExists?: boolean;
  vecColExists?: boolean;
  idColType?: string;
  swappedIdAndVecCols?: boolean;
}

interface DimensionsState {
  expectedDims: number | undefined;
  dimsDefaultDims: number | undefined;
  hasDimsColumn: boolean;
  isDimsGenerated: boolean;
  hasStandardVectorCol: boolean;
  inferred: boolean;
  tableExists: boolean;
  idColExists: boolean;
  vecColExists: boolean;
  idColType: string | undefined;
  swappedIdAndVecCols: boolean;
}

function formatDimensionsResult(
  state: DimensionsState,
  uniform?: boolean,
): ValidateDimensionsResult {
  return {
    ...(state.expectedDims !== undefined
      ? { expectedDims: state.expectedDims }
      : {}),
    hasDimsColumn: state.hasDimsColumn,
    ...(state.isDimsGenerated ? { isDimsGenerated: true } : {}),
    hasStandardVectorCol: state.hasStandardVectorCol,
    inferred: state.inferred,
    ...(uniform !== undefined ? { uniform } : {}),
    tableExists: state.tableExists,
    idColExists: state.idColExists,
    vecColExists: state.vecColExists,
    ...(state.idColType !== undefined ? { idColType: state.idColType } : {}),
    ...(state.swappedIdAndVecCols ? { swappedIdAndVecCols: true } : {}),
  };
}

function parseVectorColumnPragma(
  rows: Record<string, unknown>[],
  rawVectorCol: string,
  rawIdLower: string,
  idColRow: Record<string, unknown> | undefined,
  state: DimensionsState,
): void {
  const vecColRow = rows.find(
    (r) =>
      typeof r["name"] === "string" &&
      r["name"].toLowerCase() === rawVectorCol.toLowerCase(),
  );
  state.vecColExists = vecColRow !== undefined;
  if (
    vecColRow !== undefined &&
    idColRow !== undefined &&
    rawIdLower !== rawVectorCol.toLowerCase() &&
    ((Number(vecColRow["pk"]) > 0 && Number(idColRow["pk"]) === 0) ||
      (rawIdLower === "vector" && rawVectorCol.toLowerCase() !== "vector"))
  ) {
    state.swappedIdAndVecCols = true;
  }
  if (vecColRow && typeof vecColRow["type"] === "string") {
    const pragmaTypeMatch =
      /^(?:FLOAT32|FLOAT|NUMERIC|VECTOR)\s*\(\s*(\d+)\s*\)$/i.exec(
        vecColRow["type"].trim(),
      );
    if (pragmaTypeMatch?.[1]) {
      state.expectedDims = parseInt(pragmaTypeMatch[1], 10);
    }
  }
}

function parseDimsColumnPragma(
  rows: Record<string, unknown>[],
  rawVectorCol: string | undefined,
  isCustomNonStandardVecCol: boolean,
  state: DimensionsState,
): void {
  const dimsAppliesToCol =
    !rawVectorCol ||
    rawVectorCol.toLowerCase() === "vector" ||
    !state.hasStandardVectorCol;
  if (!dimsAppliesToCol) return;

  const dimsCol = rows.find(
    (r) =>
      typeof r["name"] === "string" &&
      r["name"].toLowerCase() === "dimensions",
  );
  if (!dimsCol) return;

  state.hasDimsColumn = true;
  const hiddenVal = Number(dimsCol["hidden"]);
  state.isDimsGenerated = hiddenVal === 2 || hiddenVal === 3;
  if (dimsCol["dflt_value"] === undefined || dimsCol["dflt_value"] === null) {
    return;
  }
  const dfltValueStr =
    typeof dimsCol["dflt_value"] === "string"
      ? dimsCol["dflt_value"]
      : typeof dimsCol["dflt_value"] === "number"
        ? dimsCol["dflt_value"].toString()
        : "";
  const defaultMatch = /^\s*\(*\s*'?(\d+)'?\s*\)*\s*$/.exec(dfltValueStr);
  if (defaultMatch?.[1]) {
    state.dimsDefaultDims = parseInt(defaultMatch[1], 10);
    if (!isCustomNonStandardVecCol && state.expectedDims === undefined) {
      state.expectedDims = state.dimsDefaultDims;
    }
  }
}

async function inspectPragmaDimensions(
  adapter: SqliteAdapter,
  schemaPrefix: string,
  table: string,
  rawVectorCol: string | undefined,
  rawIdCol: string,
  isCustomNonStandardVecCol: boolean,
  state: DimensionsState,
): Promise<void> {
  let pragmaResult: Awaited<ReturnType<typeof adapter.executeReadQuery>>;
  try {
    pragmaResult = await adapter.executeReadQuery(
      `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(table)})`,
    );
  } catch {
    return;
  }
  if (!isPragmaTableInfoRows(pragmaResult.rows)) return;

  const rows = pragmaResult.rows;
  state.tableExists = true;
  const rawIdLower = rawIdCol.toLowerCase();
  const idColRow = rows.find(
    (r) =>
      typeof r["name"] === "string" && r["name"].toLowerCase() === rawIdLower,
  );
  state.idColExists =
    idColRow !== undefined ||
    rawIdLower === "rowid" ||
    rawIdLower === "_rowid_" ||
    rawIdLower === "oid";
  if (idColRow && typeof idColRow["type"] === "string") {
    state.idColType = idColRow["type"].trim().toUpperCase();
  }
  if (rawVectorCol !== undefined) {
    parseVectorColumnPragma(rows, rawVectorCol, rawIdLower, idColRow, state);
  } else {
    state.vecColExists = true;
  }
  state.hasStandardVectorCol = rows.some(
    (r) =>
      typeof r["name"] === "string" && r["name"].toLowerCase() === "vector",
  );
  parseDimsColumnPragma(rows, rawVectorCol, isCustomNonStandardVecCol, state);
}

async function fetchTableDdlSql(
  adapter: SqliteAdapter,
  schema: string | undefined,
  table: string,
): Promise<string | undefined> {
  try {
    if (
      schema &&
      schema.toLowerCase() !== "main" &&
      schema.toLowerCase() !== "temp"
    ) {
      const ddlResult = await adapter.executeReadQuery(
        `SELECT sql FROM ${quoteSingleIdentifier(schema)}.sqlite_master WHERE type='table' AND name COLLATE NOCASE = ?`,
        [table],
      );
      return rowStringOrNull(ddlResult.rows?.[0], "sql") ?? undefined;
    }
    if (schema?.toLowerCase() === "temp") {
      const ddlResult = await adapter.executeReadQuery(
        `SELECT sql FROM sqlite_temp_master WHERE type='table' AND name COLLATE NOCASE = ?`,
        [table],
      );
      return rowStringOrNull(ddlResult.rows?.[0], "sql") ?? undefined;
    }
    if (schema?.toLowerCase() === "main") {
      const ddlResult = await adapter.executeReadQuery(
        `SELECT sql FROM sqlite_master WHERE type='table' AND name COLLATE NOCASE = ?`,
        [table],
      );
      return rowStringOrNull(ddlResult.rows?.[0], "sql") ?? undefined;
    }
    const ddlResult = await adapter.executeReadQuery(
      `SELECT sql FROM sqlite_temp_master WHERE type='table' AND name COLLATE NOCASE = ? UNION ALL SELECT sql FROM sqlite_master WHERE type='table' AND name COLLATE NOCASE = ?`,
      [table, table],
    );
    return rowStringOrNull(ddlResult.rows?.[0], "sql") ?? undefined;
  } catch {
    return undefined;
  }
}

function applyDdlDimensionHints(
  ddlSql: string,
  rawVectorCol: string | undefined,
  isCustomNonStandardVecCol: boolean,
  state: DimensionsState,
): void {
  if (state.expectedDims === undefined && rawVectorCol) {
    const escapedCol = rawVectorCol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const typeMatch = new RegExp(
      `(?:^|[(,]\\s*)(?:"${escapedCol}"|'${escapedCol}'|\\[${escapedCol}\\]|\`${escapedCol}\`|${escapedCol})\\s+(?:FLOAT32|FLOAT|NUMERIC|VECTOR)\\s*\\(\\s*(\\d+)\\s*\\)`,
      "i",
    ).exec(ddlSql);
    if (typeMatch?.[1]) {
      state.expectedDims = parseInt(typeMatch[1], 10);
    }
  }
  if (
    state.dimsDefaultDims === undefined &&
    state.hasDimsColumn &&
    (!rawVectorCol ||
      rawVectorCol.toLowerCase() === "vector" ||
      !state.hasStandardVectorCol)
  ) {
    const dimsDefaultMatch =
      /(?:^|[(,]\s*)(?:"dimensions"|'dimensions'|\[dimensions\]|`dimensions`|dimensions)\b\s+(?:INTEGER|INT|REAL|NUMERIC|ANY)?\s*[^,)]*\bDEFAULT\s+\(*\s*'?(\d+)'?\s*\)*\b/i.exec(
        ddlSql,
      );
    if (dimsDefaultMatch?.[1]) {
      state.dimsDefaultDims = parseInt(dimsDefaultMatch[1], 10);
      if (!isCustomNonStandardVecCol && state.expectedDims === undefined) {
        state.expectedDims = state.dimsDefaultDims;
      }
    }
  }
}

function inferUniformVectorLength(rows: Record<string, unknown>[]): {
  uniform: boolean;
  inferredDim: number | undefined;
} {
  let inferredDim: number | undefined;
  for (const row of rows) {
    const rawVec = row["_vec"];
    if (rawVec === undefined || rawVec === null) continue;
    try {
      const parsed = parseVector(rawVec);
      if (parsed.length === 0) continue;
      if (inferredDim === undefined) {
        inferredDim = parsed.length;
      } else if (inferredDim !== parsed.length) {
        return { uniform: false, inferredDim: undefined };
      }
    } catch {
      // Not valid format — skip inference, try next row
    }
  }
  return { uniform: true, inferredDim };
}

async function inferDimensionsFromVectorRows(
  adapter: SqliteAdapter,
  quotedTable: string,
  rawVectorCol: string,
  state: DimensionsState,
): Promise<ValidateDimensionsResult | undefined> {
  try {
    const quotedVecCol = quoteSingleIdentifier(rawVectorCol);
    const validVecCond = `CASE WHEN ${getJsonArrayValidCondition(quotedVecCol)} THEN json_array_length(${quotedVecCol}) > 0 AND NOT EXISTS (SELECT 1 FROM json_each(${quotedVecCol}) WHERE type NOT IN ('integer', 'real')) WHEN ${getBlobVectorValidCondition(quotedVecCol)} THEN length(${quotedVecCol}) % 4 = 0 AND length(${quotedVecCol}) > 0 ELSE 0 END`;
    let vecCheck = await adapter.executeReadQuery(
      `SELECT ${getVectorSelectExpression(quotedVecCol)} as _vec FROM ${quotedTable} WHERE ${quotedVecCol} IS NOT NULL AND (${validVecCond}) LIMIT 50`,
    );
    if (!vecCheck.rows || vecCheck.rows.length === 0) {
      vecCheck = await adapter.executeReadQuery(
        `SELECT ${getVectorSelectExpression(quotedVecCol)} as _vec FROM ${quotedTable} WHERE ${quotedVecCol} IS NOT NULL LIMIT 50`,
      );
    }
    if (!vecCheck.rows || vecCheck.rows.length === 0) return undefined;

    const { uniform, inferredDim } = inferUniformVectorLength(vecCheck.rows);
    if (!uniform) {
      state.expectedDims = undefined;
      return formatDimensionsResult(state, false);
    }
    if (inferredDim !== undefined) {
      state.expectedDims = inferredDim;
      state.inferred = true;
      return formatDimensionsResult(state, true);
    }
    state.expectedDims = state.dimsDefaultDims;
    return formatDimensionsResult(state);
  } catch {
    return undefined;
  }
}

/**
 * Validate vector dimensions against table schema.
 * Returns expected dimensions and whether the table has a dimensions column.
 */
export async function validateDimensions(
  adapter: SqliteAdapter,
  tableName: string,
  quotedTable: string,
  vectorColumn?: string,
  idColumn?: string,
): Promise<ValidateDimensionsResult> {
  const state: DimensionsState = {
    expectedDims: undefined,
    dimsDefaultDims: undefined,
    hasDimsColumn: false,
    isDimsGenerated: false,
    hasStandardVectorCol: false,
    inferred: false,
    tableExists: false,
    idColExists: false,
    vecColExists: false,
    idColType: undefined,
    swappedIdAndVecCols: false,
  };

  const { schema, table } = parseTableReference(quotedTable || tableName);
  const schemaPrefix = schema ? `${quoteSingleIdentifier(schema)}.` : "";
  const rawVectorCol = vectorColumn ? unquoteIdentifier(vectorColumn) : undefined;
  const rawIdCol = idColumn ? unquoteIdentifier(idColumn) : "id";
  const isCustomNonStandardVecCol =
    rawVectorCol !== undefined && rawVectorCol.toLowerCase() !== "vector";

  await inspectPragmaDimensions(
    adapter,
    schemaPrefix,
    table,
    rawVectorCol,
    rawIdCol,
    isCustomNonStandardVecCol,
    state,
  );

  if (state.tableExists) {
    const ddlSql = await fetchTableDdlSql(adapter, schema, table);
    if (ddlSql) {
      applyDdlDimensionHints(
        ddlSql,
        rawVectorCol,
        isCustomNonStandardVecCol,
        state,
      );
    }
  }

  if (state.expectedDims === undefined && rawVectorCol) {
    const inferredResult = await inferDimensionsFromVectorRows(
      adapter,
      quotedTable,
      rawVectorCol,
      state,
    );
    if (inferredResult !== undefined) return inferredResult;
  }

  if (state.expectedDims === undefined && state.dimsDefaultDims !== undefined) {
    state.expectedDims = state.dimsDefaultDims;
  }

  if (state.expectedDims === undefined && state.hasDimsColumn) {
    try {
      const dimCheck = await adapter.executeReadQuery(
        `SELECT DISTINCT dimensions AS _dims FROM ${quotedTable} WHERE dimensions IS NOT NULL AND typeof(dimensions) IN ('integer', 'real') AND dimensions > 0 LIMIT 2`,
      );
      if (dimCheck.rows && dimCheck.rows.length > 1) {
        return formatDimensionsResult(state, false);
      }
      const rowDimsVal = dimCheck.rows?.[0]?.["_dims"];
      if (rowDimsVal !== undefined && rowDimsVal !== null) {
        const parsedDim = Number(rowDimsVal);
        if (Number.isFinite(parsedDim) && parsedDim > 0) {
          state.expectedDims = Math.floor(parsedDim);
          state.inferred = true;
        }
      }
    } catch {
      state.hasDimsColumn = false;
    }
  }

  return formatDimensionsResult(state);
}
