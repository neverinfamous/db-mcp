/**
 * Vector Count and Stats Tool Helpers
 *
 * Extracted query-building, column-verification, and sampling helpers for
 * `sqlite_vector_count` and `sqlite_vector_stats`.
 */

import {
  getBlobVectorValidCondition,
  getJsonArrayValidCondition,
  parseVector,
  vectorMagnitude,
} from "./helpers.js";
import {
  validateDimensions,
  resolveVectorConditions,
  verifyVectorColumnsExist,
} from "./storage.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { runAsyncChunkLoop } from "../../../sqlite-helpers.js";
import { quoteSingleIdentifier, unquoteIdentifier } from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  buildWhereClause,
  getWhereClause,
  type WhereCondition,
} from "../../../../utils/where-clause.js";

export interface VectorTableRef {
  safeTable: string;
  schema?: string;
  table: string;
}

export type VectorConditionsInput = WhereCondition[];
export type ResolvedVectorConditions = WhereCondition[];

export interface CountDimensionFilterResult {
  vc: string | undefined;
  blobCond: string | undefined;
  conditionPart: string | undefined;
}

export interface VectorWhereFilterResult {
  userWhereSql: string;
  wherePart: string | undefined;
  whereParams: unknown[];
  normalizedConditions: ResolvedVectorConditions | undefined;
}

export interface VerifyColumnSpec {
  rawCol: string;
  allowRowid?: boolean;
}

export interface VectorSampleStatsState {
  validCount: number;
  minMag: number;
  maxMag: number;
  avgMag: number;
  inferredDims: number | null;
  uniformDims: boolean;
}

const STATS_YIELD_CHUNK_SIZE = 500;

function buildQuotedVectorFilterCondition(
  quotedCol: string,
  dimensions: number | undefined,
): { blobCond: string; conditionPart: string } {
  if (dimensions !== undefined) {
    return {
      blobCond: `${getBlobVectorValidCondition(quotedCol)} AND length(${quotedCol}) = ${dimensions * 4}`,
      conditionPart: `CASE WHEN ${getJsonArrayValidCondition(quotedCol)} THEN json_array_length(${quotedCol}) = ${dimensions} AND NOT EXISTS (SELECT 1 FROM json_each(${quotedCol}) WHERE type NOT IN ('integer', 'real')) WHEN ${getBlobVectorValidCondition(quotedCol)} THEN length(${quotedCol}) = ${dimensions * 4} ELSE 0 END`,
    };
  }
  return {
    blobCond: `${getBlobVectorValidCondition(quotedCol)} AND length(${quotedCol}) % 4 = 0 AND length(${quotedCol}) > 0`,
    conditionPart: `CASE WHEN ${getJsonArrayValidCondition(quotedCol)} THEN json_array_length(${quotedCol}) > 0 AND NOT EXISTS (SELECT 1 FROM json_each(${quotedCol}) WHERE type NOT IN ('integer', 'real')) WHEN ${getBlobVectorValidCondition(quotedCol)} THEN length(${quotedCol}) % 4 = 0 AND length(${quotedCol}) > 0 ELSE 0 END`,
  };
}

/**
 * Resolve count dimension / validity SQL predicates for sqlite_vector_count.
 */
export async function buildCountDimensionFilter(
  adapter: SqliteAdapter,
  resolvedTable: VectorTableRef,
  rawVectorCol: string | undefined,
  initialVc: string | undefined,
  dimensions: number | undefined,
): Promise<CountDimensionFilterResult> {
  if (initialVc !== undefined) {
    return {
      vc: initialVc,
      ...buildQuotedVectorFilterCondition(initialVc, dimensions),
    };
  }
  if (dimensions === undefined) {
    return { vc: undefined, blobCond: undefined, conditionPart: undefined };
  }

  let dims: Awaited<ReturnType<typeof validateDimensions>> | undefined;
  try {
    dims = await validateDimensions(
      adapter,
      resolvedTable.table,
      resolvedTable.safeTable,
      rawVectorCol,
    );
  } catch {
    // Fall through to SELECT 1 FROM table LIMIT 0 so missing tables report TABLE_NOT_FOUND
  }

  if (dims?.hasStandardVectorCol === true) {
    const stdVec = quoteSingleIdentifier("vector");
    return {
      vc: stdVec,
      ...buildQuotedVectorFilterCondition(stdVec, dimensions),
    };
  }
  if (dims?.hasDimsColumn === true) {
    return {
      vc: undefined,
      blobCond: undefined,
      conditionPart: `dimensions = ${dimensions}`,
    };
  }

  await adapter.executeReadQuery(
    `SELECT 1 FROM ${resolvedTable.safeTable} LIMIT 0`,
  );
  throw new ValidationError(
    `Cannot filter by dimensions: table '${resolvedTable.table}' does not have a 'dimensions' column and 'vectorColumn' was not provided`,
  );
}

/**
 * Build normalized condition/whereClause SQL fragment for count & stats queries.
 */
