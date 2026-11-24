/**
 * Container-Dirty & Inspect Condition Helpers for `json/validate-extract-preprocess.ts`
 */

import { resolveConditionsPolymorphism } from "../../../../utils/conditions-polymorphism.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isMapLike,
  isSetLike,
  mapLikeToStringKeyedRecord,
} from "../schema-container-guards.js";
import { stripLeadingWhereSql } from "./core-direct-guards.js";

export function hasDirtyContainer(
  val: unknown,
  seen = new WeakSet(),
): boolean {
  if (typeof val !== "object" || val === null) return false;
  if (seen.has(val)) return true;
  if (Object.getOwnPropertySymbols(val).length > 0) return true;
  if (Array.isArray(val)) {
    const len = val.length;
    for (const key of Object.keys(val)) {
      if (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= len) return true;
    }
    seen.add(val);
    const bad = val.some((item) => hasDirtyContainer(item, seen));
    seen.delete(val);
    return bad;
  }
  if (isSetLike(val)) {
    if (Object.keys(val).length > 0) return true;
    seen.add(val);
    for (const item of val) {
      if (hasDirtyContainer(item, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isMapLike(val)) {
    if (Object.keys(val).length > 0) return true;
    seen.add(val);
    for (const [k, v] of val) {
      if (hasDirtyContainer(k, seen) || hasDirtyContainer(v, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
  }
  return false;
}

export function normalizeCleanMapCondition(val: unknown): unknown {
  if (isMapLike(val)) {
    return mapLikeToStringKeyedRecord(val) ?? val;
  }
  return val;
}

export function normalizeInspectConditionField(
  working: Record<string, unknown>,
  condKey: string,
  isCodeMode: boolean,
): void {
  if (!Object.hasOwn(working, condKey)) {
    return;
  }
  const condVal = working[condKey];
  if (condVal === undefined || hasDirtyContainer(condVal)) {
    return;
  }
  const unwrappedMapCond: unknown = Array.isArray(condVal)
    ? condVal.map((item: unknown): unknown =>
        isCodeMode ? normalizeCleanMapCondition(item) : item,
      )
    : isCodeMode
      ? normalizeCleanMapCondition(condVal)
      : condVal;
  const normalized = resolveConditionsPolymorphism({
    conditions: unwrappedMapCond,
  });
  if (!isRecord(normalized)) {
    return;
  }
  if (Object.hasOwn(normalized, "conditions")) {
    working[condKey] = normalized["conditions"];
    return;
  }
  if (typeof normalized["whereClause"] !== "string") {
    return;
  }
  const condWhere = stripLeadingWhereSql(normalized["whereClause"]);
  if (condWhere.trim().length === 0) {
    working[condKey] = condWhere;
    return;
  }
  Reflect.deleteProperty(working, condKey);
  const rawExisting =
    working["whereClause"] ?? working["where"] ?? working["where_clause"];
  if (typeof rawExisting === "string") {
    const cleanExisting = stripLeadingWhereSql(rawExisting);
    Reflect.deleteProperty(working, "where");
    Reflect.deleteProperty(working, "where_clause");
    working["whereClause"] =
      cleanExisting.trim().length === 0
        ? cleanExisting
        : `(${cleanExisting}) AND (${condWhere})`;
  } else if (rawExisting === undefined || rawExisting === null) {
    working["whereClause"] = condWhere;
  }
}
