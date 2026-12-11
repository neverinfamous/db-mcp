/**
 * Code Mode Diff Endpoint Normalizer
 *
 * Cycle-free companion helper for normalizing `sqlite_schema_diff` Code Mode
 * `baseline` and `target` inputs (`"current"`, JSON strings, `Set`/`Map`,
 * `describeTable` / `listTables` / `getIndexes` / `listTriggers` wrappers).
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { setSafeOwnProp } from "../../../sqlite-helpers.js";
import {
  isMapLike,
  isSetLike,
  mapLikeToRecord,
} from "../schema-container-guards.js";

const unwrapDiffEndpointRoot = (val: unknown): unknown => {
  let resolved = val;
  if (isSetLike(resolved)) {
    resolved = Array.from(resolved);
  }
  if (Array.isArray(resolved) && resolved.length === 1) {
    const first: unknown = resolved[0];
    if (typeof first === "string") {
      const u = first.trim().replace(/^["'`]|["'`]$/g, "").trim();
      if (u.toLowerCase() === "current") return "current";
    }
  }
  if (typeof resolved === "string") {
    const trimmed = resolved.trim();
    const unquoted = trimmed.replace(/^["'`]|["'`]$/g, "").trim();
    if (unquoted.toLowerCase() === "current") return "current";
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        resolved = parsed;
      } catch {
        return val;
      }
    }
  }
  if (isMapLike(resolved)) {
    resolved = mapLikeToRecord(resolved);
  }
  return resolved;
};

const filterSnapshotTablesAndIndexes = (obj: Record<string, unknown>): void => {
  if (Array.isArray(obj["tables"])) {
    const rawTables = obj["tables"];
    const hasListTableItems = rawTables.some(
      (t) =>
        typeof t === "object" &&
        t !== null &&
        typeof Reflect.get(t, "type") === "string",
    );
    if (hasListTableItems) {
      obj["tables"] = rawTables.filter((t) => {
        if (typeof t === "object" && t !== null) {
          const tType: unknown = Reflect.get(t, "type");
          if (typeof tType === "string" && tType.toLowerCase() === "view") {
            return false;
          }
        }
        return true;
      });
    }
  }
  if (Array.isArray(obj["indexes"])) {
    const rawIndexes = obj["indexes"];
    const isGetIndexesResult =
      typeof obj["success"] === "boolean" ||
      rawIndexes.some(
        (idx) =>
          typeof idx === "object" &&
          idx !== null &&
          (typeof Reflect.get(idx, "partial") === "boolean" ||
            Array.isArray(Reflect.get(idx, "columns")) ||
            typeof Reflect.get(idx, "tableName") === "string"),
      );
    if (isGetIndexesResult) {
      obj["indexes"] = rawIndexes.filter((idx) => {
        if (typeof idx === "object" && idx !== null) {
          const idxName: unknown = Reflect.get(idx, "name");
          if (typeof idxName === "string") {
            const lower = idxName.toLowerCase();
            if (lower.startsWith("sqlite_") || lower.startsWith("_mcp_")) {
              return false;
            }
          }
        }
        return true;
      });
    }
  }
};

const normalizeSnapshotEndpointObject = (
  resolved: Record<string, unknown>,
): Record<string, unknown> => {
  const obj: Record<string, unknown> = { ...resolved };
  for (const secKey of ["tables", "views", "indexes", "triggers"] as const) {
    if (obj[secKey] === null) {
      Reflect.deleteProperty(obj, secKey);
    } else if (isSetLike(obj[secKey])) {
      obj[secKey] = Array.from(obj[secKey]);
    }
  }
  if (
    obj["tables"] === undefined &&
    obj["views"] === undefined &&
    obj["indexes"] === undefined &&
    obj["triggers"] === undefined &&
    Array.isArray(obj["columns"]) &&
    (typeof obj["name"] === "string" ||
      typeof obj["table"] === "string" ||
      typeof obj["tableName"] === "string")
  ) {
    return { tables: [obj] };
  }
  filterSnapshotTablesAndIndexes(obj);
  const hasSnapshotSection =
    Array.isArray(obj["tables"]) ||
    Array.isArray(obj["views"]) ||
    Array.isArray(obj["indexes"]) ||
    Array.isArray(obj["triggers"]);
  if (hasSnapshotSection) {
    const out: Record<string, unknown> = {};
    for (const k in obj) {
      if (!Object.hasOwn(obj, k)) continue;
      const v = obj[k];
      if (
        (k === "success" && typeof v === "boolean") ||
        (k === "count" && typeof v === "number") ||
        (k === "viewCount" && typeof v === "number") ||
        (k === "totalCount" && typeof v === "number") ||
        (k === "stats" && typeof v === "object") ||
        (k === "generatedAt" && typeof v === "string")
      ) {
        continue;
      }
      setSafeOwnProp(out, k, v);
    }
    return out;
  }
  return obj;
};

/** Code Mode normalizer for `sqlite_schema_diff` `baseline` / `target` endpoints. */
export const normalizeDiffEndpoint = (val: unknown): unknown => {
  const resolved = unwrapDiffEndpointRoot(val);
  if (resolved === "current" || resolved === val && typeof val === "string") {
    return resolved;
  }
  if (resolved !== null && resolved !== undefined && typeof resolved === "object") {
    if ("snapshot" in resolved) {
      const inner: unknown = Reflect.get(resolved, "snapshot");
      return inner !== undefined && inner !== null
        ? normalizeDiffEndpoint(inner)
        : inner;
    }
    if (Array.isArray(resolved)) {
      if (resolved.length === 0) return {};
      return normalizeDiffEndpoint({ tables: resolved });
    }
    if (
      Object.prototype.toString.call(resolved) !== "[object Object]" ||
      !isRecord(resolved)
    ) {
      return { __invalidDiffEndpoint: true };
    }
    const normalized = normalizeSnapshotEndpointObject(resolved);
    if (
      Array.isArray(normalized["tables"]) ||
      Array.isArray(normalized["views"]) ||
      Array.isArray(normalized["indexes"]) ||
      Array.isArray(normalized["triggers"])
    ) {
      return normalized;
    }
  }
  return resolved;
};