export async function resolveVectorUserWhereFilter(
  adapter: SqliteAdapter,
  resolvedTable: VectorTableRef,
  conditions: VectorConditionsInput | undefined,
  whereInput: Parameters<typeof getWhereClause>[0],
  hasUserFilter: boolean,
): Promise<VectorWhereFilterResult> {
  if (!hasUserFilter) {
    return {
      userWhereSql: "",
      wherePart: undefined,
      whereParams: [],
      normalizedConditions: undefined,
    };
  }

  const normalizedConditions =
    conditions !== undefined
      ? await resolveVectorConditions(adapter, resolvedTable, conditions)
      : undefined;
  const { sql: whereSql, params: whereParams } = buildWhereClause(
    normalizedConditions,
    getWhereClause(whereInput),
  );
  if (whereSql === "") {
    return {
      userWhereSql: "",
      wherePart: undefined,
      whereParams: [],
      normalizedConditions,
    };
  }
  return {
    userWhereSql: whereSql,
    wherePart: `(${whereSql})`,
    whereParams,
    normalizedConditions,
  };
}

/**
 * Collect and verify column existence for vector and structured condition columns.
 */
export async function verifyUsedVectorColumns(
  adapter: SqliteAdapter,
  resolvedTable: VectorTableRef,
  rawVectorCol: string | undefined,
  normalizedConditions: ResolvedVectorConditions | undefined,
  pragmaRows: Record<string, unknown>[] | undefined,
): Promise<void> {
  const colsToVerify: VerifyColumnSpec[] = [];
  if (rawVectorCol !== undefined) {
    colsToVerify.push({ rawCol: rawVectorCol });
  }
  if (normalizedConditions !== undefined) {
    for (const cond of normalizedConditions) {
      if (!cond.isExpression) {
        colsToVerify.push({
          rawCol: unquoteIdentifier(cond.column),
          allowRowid: true,
        });
      }
    }
  }
  if (
    rawVectorCol === undefined &&
    (normalizedConditions === undefined || normalizedConditions.length === 0)
  ) {
    return;
  }
  await verifyVectorColumnsExist(adapter, resolvedTable, colsToVerify, pragmaRows);
}

function shouldExcludeBlobRow(
  row: Record<string, unknown>,
  expectedDimensions: number | undefined,
): boolean {
  try {
    const parsed = parseVector(row["_vec"]);
    return (
      expectedDimensions !== undefined && parsed.length !== expectedDimensions
    );
  } catch {
    return true;
  }
}

const BLOB_COUNT_CHUNK_SIZE = 1000;

interface ExcludedBlobScanConfig {
  keysetBaseSql: string;
  offsetBaseSql: string;
  queryParams: unknown[];
  expectedDimensions: number | undefined;
}

interface ExcludedBlobScanState {
  excluded: number;
  useKeyset: boolean;
  lastRowid: number | bigint | undefined;
  offset: number;
}

async function stepExcludedBlobChunk(
  adapter: SqliteAdapter,
  cfg: ExcludedBlobScanConfig,
  initialState: ExcludedBlobScanState,
): Promise<number> {
  const chunkLimit = String(BLOB_COUNT_CHUNK_SIZE);
  let state = initialState;
  await runAsyncChunkLoop(async (): Promise<boolean> => {
    let chunkSql: string;
    let chunkParams: unknown[];
    if (state.useKeyset) {
      if (state.lastRowid !== undefined) {
        chunkSql = `${cfg.keysetBaseSql} AND rowid > ? ORDER BY rowid ASC LIMIT ${chunkLimit}`;
        chunkParams = [...cfg.queryParams, state.lastRowid];
      } else {
        chunkSql = `${cfg.keysetBaseSql} ORDER BY rowid ASC LIMIT ${chunkLimit}`;
        chunkParams = cfg.queryParams;
      }
    } else {
      chunkSql = `${cfg.offsetBaseSql} LIMIT ${chunkLimit} OFFSET ${String(state.offset)}`;
      chunkParams = cfg.queryParams;
    }

    let rows: Record<string, unknown>[];
    try {
      const blobRows = await adapter.executeReadQuery(chunkSql, chunkParams);
      rows = blobRows.rows ?? [];
    } catch (err: unknown) {
      if (state.useKeyset && state.lastRowid === undefined) {
        const msg = err instanceof Error ? err.message.toLowerCase() : "";
        if (msg.includes("no such column") && (msg.includes("rowid") || msg.includes("oid"))) {
          state = { ...state, useKeyset: false };
          return true;
        }
      }
      throw err;
    }

    let nextExcluded = state.excluded;
    for (const row of rows) {
      if (shouldExcludeBlobRow(row, cfg.expectedDimensions)) {
        nextExcluded++;
      }
    }
    if (rows.length < BLOB_COUNT_CHUNK_SIZE) {
      state = { ...state, excluded: nextExcluded };
      return false;
    }

    const lastRow = rows[rows.length - 1];
    const nextRowid = lastRow?.["__mcp_scan_rowid__"];
    if (state.useKeyset && (typeof nextRowid === "number" || typeof nextRowid === "bigint")) {
      state = {
        excluded: nextExcluded,
        useKeyset: true,
        lastRowid: nextRowid,
        offset: state.offset,
      };
    } else {
      state = {
        excluded: nextExcluded,
        useKeyset: false,
        lastRowid: state.lastRowid,
        offset: state.offset + rows.length,
      };
    }
    return true;
  });
  return state.excluded;
}

