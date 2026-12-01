/**
 * Vector Search Query Helpers
 *
 * Extracted target/dimension validation, return column resolution, and
 * chunked similarity scoring for `sqlite_vector_search`.
 */

import {
  cosineSimilarity,
  euclideanDistance,
  dotProduct,
  parseVector,
} from "./helpers.js";
import {
  validateDimensions,
  resolveVectorTableTarget,
  resolveVectorColumn,
  tryResolveSwappedAttachedStoreTarget,
  verifyVectorColumnsExist,
} from "./storage.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";

export type VectorScoreFn = (
  v1: number[],
  v2: number[],
) => { similarity: number; distance: number };

export function buildVectorScoreFn(metric: string): VectorScoreFn {
  switch (metric) {
    case "euclidean":
      return (v1, v2) => {
        const dist = euclideanDistance(v1, v2);
        return { similarity: 1 / (1 + dist), distance: dist };
      };
    case "dot":
      return (v1, v2) => {
        const sim = dotProduct(v1, v2);
        return { similarity: sim, distance: -sim };
      };
    case "cosine":
      return (v1, v2) => {
        const sim = cosineSimilarity(v1, v2);
        return { similarity: sim, distance: Math.max(0, 1 - sim) };
      };
    default:
      throw new ValidationError(
        `Invalid metric '${metric}'. Valid values: cosine, euclidean, dot`,
        "VALIDATION_ERROR",
      );
  }
}

interface SearchReturnColumnsResult {
  selectCols: string;
  resolvedReturnCols: string[] | undefined;
  explicitVectorInWildcard: boolean;
}

async function resolveExplicitSearchReturnColumns(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  effectiveReturnColumns: string[],
  tableExists: boolean,
): Promise<SearchReturnColumnsResult> {
  const quotedList = await Promise.all(
    effectiveReturnColumns.map((c) =>
      resolveVectorColumn(adapter, resolvedTable, c),
    ),
  );
  const resolvedReturnCols = quotedList.map((q) => unquoteIdentifier(q));
  const quotedCols = quotedList.map((quoted, idx) => {
    const bare = resolvedReturnCols[idx] ?? "";
    return /^(rowid|_rowid_|oid)$/i.test(bare) ? `${quoted} AS ${quoted}` : quoted;
  });
  if (tableExists) {
    await verifyVectorColumnsExist(
      adapter,
      resolvedTable,
      resolvedReturnCols.map((rawCol) => ({ rawCol, allowRowid: true })),
    );
  }
  return {
    selectCols: quotedCols.join(", "),
    resolvedReturnCols,
    explicitVectorInWildcard: false,
  };
}

async function resolveWildcardSearchReturnColumns(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  returnColumns: string[],
  tableExists: boolean,
  rawVectorCol: string,
): Promise<SearchReturnColumnsResult> {
  const candidates = returnColumns.filter((c) => {
    const trimmed = unquoteIdentifier(c).trim();
    return trimmed !== "*" && !trimmed.endsWith(".*");
  });
  const quotedList = await Promise.all(
    candidates.map((c) => resolveVectorColumn(adapter, resolvedTable, c)),
  );
  const extraRowidCols: string[] = [];
  const nonWildcardCols: string[] = [];
  let explicitVectorInWildcard = false;
  for (const quoted of quotedList) {
    const bare = unquoteIdentifier(quoted);
    nonWildcardCols.push(bare);
    if (bare.toLowerCase() === rawVectorCol.toLowerCase()) {
      explicitVectorInWildcard = true;
    }
    if (/^(rowid|_rowid_|oid)$/i.test(bare)) {
      extraRowidCols.push(`${quoted} AS ${quoted}`);
    }
  }
  if (tableExists && nonWildcardCols.length > 0) {
    await verifyVectorColumnsExist(
      adapter,
      resolvedTable,
      nonWildcardCols.map((rawCol) => ({ rawCol, allowRowid: true })),
    );
  }
  return {
    selectCols:
      extraRowidCols.length > 0 ? `*, ${extraRowidCols.join(", ")}` : "*",
    resolvedReturnCols: undefined,
    explicitVectorInWildcard,
  };
}

