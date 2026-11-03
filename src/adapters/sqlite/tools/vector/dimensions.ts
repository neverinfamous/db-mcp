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
): Promise<{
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
}> {
  let expectedDims: number | undefined;
  let dimsDefaultDims: number | undefined;
  let hasDimsColumn = false;
  let isDimsGenerated = false;
  let hasStandardVectorCol = false;
  let inferred = false;
  let tableExists = false;
  let idColExists = false;
  let vecColExists = false;
  let idColType: string | undefined;
  let swappedIdAndVecCols = false;

  const { schema, table } = parseTableReference(quotedTable || tableName);
  const schemaPrefix = schema ? `${quoteSingleIdentifier(schema)}.` : "";
  const rawVectorCol = vectorColumn ? unquoteIdentifier(vectorColumn) : undefined;
  const rawIdCol = idColumn ? unquoteIdentifier(idColumn) : "id";
  const isCustomNonStandardVecCol =
    rawVectorCol !== undefined && rawVectorCol.toLowerCase() !== "vector";

  // Safely check for dimensions column using PRAGMA table_xinfo (supports generated columns)
  let pragmaResult:
    | Awaited<ReturnType<typeof adapter.executeReadQuery>>
    | undefined;
  try {
    pragmaResult = await adapter.executeReadQuery(
      `PRAGMA ${schemaPrefix}table_xinfo(${quoteSingleIdentifier(table)})`,
    );
  } catch {
    // Unknown schema or invalid pragma target — tableExists remains false
  }

  if (pragmaResult && isPragmaTableInfoRows(pragmaResult.rows)) {
    tableExists = true;
    const rawIdLower = rawIdCol.toLowerCase();
    const idColRow = pragmaResult.rows.find(
      (r: Record<string, unknown>) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === rawIdLower,
    );
    idColExists =
      idColRow !== undefined ||
      (tableExists &&
        (rawIdLower === "rowid" ||
          rawIdLower === "_rowid_" ||
          rawIdLower === "oid"));
    if (idColRow && typeof idColRow["type"] === "string") {
      idColType = idColRow["type"].trim().toUpperCase();
    }
    if (rawVectorCol !== undefined) {
      const vecColRow = pragmaResult.rows.find(
        (r: Record<string, unknown>) =>
          typeof r["name"] === "string" &&
          r["name"].toLowerCase() === rawVectorCol.toLowerCase(),
      );
      vecColExists = vecColRow !== undefined;
      if (
        vecColRow !== undefined &&
        idColRow !== undefined &&
        rawIdLower !== rawVectorCol.toLowerCase() &&
        ((Number(vecColRow["pk"]) > 0 && Number(idColRow["pk"]) === 0) ||
          (rawIdLower === "vector" &&
            rawVectorCol.toLowerCase() !== "vector"))
      ) {
        swappedIdAndVecCols = true;
      }
      if (vecColRow && typeof vecColRow["type"] === "string") {
        const pragmaTypeMatch =
          /^(?:FLOAT32|FLOAT|NUMERIC|VECTOR)\s*\(\s*(\d+)\s*\)$/i.exec(
            vecColRow["type"].trim(),
          );
        if (pragmaTypeMatch?.[1]) {
          expectedDims = parseInt(pragmaTypeMatch[1], 10);
        }
      }
    } else {
      vecColExists = tableExists;
    }
    hasStandardVectorCol = pragmaResult.rows.some(
      (r: Record<string, unknown>) =>
        typeof r["name"] === "string" && r["name"].toLowerCase() === "vector",
    );
    const dimsAppliesToCol =
      !rawVectorCol ||
      rawVectorCol.toLowerCase() === "vector" ||
      !hasStandardVectorCol;
    const dimsCol = dimsAppliesToCol
      ? pragmaResult.rows.find(
          (r: Record<string, unknown>) =>
            typeof r["name"] === "string" &&
            r["name"].toLowerCase() === "dimensions",
        )
      : undefined;
    if (dimsCol) {
      hasDimsColumn = true;
      const hiddenVal = Number(dimsCol["hidden"]);
      isDimsGenerated = hiddenVal === 2 || hiddenVal === 3;
      if (dimsCol["dflt_value"] !== undefined && dimsCol["dflt_value"] !== null) {
        // dflt_value might be a string like "'3'", "3", or "(3)"
        const dfltValueStr =
          typeof dimsCol["dflt_value"] === "string"
            ? dimsCol["dflt_value"]
            : typeof dimsCol["dflt_value"] === "number"
              ? dimsCol["dflt_value"].toString()
              : "";
        const defaultMatch = /^\s*\(*\s*'?(\d+)'?\s*\)*\s*$/.exec(dfltValueStr);
        if (defaultMatch?.[1]) {
          dimsDefaultDims = parseInt(defaultMatch[1], 10);
          if (!isCustomNonStandardVecCol && expectedDims === undefined) {
            expectedDims = dimsDefaultDims;
          }
        }
      }
    }
  }

  // Try DDL-based check first (works even on empty tables)
  let ddlSql: string | undefined;
  if (tableExists) {
    try {
      if (schema && schema.toLowerCase() !== "main" && schema.toLowerCase() !== "temp") {
        const ddlResult = await adapter.executeReadQuery(
          `SELECT sql FROM ${quoteSingleIdentifier(schema)}.sqlite_master WHERE type='table' AND name COLLATE NOCASE = ?`,
          [table],
        );
        ddlSql = rowStringOrNull(ddlResult.rows?.[0], "sql") ?? undefined;
      } else if (schema?.toLowerCase() === "temp") {
        const ddlResult = await adapter.executeReadQuery(
          `SELECT sql FROM sqlite_temp_master WHERE type='table' AND name COLLATE NOCASE = ?`,
          [table],
        );
        ddlSql = rowStringOrNull(ddlResult.rows?.[0], "sql") ?? undefined;
      } else if (schema?.toLowerCase() === "main") {
        const ddlResult = await adapter.executeReadQuery(
          `SELECT sql FROM sqlite_master WHERE type='table' AND name COLLATE NOCASE = ?`,
          [table],
        );
        ddlSql = rowStringOrNull(ddlResult.rows?.[0], "sql") ?? undefined;
      } else {
        const ddlResult = await adapter.executeReadQuery(
          `SELECT sql FROM sqlite_temp_master WHERE type='table' AND name COLLATE NOCASE = ? UNION ALL SELECT sql FROM sqlite_master WHERE type='table' AND name COLLATE NOCASE = ?`,
          [table, table],
        );
        ddlSql = rowStringOrNull(ddlResult.rows?.[0], "sql") ?? undefined;
      }
    } catch {
      // Ignore DDL query errors if schema does not exist
    }
  }

  if (ddlSql) {
    if (expectedDims === undefined && rawVectorCol) {
      const escapedCol = rawVectorCol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const typeMatch = new RegExp(
        `(?:^|[(,]\\s*)(?:"${escapedCol}"|'${escapedCol}'|\\[${escapedCol}\\]|\`${escapedCol}\`|${escapedCol})\\s+(?:FLOAT32|FLOAT|NUMERIC|VECTOR)\\s*\\(\\s*(\\d+)\\s*\\)`,
        "i",
      ).exec(ddlSql);
      if (typeMatch?.[1]) {
        expectedDims = parseInt(typeMatch[1], 10);
      }
    }
    if (
      dimsDefaultDims === undefined &&
      hasDimsColumn &&
      (!rawVectorCol ||
        rawVectorCol.toLowerCase() === "vector" ||
        !hasStandardVectorCol)
    ) {
      const dimsDefaultMatch =
        /(?:^|[(,]\s*)(?:"dimensions"|'dimensions'|\[dimensions\]|`dimensions`|dimensions)\b\s+(?:INTEGER|INT|REAL|NUMERIC|ANY)?\s*[^,)]*\bDEFAULT\s+\(*\s*'?(\d+)'?\s*\)*\b/i.exec(
          ddlSql,
        );
      if (dimsDefaultMatch?.[1]) {
        dimsDefaultDims = parseInt(dimsDefaultMatch[1], 10);
        if (!isCustomNonStandardVecCol && expectedDims === undefined) {
          expectedDims = dimsDefaultDims;
        }
      }
    }
  }

  // Fallback: infer from existing vector data in the vector column
  if (expectedDims === undefined && rawVectorCol) {
    try {
      const quotedVecCol = quoteSingleIdentifier(rawVectorCol);
      const validVecCond = `CASE WHEN ${getJsonArrayValidCondition(quotedVecCol)} THEN json_array_length(${quotedVecCol}) > 0 AND NOT EXISTS (SELECT 1 FROM json_each(${quotedVecCol}) WHERE type NOT IN ('integer', 'real')) WHEN ${getBlobVectorValidCondition(quotedVecCol)} THEN length(${quotedVecCol}) % 4 = 0 AND length(${quotedVecCol}) > 0 ELSE 0 END`;
      const vecCheck = await adapter.executeReadQuery(
        `SELECT ${getVectorSelectExpression(quotedVecCol)} as _vec FROM ${quotedTable} WHERE ${quotedVecCol} IS NOT NULL ORDER BY CASE WHEN ${validVecCond} THEN 0 ELSE 1 END LIMIT 50`,
      );
      if (vecCheck.rows && vecCheck.rows.length > 0) {
        let inferredDim: number | undefined;
        let uniform = true;
        for (const row of vecCheck.rows) {
          const rawVec = row["_vec"];
          if (rawVec !== undefined && rawVec !== null) {
            try {
              const parsed = parseVector(rawVec);
              if (parsed.length > 0) {
                if (inferredDim === undefined) {
                  inferredDim = parsed.length;
                } else if (inferredDim !== parsed.length) {
                  uniform = false;
                  break;
                }
              }
            } catch {
              // Not valid format — skip inference, try next row
            }
          }
        }
        if (!uniform) {
          return {
            hasDimsColumn,
            ...(isDimsGenerated ? { isDimsGenerated: true } : {}),
            hasStandardVectorCol,
            inferred: false,
            uniform: false,
            tableExists,
            idColExists,
            vecColExists,
            ...(idColType !== undefined ? { idColType } : {}),
            ...(swappedIdAndVecCols ? { swappedIdAndVecCols: true } : {}),
          };
        }
        if (inferredDim !== undefined) {
          expectedDims = inferredDim;
          inferred = true;
          return {
            expectedDims,
            hasDimsColumn,
            ...(isDimsGenerated ? { isDimsGenerated: true } : {}),
            hasStandardVectorCol,
            inferred,
            uniform: true,
            tableExists,
            idColExists,
            vecColExists,
            ...(idColType !== undefined ? { idColType } : {}),
            ...(swappedIdAndVecCols ? { swappedIdAndVecCols: true } : {}),
          };
        }
        return {
          ...(dimsDefaultDims !== undefined
            ? { expectedDims: dimsDefaultDims }
            : {}),
          hasDimsColumn,
          ...(isDimsGenerated ? { isDimsGenerated: true } : {}),
          hasStandardVectorCol,
          inferred: false,
          tableExists,
          idColExists,
          vecColExists,
          ...(idColType !== undefined ? { idColType } : {}),
          ...(swappedIdAndVecCols ? { swappedIdAndVecCols: true } : {}),
        };
      }
    } catch {
      // Table or column does not exist — fall through
    }
  }

  if (expectedDims === undefined && dimsDefaultDims !== undefined) {
    expectedDims = dimsDefaultDims;
  }

  // Fallback: check existing row data in dimensions column (when column applies to target vectorColumn)
  if (expectedDims === undefined && hasDimsColumn) {
    try {
      const dimCheck = await adapter.executeReadQuery(
        `SELECT DISTINCT dimensions AS _dims FROM ${quotedTable} WHERE dimensions IS NOT NULL AND typeof(dimensions) IN ('integer', 'real') AND dimensions > 0 LIMIT 2`,
      );
      if (dimCheck.rows && dimCheck.rows.length > 1) {
        return {
          hasDimsColumn,
          ...(isDimsGenerated ? { isDimsGenerated: true } : {}),
          hasStandardVectorCol,
          inferred: false,
          uniform: false,
          tableExists,
          idColExists,
          vecColExists,
          ...(idColType !== undefined ? { idColType } : {}),
          ...(swappedIdAndVecCols ? { swappedIdAndVecCols: true } : {}),
        };
      }
      const rowDimsVal = dimCheck.rows?.[0]?.["_dims"];
      if (rowDimsVal !== undefined && rowDimsVal !== null) {
        const parsedDim = Number(rowDimsVal);
        if (Number.isFinite(parsedDim) && parsedDim > 0) {
          expectedDims = Math.floor(parsedDim);
          inferred = true;
        }
      }
    } catch {
      hasDimsColumn = false;
    }
  }

  return {
    ...(expectedDims !== undefined ? { expectedDims } : {}),
    hasDimsColumn,
    ...(isDimsGenerated ? { isDimsGenerated: true } : {}),
    hasStandardVectorCol,
    inferred,
    tableExists,
    idColExists,
    vecColExists,
    ...(idColType !== undefined ? { idColType } : {}),
    ...(swappedIdAndVecCols ? { swappedIdAndVecCols: true } : {}),
  };
}
