/**
 * Filter & Path Resolution Helpers for `json/diff-preprocess.ts`
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { splitTopLevelCommaPaths } from "../../../../utils/validate-json-path.js";
import { stripLeadingWhereSql } from "./core-direct-guards.js";
import { isSetLike } from "./validate-merge-preprocess.js";

const DIRTY_PARSED_PATHS = Symbol("dirty-parsed-paths");

function defineProp(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function stripLeadingWhereInFilterSlots(
  safe: Record<string, unknown>,
): void {
  if (typeof safe["whereClause"] === "string") {
    defineProp(safe, "whereClause", stripLeadingWhereSql(safe["whereClause"]));
  }
  if (typeof safe["conditions"] === "string") {
    const condStr = safe["conditions"];
    let parsedIsStructured = false;
    try {
      const parsed: unknown = JSON.parse(condStr);
      parsedIsStructured = Array.isArray(parsed) || isRecord(parsed);
    } catch {
      // Non-JSON string in conditions is treated as SQL WHERE clause
    }
    if (!parsedIsStructured && condStr.trim().length > 0) {
      defineProp(safe, "conditions", stripLeadingWhereSql(condStr));
    }
  }
}

function parseJsonArrayPathString(
  trimmed: string,
  isDirtyValue: (val: unknown) => boolean,
): unknown[] | symbol {
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return isDirtyValue(parsed) ? DIRTY_PARSED_PATHS : parsed;
    }
  } catch {
    // Fall through to single-item path
  }
  return [trimmed];
}

function parsePathsInput(
  rawPaths: unknown,
  isDirtyValue: (val: unknown) => boolean,
): unknown {
  let pathsVal: unknown = rawPaths;
  if (isSetLike(pathsVal)) {
    pathsVal = Array.from(pathsVal);
  }
  if (typeof pathsVal !== "string") {
    return pathsVal;
  }
  const trimmed = pathsVal.trim();
  if (trimmed === "") {
    return [];
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return parseJsonArrayPathString(trimmed, isDirtyValue);
  }
  if (trimmed.includes(",")) {
    return splitTopLevelCommaPaths(trimmed).filter((s) => s.length > 0);
  }
  return [trimmed];
}

export function resolveDiffPathsField(
  safe: Record<string, unknown>,
  isDirtyValue: (val: unknown) => boolean,
): boolean {
  if (safe["path1"] !== undefined && safe["path2"] !== undefined) {
    Reflect.deleteProperty(safe, "paths");
    return true;
  }
  if (
    safe["path1"] === undefined &&
    safe["path2"] === undefined &&
    safe["paths"] !== undefined
  ) {
    const parsed = parsePathsInput(safe["paths"], isDirtyValue);
    if (parsed === DIRTY_PARSED_PATHS) {
      return false;
    }
    if (Array.isArray(parsed) && parsed.length === 2) {
      defineProp(safe, "path1", parsed[0]);
      defineProp(safe, "path2", parsed[1]);
      Reflect.deleteProperty(safe, "paths");
    } else {
      defineProp(safe, "paths", parsed);
    }
  }
  return true;
}