/**
 * Fetch matching BLOB vector rows in bounded chunks using rowid keyset pagination
 * (with OFFSET fallback for WITHOUT ROWID/views) and count invalid/dimension-mismatched rows.
 */
export async function countExcludedBlobVectors(
  adapter: SqliteAdapter,
  table: string,
  vc: string,
  blobCond: string,
  userWhereSql: string,
  queryParams: unknown[],
  expectedDimensions: number | undefined,
): Promise<number> {
  const blobWhereParts = [
    blobCond,
    ...(userWhereSql !== "" ? [`(${userWhereSql})`] : []),
  ];
  const baseWhere = blobWhereParts.join(" AND ");
  return stepExcludedBlobChunk(
    adapter,
    {
      keysetBaseSql: `SELECT rowid AS __mcp_scan_rowid__, ${vc} as _vec FROM ${table} WHERE ${baseWhere}`,
      offsetBaseSql: `SELECT ${vc} as _vec FROM ${table} WHERE ${baseWhere}`,
      queryParams,
      expectedDimensions,
    },
    {
      excluded: 0,
      useKeyset: true,
      lastRowid: undefined,
      offset: 0,
    },
  );
}

/**
 * Resolve optional explicit (non-inferred) expected vector dimensions for stats sampling.
 */
export async function resolveStatsExpectedDimensions(
  adapter: SqliteAdapter,
  tableName: string,
  safeTable: string,
  rawVectorCol: string,
): Promise<number | undefined> {
  try {
    const dims = await validateDimensions(
      adapter,
      tableName,
      safeTable,
      rawVectorCol,
    );
    if (dims.expectedDims !== undefined && !dims.inferred) {
      return dims.expectedDims;
    }
  } catch {
    // Ignore validation errors, fall back to inferring dimensions
  }
  return undefined;
}

/**
 * Build SQL validity predicate for vector stats sampling.
 */
export function buildStatsVectorCondition(
  vectorColumn: string,
  expectedDims: number | undefined,
): string {
  return expectedDims !== undefined
    ? `CASE WHEN ${getJsonArrayValidCondition(vectorColumn)} THEN json_array_length(${vectorColumn}) = ${expectedDims} AND NOT EXISTS (SELECT 1 FROM json_each(${vectorColumn}) WHERE type NOT IN ('integer', 'real')) WHEN ${getBlobVectorValidCondition(vectorColumn)} THEN length(${vectorColumn}) = ${expectedDims * 4} ELSE 0 END`
    : `CASE WHEN ${getJsonArrayValidCondition(vectorColumn)} THEN json_array_length(${vectorColumn}) > 0 AND NOT EXISTS (SELECT 1 FROM json_each(${vectorColumn}) WHERE type NOT IN ('integer', 'real')) WHEN ${getBlobVectorValidCondition(vectorColumn)} THEN length(${vectorColumn}) % 4 = 0 AND length(${vectorColumn}) > 0 ELSE 0 END`;
}

function accumulateSingleStatsRow(
  row: Record<string, unknown>,
  expectedDims: number | undefined,
  state: VectorSampleStatsState,
): void {
  try {
    const v = parseVector(row["_vec"]);
    if (expectedDims !== undefined && v.length !== expectedDims) {
      return;
    }
    if (state.inferredDims === null) {
      state.inferredDims = v.length;
    } else if (state.inferredDims !== v.length) {
      state.uniformDims = false;
    }

    const mag = vectorMagnitude(v);
    if (Number.isFinite(mag)) {
      state.validCount++;
      state.avgMag += (mag - state.avgMag) / state.validCount;
      if (mag < state.minMag) state.minMag = mag;
      if (mag > state.maxMag) state.maxMag = mag;
    }
  } catch {
    // Ignore malformed vectors in stats
  }
}

/**
 * Process sampled vector rows in bounded 500-row synchronous chunks with event-loop yields.
 */
export async function computeVectorSampleStats(
  rows: Record<string, unknown>[],
  sampleSize: number,
  expectedDims: number | undefined,
): Promise<VectorSampleStatsState> {
  const state: VectorSampleStatsState = {
    validCount: 0,
    minMag: Infinity,
    maxMag: -Infinity,
    avgMag: 0,
    inferredDims: null,
    uniformDims: true,
  };

  const chunkStarts: number[] = [];
  for (let i = 0; i < rows.length; i += STATS_YIELD_CHUNK_SIZE) {
    chunkStarts.push(i);
  }

  await chunkStarts.reduce<Promise<void>>(async (chain, start) => {
    await chain;
    if (state.validCount >= sampleSize) {
      return;
    }
    if (start > 0) {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    }
    const end = Math.min(start + STATS_YIELD_CHUNK_SIZE, rows.length);
    for (let i = start; i < end && state.validCount < sampleSize; i++) {
      const row = rows[i];
      if (row !== undefined) {
        accumulateSingleStatsRow(row, expectedDims, state);
      }
    }
  }, Promise.resolve());

  return state;
}