export async function resolveSearchReturnColumns(
  adapter: SqliteAdapter,
  resolvedTable: { safeTable: string; schema?: string; table: string },
  returnColumns: string[] | undefined,
  tableExists: boolean,
  rawVectorCol: string,
): Promise<SearchReturnColumnsResult> {
  const hasWildcardReturnCol =
    returnColumns?.some((c) => {
      const trimmed = unquoteIdentifier(c).trim();
      return trimmed === "*" || trimmed.endsWith(".*");
    }) ?? false;
  const effectiveReturnColumns =
    returnColumns && returnColumns.length > 0 && !hasWildcardReturnCol
      ? returnColumns
      : undefined;

  if (effectiveReturnColumns) {
    return resolveExplicitSearchReturnColumns(
      adapter,
      resolvedTable,
      effectiveReturnColumns,
      tableExists,
    );
  }

  if (hasWildcardReturnCol && returnColumns) {
    return resolveWildcardSearchReturnColumns(
      adapter,
      resolvedTable,
      returnColumns,
      tableExists,
      rawVectorCol,
    );
  }

  return {
    selectCols: "*",
    resolvedReturnCols: undefined,
    explicitVectorInWildcard: false,
  };
}

export interface ScoredSearchEntry {
  row: Record<string, unknown>;
  index: number;
  rowid?: number | bigint | string;
  similarity: number;
  distance: number;
  rawSimilarity: number;
  rawDistance: number;
}

const round4 = (n: number): number => {
  const r = Math.round(n * 10000) / 10000;
  return !Number.isFinite(r) ? n : Object.is(r, -0) ? 0 : r;
};

function scoreRowRange(
  rows: Record<string, unknown>[],
  start: number,
  end: number,
  vectorAlias: string,
  queryVector: number[],
  scoreFn: VectorScoreFn,
  minSimilarity: number | undefined,
  maxDistance: number | undefined,
  scored: ScoredSearchEntry[],
): number {
  let skipped = 0;
  for (let i = start; i < end; i++) {
    const row = rows[i];
    if (!row) continue;
    try {
      const storedVector = parseVector(row[vectorAlias]);
      const { similarity, distance } = scoreFn(queryVector, storedVector);
      if (!Number.isFinite(similarity) || !Number.isFinite(distance)) {
        throw new Error("Score is not finite");
      }
      const roundedSimilarity = round4(similarity);
      const roundedDistance = round4(distance);
      if (minSimilarity !== undefined && roundedSimilarity < minSimilarity) {
        continue;
      }
      if (maxDistance !== undefined && roundedDistance > maxDistance) {
        continue;
      }
      const scanRowid = row["__mcp_scan_rowid__"];
      const validRowid =
        typeof scanRowid === "number" ||
        typeof scanRowid === "bigint" ||
        (typeof scanRowid === "string" && /^-?\d+$/.test(scanRowid))
          ? scanRowid
          : undefined;
      scored.push({
        row,
        index: i,
        ...(validRowid !== undefined ? { rowid: validRowid } : {}),
        similarity: roundedSimilarity,
        distance: roundedDistance,
        rawSimilarity: similarity,
        rawDistance: distance,
      });
    } catch {
      skipped++;
    }
  }
  return skipped;
}

