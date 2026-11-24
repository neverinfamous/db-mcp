/**
 * Direct MCP Path & FilterPath Slot Sanitizers for `json/select-query-direct-preprocess.ts`
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { splitTopLevelCommaPaths } from "../../../../utils/validate-json-path.js";
import {
  hasDirtyCoreDirectValue,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import {
  defineDirectProp,
  hasSparseArrayDeep,
  isSafeDirectJsonPayload,
} from "./core-direct-guards.js";

const trimDollarPathItems = (items: readonly unknown[]): unknown[] =>
  items.map((item) =>
    typeof item === "string" && item.trim().startsWith("$")
      ? item.trim()
      : item,
  );

const hasDirtyDirectPathsArray = (
  items: readonly unknown[],
  seen: WeakSet<object>,
): boolean => {
  if (
    hasExtraContainerProperties(items, true) ||
    hasForbiddenCoreOwnKeys(items) ||
    hasSparseArrayDeep(items)
  ) {
    return true;
  }
  return items.some(
    (item) =>
      typeof item === "bigint" || hasDirtyCoreDirectValue(item, seen, false),
  );
};

const parseDirectJsonPathsArray = (
  trimmed: string,
  seen: WeakSet<object>,
): unknown[] | null | undefined => {
  if (!trimmed.endsWith("]")) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      return null;
    }
    const parsedItems: unknown[] = parsed;
    return hasDirtyDirectPathsArray(parsedItems, seen)
      ? null
      : trimDollarPathItems(parsedItems);
  } catch {
    // Malformed bracket string falls through as single path for INVALID_JSON_PATH
    return undefined;
  }
};

export const sanitizeDirectPathsSlot = (
  safe: Record<string, unknown>,
  key: "paths" | "selectPaths",
): boolean => {
  if (!Object.hasOwn(safe, key)) {
    return true;
  }
  const rawPaths = safe[key];
  const seen = new WeakSet([safe]);

  if (typeof rawPaths === "string") {
    const trimmed = rawPaths.trim();
    if (trimmed.length === 0) {
      return false;
    }
    if (trimmed.startsWith("[")) {
      const jsonPaths = parseDirectJsonPathsArray(trimmed, seen);
      if (jsonPaths === null) return false;
      defineDirectProp(safe, key, jsonPaths ?? [trimmed]);
      return true;
    }
    const split = splitTopLevelCommaPaths(trimmed).filter((s) => s.length > 0);
    if (split.length === 0) {
      return false;
    }
    defineDirectProp(safe, key, trimDollarPathItems(split));
    return true;
  }

  if (Array.isArray(rawPaths)) {
    const items: unknown[] = rawPaths;
    if (hasDirtyDirectPathsArray(items, seen)) {
      return false;
    }
    defineDirectProp(safe, key, trimDollarPathItems(items));
    return true;
  }

  if (
    typeof rawPaths === "bigint" ||
    hasDirtyCoreDirectValue(rawPaths, seen, false)
  ) {
    return false;
  }

  return true;
};

export const sanitizeDirectFilterPathsSlot = (
  safe: Record<string, unknown>,
): boolean => {
  if (!Object.hasOwn(safe, "filterPaths")) {
    return true;
  }
  const rawFp = safe["filterPaths"];
  if (
    !isPlainZeroArgObject(rawFp) ||
    !isRecord(rawFp) ||
    hasForbiddenCoreOwnKeys(rawFp) ||
    !isSafeDirectJsonPayload(rawFp, new WeakSet([safe]))
  ) {
    return false;
  }
  const cleanFp: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawFp)) {
    defineDirectProp(cleanFp, k, v);
  }
  defineDirectProp(safe, "filterPaths", cleanFp);
  return true;
};
