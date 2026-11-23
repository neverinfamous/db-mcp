/**
 * WAL Management Tool Helpers
 *
 * Isolates Code Mode attached-DB checkpoint fallback and resource-error
 * enrichment so `wal.ts` remains concise and strictly hardened.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ErrorResponse } from "../../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { hasDirtyAdminValue } from "../../schemas/admin/admin-input-guards.js";
import {
  copySafePlainRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  unwrapAdminScalarItem,
} from "../../schemas/admin/backup-analyze-preprocess.js";
import { extractSafeAdminRecord } from "../../schemas/admin/reindex-wal-preprocess.js";
import { getAttachedDatabaseNames } from "./helpers.js";

const VALID_CHECKPOINT_MODES = new Set([
  "PASSIVE",
  "FULL",
  "RESTART",
  "TRUNCATE",
]);

const SCHEMA_KEYS = ["schema", "database", "db", "alias"] as const;
const MODE_KEYS = ["checkpointMode", "checkpoint_mode", "mode"] as const;

const unwrapSingleCleanStr = (v: unknown): string | undefined => {
  const item = unwrapAdminScalarItem(v);
  return typeof item === "string" && item.trim() !== "" ? item : undefined;
};

const hasExplicitSchemaParam = (obj: Record<string, unknown>): boolean =>
  SCHEMA_KEYS.some(
    (k) => Object.hasOwn(obj, k) && obj[k] !== undefined && obj[k] !== null,
  );

const isCheckpointActionRecord = (obj: Record<string, unknown>): boolean => {
  const rawAction =
    (Object.hasOwn(obj, "action")
      ? unwrapSingleCleanStr(obj["action"])
      : undefined) ??
    (Object.hasOwn(obj, "operation")
      ? unwrapSingleCleanStr(obj["operation"])
      : undefined);
  return (
    rawAction !== undefined &&
    unquoteIdentifier(rawAction.trim()).trim().toLowerCase() === "checkpoint"
  );
};

const extractUniformModeCandidate = (
  obj: Record<string, unknown>,
): string | undefined => {
  const candidates: string[] = [];
  for (const key of MODE_KEYS) {
    if (!Object.hasOwn(obj, key)) continue;
    const val = obj[key];
    if (val === undefined || val === null) continue;
    const unwrapped = unwrapAdminScalarItem(val);
    if (typeof unwrapped !== "string") {
      return undefined;
    }
    // Skip only literal blank string siblings (`""` / `"  "`), never `'""'` or `[undefined]`
    if (unwrapped.trim() === "") {
      continue;
    }
    const clean = unquoteIdentifier(unwrapped.trim()).trim();
    if (clean === "") {
      return undefined;
    }
    candidates.push(clean);
  }
  if (candidates.length === 0) return undefined;
  const first = candidates[0];
  if (first === undefined) return undefined;
  const firstLower = first.toLowerCase();
  if (candidates.some((c) => c.toLowerCase() !== firstLower)) {
    return undefined;
  }
  return VALID_CHECKPOINT_MODES.has(first.toUpperCase()) ? undefined : first;
};

const extractCandidateWalRecord = (
  params: unknown,
): Record<string, unknown> | undefined => {
  if (isMapValue(params) || isRecord(params)) {
    const rec = extractSafeAdminRecord(params);
    return rec === INVALID_ADMIN_INPUT ? undefined : rec;
  }
  if (isSetValue(params) || isUnknownArray(params)) {
    const isArr = isUnknownArray(params);
    if (hasExtraContainerProperties(params, isArr)) return undefined;
    const items = isArr ? params : Array.from(params);
    if (items.length === 1 && isPlainZeroArgObject(items[0])) {
      const rec = extractSafeAdminRecord(items[0]);
      return rec === INVALID_ADMIN_INPUT ? undefined : rec;
    }
    if (
      items.length === 2 &&
      typeof items[0] === "string" &&
      typeof items[1] === "string"
    ) {
      return { action: items[0], checkpointMode: items[1] };
    }
  }
  return undefined;
};

/**
 * Safely rewrite Code Mode `wal("checkpoint", "<attached_db>")` or
 * `{ action: "checkpoint", mode: "<attached_db>" }` when no explicit schema
 * or conflicting/invalid sentinel field is present.
 */
export async function resolveCodeModeWalInput(
  adapter: SqliteAdapter,
  params: unknown,
): Promise<unknown> {
  if (hasDirtyAdminValue(params, new WeakSet(), true)) {
    return params;
  }
  const safeInput = isMapValue(params)
    ? extractSafeAdminRecord(params)
    : params;
  if (safeInput === INVALID_ADMIN_INPUT) {
    return params;
  }
  const candidate = extractCandidateWalRecord(safeInput);
  if (
    candidate === undefined ||
    !isCheckpointActionRecord(candidate) ||
    hasExplicitSchemaParam(candidate)
  ) {
    return safeInput;
  }
  const modeCandidate = extractUniformModeCandidate(candidate);
  if (modeCandidate === undefined) {
    return safeInput;
  }
  const dbNames = await getAttachedDatabaseNames(adapter);
  const matchedDb = dbNames.find(
    (n) => n.toLowerCase() === modeCandidate.toLowerCase(),
  );
  if (matchedDb === undefined) {
    return safeInput;
  }
  const clone = copySafePlainRecord(candidate);
  if (!isRecord(clone)) {
    return safeInput;
  }
  for (const modeKey of MODE_KEYS) {
    if (Object.hasOwn(clone, modeKey)) {
      Reflect.deleteProperty(clone, modeKey);
    }
  }
  Object.defineProperty(clone, "schema", {
    value: matchedDb,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  return clone;
}

/** Enrich WAL resource errors with normalized database `resourceName`. */
export function enrichWalResourceError(
  response: ErrorResponse,
  params: unknown,
  resolvedSchema: string | undefined,
): void {
  if (response.category !== "resource") {
    return;
  }
  const pickNonEmptyStr = (obj: object, key: string): string | undefined => {
    if (!(key in obj)) return undefined;
    const v: unknown = Reflect.get(obj, key);
    return typeof v === "string" && v.trim() !== "" ? v : undefined;
  };
  const rawSchema =
    resolvedSchema ??
    (isRecord(params)
      ? pickNonEmptyStr(params, "schema") ??
        pickNonEmptyStr(params, "database") ??
        pickNonEmptyStr(params, "db") ??
        pickNonEmptyStr(params, "alias")
      : undefined);
  if (rawSchema !== undefined) {
    const clean = unquoteIdentifier(rawSchema).trim();
    if (clean !== "") {
      response.details = { ...response.details, resourceName: clean };
    }
  } else if (response.details?.["resourceName"] === "unknown") {
    response.details = { ...response.details, resourceName: "main" };
  }
}