export async function scoreVectorSearchRows(
  rows: Record<string, unknown>[],
  vectorAlias: string,
  queryVector: number[],
  scoreFn: VectorScoreFn,
  minSimilarity: number | undefined,
  maxDistance: number | undefined,
): Promise<{
  scored: ScoredSearchEntry[];
  skipped: number;
}> {
  const scored: ScoredSearchEntry[] = [];
  if (rows.length <= 500) {
    const skipped = scoreRowRange(
      rows,
      0,
      rows.length,
      vectorAlias,
      queryVector,
      scoreFn,
      minSimilarity,
      maxDistance,
      scored,
    );
    return { scored, skipped };
  }

  let skipped = 0;
  const chunkStarts: number[] = [];
  for (let start = 0; start < rows.length; start += 500) {
    chunkStarts.push(start);
  }
  await chunkStarts.reduce<Promise<void>>(async (prev, chunkStart) => {
    await prev;
    if (chunkStart > 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    const end = Math.min(chunkStart + 500, rows.length);
    skipped += scoreRowRange(
      rows,
      chunkStart,
      end,
      vectorAlias,
      queryVector,
      scoreFn,
      minSimilarity,
      maxDistance,
      scored,
    );
  }, Promise.resolve());

  return { scored, skipped };
}

export async function resolveSearchTargetAndDims(
  adapter: SqliteAdapter,
  inputTable: string,
  inputVectorColumn: string,
  queryVector: number[],
  metric: string,
  isCodeMode: boolean,
): Promise<{
  resolvedTable: { safeTable: string; schema?: string; table: string };
  table: string;
  vectorColumn: string;
  rawVectorCol: string;
  tableExists: boolean;
}> {
  let resolvedTable = await resolveVectorTableTarget(
    adapter,
    inputTable,
    isCodeMode,
  );
  let table = resolvedTable.safeTable;
  let vectorColumn = await resolveVectorColumn(
    adapter,
    resolvedTable,
    inputVectorColumn,
  );
  let rawVectorCol = unquoteIdentifier(vectorColumn);

  let expectedDims: number | undefined;
  let tableExists = false;
  let vecColExists = true;
  try {
    let dims = await validateDimensions(adapter, inputTable, table, rawVectorCol);
    if (isCodeMode && (!dims.tableExists || !dims.vecColExists)) {
      const swapped = await tryResolveSwappedAttachedStoreTarget(
        adapter,
        resolvedTable,
        "id",
        rawVectorCol,
        true,
        false,
      );
      if (swapped) {
        resolvedTable = swapped.resolvedTable;
        table = resolvedTable.safeTable;
        vectorColumn = swapped.vectorColumn;
        rawVectorCol = swapped.rawVectorCol;
        dims = await validateDimensions(adapter, table, table, rawVectorCol);
      }
    }
    expectedDims = dims.expectedDims;
    tableExists = dims.tableExists ?? false;
    vecColExists = dims.vecColExists ?? true;
  } catch {
    // Table lacks dimensions column — skip validation
  }

  if (tableExists && !vecColExists) {
    throw new ResourceNotFoundError(
      `Column '${rawVectorCol}' not found in table '${resolvedTable.table}'`,
      "COLUMN_NOT_FOUND",
      { resourceType: "column", resourceName: rawVectorCol },
    );
  }
  if (expectedDims !== undefined && queryVector.length !== expectedDims) {
    throw new ValidationError(
      `Dimension mismatch: queryVector has ${queryVector.length} dimensions but table expects ${expectedDims}`,
      "DIMENSION_MISMATCH",
    );
  }
  if (metric === "cosine" && queryVector.every((v) => v === 0)) {
    throw new ValidationError(
      "Cannot perform cosine search with a zero query vector",
      "ZERO_VECTOR",
    );
  }

  return { resolvedTable, table, vectorColumn, rawVectorCol, tableExists };
}

export async function resolveUnshadowedVectorRowid(
  adapter: SqliteAdapter,
  resolvedTable: { schema?: string; table: string },
): Promise<string | undefined> {
  try {
    const sql =
      resolvedTable.schema !== undefined
        ? "SELECT name FROM pragma_table_xinfo(?, ?)"
        : "SELECT name FROM pragma_table_xinfo(?)";
    const params =
      resolvedTable.schema !== undefined
        ? [resolvedTable.table, resolvedTable.schema]
        : [resolvedTable.table];
    const res = await adapter.executeReadQuery(sql, params);
    const cols = new Set<string>();
    for (const row of res.rows ?? []) {
      const name = row["name"];
      if (typeof name === "string") cols.add(name.toLowerCase());
    }
    return (["rowid", "_rowid_", "oid"] as const).find((c) => !cols.has(c));
  } catch {
    return "rowid";
  }
}
