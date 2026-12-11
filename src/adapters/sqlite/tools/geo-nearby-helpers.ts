/**
 * Two-phase bounded top-K helper for `sqlite_geo_nearby` on rowid tables.
 *
 * Scans only `(rowid, lat, lon)` in keyset chunks with an O(limit) max-heap,
 * then hydrates wide columns only for surviving `<= limit` rowids.
 */

import type { SqliteAdapter } from "../sqlite-adapter.js";
import { runAsyncChunkLoop } from "../../sqlite-helpers.js";
import { setSafeOwnProp } from "../../sqlite-helpers.js";
import { haversineDistance, parseCoordinateValue } from "./geo-math.js";
import type { ResolvedGeoTarget } from "./geo-target-resolver.js";

const GEO_NEARBY_CHUNK_SIZE = 1000;
const GEO_HYDRATE_BATCH_SIZE = 500;

interface NearbyHeapEntry {
  rowid: number | bigint | string;
  dist: number;
  seq: number;
}

interface GeoNearbyScanCursor {
  lastRowid: number | bigint | string | undefined;
  seq: number;
}

function isWorseNearby(a: NearbyHeapEntry, b: NearbyHeapEntry): boolean {
  return a.dist !== b.dist ? a.dist > b.dist : a.seq > b.seq;
}

function siftUpNearby(heap: NearbyHeapEntry[], idx: number): void {
  let i = idx;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    const item = heap[i];
    const pItem = heap[parent];
    if (item === undefined || pItem === undefined || !isWorseNearby(item, pItem)) {
      break;
    }
    heap[i] = pItem;
    heap[parent] = item;
    i = parent;
  }
}

function siftDownNearby(heap: NearbyHeapEntry[], idx: number): void {
  let i = idx;
  const len = heap.length;
  while (true) {
    const left = i * 2 + 1;
    if (left >= len) break;
    const right = left + 1;
    let worst = i;
    const leftItem = heap[left];
    const worstItem = heap[worst];
    if (leftItem !== undefined && worstItem !== undefined && isWorseNearby(leftItem, worstItem)) {
      worst = left;
    }
    const rightItem = right < len ? heap[right] : undefined;
    const curWorst = heap[worst];
    if (rightItem !== undefined && curWorst !== undefined && isWorseNearby(rightItem, curWorst)) {
      worst = right;
    }
    if (worst === i) break;
    const cur = heap[i];
    const next = heap[worst];
    if (cur === undefined || next === undefined) break;
    heap[i] = next;
    heap[worst] = cur;
    i = worst;
  }
}

function pushBoundedNearbyCandidate(
  heap: NearbyHeapEntry[],
  limit: number,
  cand: NearbyHeapEntry,
): void {
  if (heap.length < limit) {
    heap.push(cand);
    siftUpNearby(heap, heap.length - 1);
    return;
  }
  const worst = heap[0];
  if (worst !== undefined && isWorseNearby(worst, cand)) {
    heap[0] = cand;
    siftDownNearby(heap, 0);
  }
}

function parseGeoRowidValue(val: unknown): number | bigint | string | undefined {
  if (typeof val === "bigint") return val;
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && /^-?\d+$/.test(val)) return val;
  return undefined;
}

function buildGeoRowidProj(ridCol: string): string {
  return `CASE WHEN typeof(${ridCol}) = 'integer' AND (${ridCol} > 9007199254740991 OR ${ridCol} < -9007199254740991) THEN CAST(${ridCol} AS TEXT) ELSE ${ridCol} END AS __mcp_geo_rowid__`;
}

export interface BoundedGeoNearbyInput {
  adapter: SqliteAdapter;
  target: ResolvedGeoTarget;
  ridCol: string;
  whereBody: string;
  baseParams: unknown[];
  centerLat: number;
  centerLon: number;
  radius: number;
  unit: "km" | "miles" | "meters";
  limit: number;
}

