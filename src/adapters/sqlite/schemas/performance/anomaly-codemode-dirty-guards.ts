/**
 * Code Mode Dirty-Input & Container Guards for `sqlite_detect_query_anomalies`
 *
 * Cycle-free companion module (imports only `utils/` and `anomaly-dirty-guards.js`).
 * Validates Code Mode payloads against cycles (`WeakSet`), dirty containers,
 * sparse arrays, spoofed Map/Set tags, invalid Map keys, forbidden own keys,
 * and non-plain objects.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  CONDITION_SLOT_KEYS,
  FORBIDDEN_ANOMALY_OWN_KEYS,
  defineCleanAnomalyProp,
  hasForbiddenAnomalyOwnKeys,
  isAnomalyMapLike,
  isAnomalySetLike,
  isByteViewOrBuffer,
  isDataViewOrBuffer,
  isDateVal,
} from "./anomaly-dirty-guards.js";

const CODE_MODE_CONDITION_KEYS = new Set<string>([
  ...CONDITION_SLOT_KEYS,
  "whereClause",
  "where_clause",
]);

/** Extract a clean plain object from a Map after validating keys and container properties. */
export const extractCleanCodeModeMap = (
  mapVal: object & Iterable<[unknown, unknown]>,
): Record<string, unknown> | null => {
  if (
    hasExtraContainerProperties(mapVal, false) ||
    hasForbiddenAnomalyOwnKeys(mapVal)
  ) {
    return null;
  }
  const clean: Record<string, unknown> = {};
  for (const entry of mapVal) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      return null;
    }
    const rawKey: unknown = entry[0];
    const entryVal: unknown = entry[1];
    if (
      typeof rawKey !== "string" ||
      FORBIDDEN_ANOMALY_OWN_KEYS.has(rawKey)
    ) {
      return null;
    }
    defineCleanAnomalyProp(clean, rawKey, entryVal);
  }
  return clean;
};

const hasDirtyCodeModeSetValue = (
  val: object & Iterable<unknown>,
  seen: WeakSet<object>,
  allowConditionObjects: boolean,
): boolean => {
  if (hasExtraContainerProperties(val, false)) {
    return true;
  }
  seen.add(val);
  for (const item of val) {
    if (hasDirtyCodeModeValue(item, seen, allowConditionObjects)) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const hasDirtyCodeModeMapValue = (
  val: object & Iterable<[unknown, unknown]>,
  seen: WeakSet<object>,
  allowConditionObjects: boolean,
): boolean => {
  if (!allowConditionObjects || hasExtraContainerProperties(val, false)) {
    return true;
  }
  seen.add(val);
  for (const entry of val) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      seen.delete(val);
      return true;
    }
    const mk: unknown = entry[0];
    const mv: unknown = entry[1];
    if (
      (typeof mk !== "string" && typeof mk !== "number") ||
      (typeof mk === "string" && FORBIDDEN_ANOMALY_OWN_KEYS.has(mk)) ||
      hasDirtyCodeModeValue(mv, seen, true)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const hasDirtyCodeModeValue = (
  val: unknown,
  seen: WeakSet<object>,
  allowConditionObjects: boolean,
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val !== "object") {
    return (
      typeof val === "symbol" ||
      typeof val === "function" ||
      (typeof val === "number" && !Number.isFinite(val))
    );
  }
  if (seen.has(val) || hasForbiddenAnomalyOwnKeys(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    for (let i = 0; i < val.length; i++) {
      if (
        !Object.hasOwn(val, String(i)) ||
        hasDirtyCodeModeValue(val[i], seen, allowConditionObjects)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isAnomalySetLike(val)) {
    return hasDirtyCodeModeSetValue(val, seen, allowConditionObjects);
  }
  if (isAnomalyMapLike(val)) {
    return hasDirtyCodeModeMapValue(val, seen, allowConditionObjects);
  }
  if (allowConditionObjects) {
    if (isDateVal(val)) {
      return Object.keys(val).length > 0 || Number.isNaN(val.getTime());
    }
    if (isByteViewOrBuffer(val)) {
      return hasExtraContainerProperties(val, true);
    }
    if (isDataViewOrBuffer(val)) {
      return hasExtraContainerProperties(val, false);
    }
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (
      FORBIDDEN_ANOMALY_OWN_KEYS.has(k) ||
      hasDirtyCodeModeValue(val[k], seen, allowConditionObjects)
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const hasDirtyCodeModeRootMap = (
  val: object & Iterable<[unknown, unknown]>,
  seen: WeakSet<object>,
): boolean => {
  if (hasExtraContainerProperties(val, false)) {
    return true;
  }
  seen.add(val);
  for (const entry of val) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      seen.delete(val);
      return true;
    }
    const mk: unknown = entry[0];
    const mv: unknown = entry[1];
    if (
      typeof mk !== "string" ||
      FORBIDDEN_ANOMALY_OWN_KEYS.has(mk) ||
      hasDirtyCodeModeValue(mv, seen, CODE_MODE_CONDITION_KEYS.has(mk))
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};

const hasDirtyCodeModeRootSequence = (
  items: Iterable<unknown>,
  container: object,
  seen: WeakSet<object>,
): boolean => {
  seen.add(container);
  for (const item of items) {
    const dirty =
      isPlainZeroArgObject(item) || isAnomalyMapLike(item)
        ? hasDirtyCodeModeRoot(item, seen)
        : hasDirtyCodeModeValue(item, seen, false);
    if (dirty) {
      seen.delete(container);
      return true;
    }
  }
  seen.delete(container);
  return false;
};

/** Reject cycles, dirty containers, forbidden own keys, and non-plain objects at Code Mode root. */
export const hasDirtyCodeModeRoot = (
  val: unknown,
  seen: WeakSet<object>,
): boolean => {
  if (val === undefined || val === null) {
    return false;
  }
  if (typeof val !== "object" || seen.has(val) || hasForbiddenAnomalyOwnKeys(val)) {
    return true;
  }
  if (isAnomalyMapLike(val)) {
    return hasDirtyCodeModeRootMap(val, seen);
  }
  if (isAnomalySetLike(val)) {
    return (
      hasExtraContainerProperties(val, false) ||
      hasDirtyCodeModeRootSequence(val, val, seen)
    );
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    for (let i = 0; i < val.length; i++) {
      if (!Object.hasOwn(val, String(i))) {
        return true;
      }
    }
    return hasDirtyCodeModeRootSequence(val, val, seen);
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return true;
  }
  seen.add(val);
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (
      FORBIDDEN_ANOMALY_OWN_KEYS.has(k) ||
      hasDirtyCodeModeValue(val[k], seen, CODE_MODE_CONDITION_KEYS.has(k))
    ) {
      seen.delete(val);
      return true;
    }
  }
  seen.delete(val);
  return false;
};
