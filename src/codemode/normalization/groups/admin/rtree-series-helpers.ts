/**
 * Code Mode Single-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.createRtreeTable` (`createRtree`, `rtreeTable`, `rtree`) and
 * `admin.createSeriesTable` (`createSeries`, `seriesTable`)
 */

import { hasForbiddenAdminOwnKeys } from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import { unwrapRtreeOrSeriesSequence } from "../../../../adapters/sqlite/schemas/virtual/rtree-series-container.js";
import {
  isDirtyOrNonPlainItem,
  isSparseArray,
  normalizeRtreeOrSeriesObjectKeyOrder,
  RTREE_STRING_CAMEL_KEYS,
  SERIES_STRING_CAMEL_KEYS,
} from "../../../../adapters/sqlite/schemas/virtual/rtree-series-object-helpers.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import {
  isDirtyMap,
  isMapObj,
  isSetObj,
  mapToSafePlainObject,
} from "./integrity-optimize-shared.js";

const CREATE_RTREE_METHODS = new Set([
  "createRtreeTable",
  "createRtree",
  "rtreeTable",
  "rtree",
  "admin.createRtreeTable",
  "admin.createRtree",
  "admin.rtreeTable",
  "admin.rtree",
]);

const CREATE_SERIES_METHODS = new Set([
  "createSeriesTable",
  "createSeries",
  "seriesTable",
  "admin.createSeriesTable",
  "admin.createSeries",
  "admin.seriesTable",
]);

/** True when targeting Code Mode `admin.createRtreeTable` or its aliases. */
export function isAdminCreateRtreeMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    CREATE_RTREE_METHODS.has(methodName) ||
    (scopedKey !== undefined && CREATE_RTREE_METHODS.has(scopedKey))
  );
}

/** True when targeting Code Mode `admin.createSeriesTable` or its aliases. */
export function isAdminCreateSeriesMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    CREATE_SERIES_METHODS.has(methodName) ||
    (scopedKey !== undefined && CREATE_SERIES_METHODS.has(scopedKey))
  );
}

const normalizeSingleRtreeSeriesArg = (
  arg: unknown,
  mode: "rtree" | "series",
): unknown => {
  const stringCamelKeys =
    mode === "rtree" ? RTREE_STRING_CAMEL_KEYS : SERIES_STRING_CAMEL_KEYS;
  if (arg === undefined) return undefined;
  if (arg === null || typeof arg === "symbol" || typeof arg === "function") {
    return arg;
  }
  if (typeof arg !== "object") {
    return { tableName: arg };
  }
  if (Array.isArray(arg)) {
    if (
      hasExtraContainerProperties(arg, true) ||
      isSparseArray(arg) ||
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { tableName: arg };
    }
    if (arg.length === 0) return {};
    if (arg.length === 1) {
      return arg[0] === undefined || arg[0] === null
        ? arg
        : normalizeSingleRtreeSeriesArg(arg[0], mode);
    }
    return normalizeRtreeSeriesArgs(arg, mode);
  }
  if (isSetObj(arg)) {
    if (hasExtraContainerProperties(arg, false) || hasForbiddenAdminOwnKeys(arg)) {
      return { tableName: arg };
    }
    const items = Array.from(arg);
    if (items.length === 0) return {};
    if (items.length === 1) {
      return items[0] === undefined || items[0] === null
        ? arg
        : normalizeSingleRtreeSeriesArg(items[0], mode);
    }
    return normalizeRtreeSeriesArgs(items, mode);
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg)) return arg;
    const plain = mapToSafePlainObject(arg);
    return isDirtyOrNonPlainItem(plain)
      ? arg
      : normalizeRtreeOrSeriesObjectKeyOrder(plain, stringCamelKeys);
  }
  if (isDirtyOrNonPlainItem(arg) || !isPlainZeroArgObject(arg)) {
    return arg;
  }
  return normalizeRtreeOrSeriesObjectKeyOrder(arg, stringCamelKeys);
};

const normalizeRtreeSeriesArgs = (
  rawArgs: readonly unknown[],
  mode: "rtree" | "series",
): Record<string, unknown> => {
  const stringCamelKeys =
    mode === "rtree" ? RTREE_STRING_CAMEL_KEYS : SERIES_STRING_CAMEL_KEYS;
  const res = unwrapRtreeOrSeriesSequence(rawArgs, mode, stringCamelKeys, true);
  if (typeof res === "symbol") {
    throw new ValidationError(
      `Invalid ${mode === "rtree" ? "R-Tree" : "series"} arguments`,
    );
  }
  return res;
};

/** Normalize single-argument Code Mode `admin.createRtreeTable` calls cleanly without dropping conflicts or dirty payloads. */
export function normalizeAdminCreateRtreeSingleArg(arg: unknown): unknown {
  return normalizeSingleRtreeSeriesArg(arg, "rtree");
}

/** Normalize single-argument Code Mode `admin.createSeriesTable` calls cleanly without dropping conflicts or dirty payloads. */
export function normalizeAdminCreateSeriesSingleArg(arg: unknown): unknown {
  return normalizeSingleRtreeSeriesArg(arg, "series");
}

/** Normalize multi-argument Code Mode `admin.createRtreeTable` positional and options arguments. */
export function normalizeAdminCreateRtreeArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  return normalizeRtreeSeriesArgs(rawArgs, "rtree");
}

/** Normalize multi-argument Code Mode `admin.createSeriesTable` positional and options arguments. */
export function normalizeAdminCreateSeriesArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  return normalizeRtreeSeriesArgs(rawArgs, "series");
}