async function scanNextNearbyChunk(
  input: BoundedGeoNearbyInput,
  rowidProj: string,
  heap: NearbyHeapEntry[],
  cursor: GeoNearbyScanCursor,
): Promise<boolean> {
  const { adapter, target, ridCol, whereBody, baseParams, centerLat, centerLon, radius, unit, limit } = input;
  let supported = true;
  await runAsyncChunkLoop(async (): Promise<boolean> => {
    let chunkSql: string;
    let chunkParams: unknown[];
    if (cursor.lastRowid !== undefined) {
      const isStrOrBig = typeof cursor.lastRowid === "bigint" || typeof cursor.lastRowid === "string";
      const cmp = isStrOrBig ? `${ridCol} > CAST(? AS INTEGER)` : `${ridCol} > ?`;
      chunkSql = `SELECT ${rowidProj}, ${target.safeLatCol} AS __mcp_geo_lat__, ${target.safeLonCol} AS __mcp_geo_lon__ FROM ${target.safeTable} WHERE ${whereBody} AND ${cmp} ORDER BY ${ridCol} ASC LIMIT ${String(GEO_NEARBY_CHUNK_SIZE)}`;
      chunkParams = [...baseParams, isStrOrBig ? String(cursor.lastRowid) : cursor.lastRowid];
    } else {
      chunkSql = `SELECT ${rowidProj}, ${target.safeLatCol} AS __mcp_geo_lat__, ${target.safeLonCol} AS __mcp_geo_lon__ FROM ${target.safeTable} WHERE ${whereBody} ORDER BY ${ridCol} ASC LIMIT ${String(GEO_NEARBY_CHUNK_SIZE)}`;
      chunkParams = baseParams;
    }

    let rows: Record<string, unknown>[];
    try {
      const res = await adapter.executeReadQuery(chunkSql, chunkParams);
      rows = res.rows ?? [];
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message.toLowerCase() : "";
      if (cursor.lastRowid === undefined && (msg.includes("no such column") || msg.includes("not found"))) {
        supported = false;
        return false;
      }
      throw err;
    }

    for (const row of rows) {
      const rowid = parseGeoRowidValue(row["__mcp_geo_rowid__"]);
      if (rowid === undefined) {
        supported = false;
        return false;
      }
      const lat = parseCoordinateValue(row["__mcp_geo_lat__"], -90, 90);
      const lon = parseCoordinateValue(row["__mcp_geo_lon__"], -180, 180);
      if (lat !== null && lon !== null) {
        const distance = haversineDistance(centerLat, centerLon, lat, lon, unit);
        if (distance <= radius) {
          pushBoundedNearbyCandidate(heap, limit, {
            rowid,
            dist: Math.round(distance * 1000) / 1000,
            seq: cursor.seq,
          });
        }
      }
      cursor.seq++;
    }

    if (rows.length < GEO_NEARBY_CHUNK_SIZE) return false;
    const lastRowid = parseGeoRowidValue(rows[rows.length - 1]?.["__mcp_geo_rowid__"]);
    if (lastRowid === undefined) {
      supported = false;
      return false;
    }
    cursor.lastRowid = lastRowid;
    return true;
  });
  return supported;
}

function finalizeHydratedNearbyRows(
  sortedCands: NearbyHeapEntry[],
  byRowid: Map<string, Record<string, unknown>>,
  target: ResolvedGeoTarget,
): Record<string, unknown>[] {
  let actualLatKey = target.actualLatKey;
  let actualLonKey = target.actualLonKey;
  if ((target.stripLat || target.stripLon) && sortedCands.length > 0) {
    const firstRow = byRowid.get(String(sortedCands[0]?.rowid));
    if (firstRow !== undefined) {
      const lowerLat = target.actualLatKey.toLowerCase();
      const lowerLon = target.actualLonKey.toLowerCase();
      for (const k in firstRow) {
        if (!Object.hasOwn(firstRow, k)) continue;
        if (k.toLowerCase() === lowerLat) actualLatKey = k;
        if (k.toLowerCase() === lowerLon) actualLonKey = k;
      }
    }
  }
  const results: Record<string, unknown>[] = [];
  for (const cand of sortedCands) {
    const row = byRowid.get(String(cand.rowid));
    if (!row) continue;
    const projected: Record<string, unknown> = {};
    for (const k in row) {
      if (!Object.hasOwn(row, k) || k === "__mcp_geo_rowid__") continue;
      if (
        (target.stripLat && k === actualLatKey) ||
        (target.stripLon && k === actualLonKey)
      ) {
        continue;
      }
      setSafeOwnProp(projected, k, row[k]);
    }
    projected["distance"] = cand.dist;
    results.push(projected);
  }
  return results;
}

export async function executeGeoNearbyBounded(
  input: BoundedGeoNearbyInput,
): Promise<{ supported: true; results: Record<string, unknown>[] } | { supported: false }> {
  const rowidProj = buildGeoRowidProj(input.ridCol);
  const heap: NearbyHeapEntry[] = [];
  const ok = await scanNextNearbyChunk(input, rowidProj, heap, {
    lastRowid: undefined,
    seq: 0,
  });
  if (!ok) return { supported: false };
  if (heap.length === 0) return { supported: true, results: [] };

  heap.sort((a, b) => (a.dist !== b.dist ? a.dist - b.dist : a.seq - b.seq));
  const rowids = heap.map((c) => c.rowid);
  const batches: (number | bigint | string)[][] = [];
  for (let i = 0; i < rowids.length; i += GEO_HYDRATE_BATCH_SIZE) {
    batches.push(rowids.slice(i, i + GEO_HYDRATE_BATCH_SIZE));
  }
  const hydratedChunks = await Promise.all(
    batches.map(async (batch) => {
      const placeholders = batch
        .map((rid) => (typeof rid === "bigint" || typeof rid === "string" ? "CAST(? AS INTEGER)" : "?"))
        .join(", ");
      const params = batch.map((rid) =>
        typeof rid === "bigint" || typeof rid === "string" ? String(rid) : rid,
      );
      const res = await input.adapter.executeReadQuery(
        `SELECT ${rowidProj}, ${input.target.selectCols} FROM ${input.target.safeTable} WHERE ${input.ridCol} IN (${placeholders})`,
        params,
      );
      return res.rows ?? [];
    }),
  );

  const byRowid = new Map<string, Record<string, unknown>>();
  for (const chunk of hydratedChunks) {
    for (const row of chunk) {
      const rid = parseGeoRowidValue(row["__mcp_geo_rowid__"]);
      if (rid !== undefined) byRowid.set(String(rid), row);
    }
  }
  return {
    supported: true,
    results: finalizeHydratedNearbyRows(heap, byRowid, input.target),
  };
}
