/**
 * Where & Condition Normalization Helpers for `performance/anomaly-codemode-preprocess.ts`
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { normalizeConditions } from "../where.js";
import {
  defineCleanAnomalyProp,
  hasJsonForbiddenKeysDeep,
  isAnomalyMapLike,
  isAnomalySetLike,
} from "./anomaly-dirty-guards.js";
import { extractCleanCodeModeMap } from "./anomaly-codemode-dirty-guards.js";

const parseSafeJson = (
  raw: string,
): { ok: true; value: unknown; forbidden: boolean } | { ok: false } => {
  try {
    const value: unknown = JSON.parse(raw);
    return { ok: true, value, forbidden: hasJsonForbiddenKeysDeep(value) };
  } catch {
    return { ok: false };
  }
};

const resolveConditionsStringSlot = (
  normalized: Record<string, unknown>,
  rawConditions: string,
): boolean => {
  const parsedCond = parseSafeJson(rawConditions);
  if (parsedCond.ok) {
    if (parsedCond.forbidden) return false;
    if (Array.isArray(parsedCond.value) || isRecord(parsedCond.value)) {
      return true;
    }
  }
  if (normalized["whereClause"] === undefined) {
    defineCleanAnomalyProp(normalized, "whereClause", rawConditions);
  }
  Reflect.deleteProperty(normalized, "conditions");
  return true;
};

const resolveWhereClauseSlot = (
  normalized: Record<string, unknown>,
  rawWhere: unknown,
): boolean => {
  if (
    Array.isArray(rawWhere) ||
    isAnomalySetLike(rawWhere) ||
    isAnomalyMapLike(rawWhere) ||
    isRecord(rawWhere)
  ) {
    if (normalized["conditions"] === undefined) {
      defineCleanAnomalyProp(normalized, "conditions", rawWhere);
    }
    Reflect.deleteProperty(normalized, "whereClause");
    return true;
  }
  if (typeof rawWhere !== "string" || normalized["conditions"] !== undefined) {
    return true;
  }
  const trimmedWhere = rawWhere.trim();
  if (
    !(trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) &&
    !(trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))
  ) {
    return true;
  }
  const parsedWhere = parseSafeJson(trimmedWhere);
  if (!parsedWhere.ok) return true;
  if (parsedWhere.forbidden) return false;
  if (Array.isArray(parsedWhere.value) || isRecord(parsedWhere.value)) {
    defineCleanAnomalyProp(normalized, "conditions", parsedWhere.value);
    Reflect.deleteProperty(normalized, "whereClause");
  }
  return true;
};

export const unwrapCodeModeWhereSlots = (
  normalized: Record<string, unknown>,
): boolean => {
  for (const condAlias of ["condition", "filter"] as const) {
    if (!Object.hasOwn(normalized, condAlias)) continue;
    if (normalized["conditions"] === undefined) {
      defineCleanAnomalyProp(normalized, "conditions", normalized[condAlias]);
    }
    Reflect.deleteProperty(normalized, condAlias);
  }
  const whereAlias = normalized["where"] ?? normalized["where_clause"];
  if (normalized["whereClause"] === undefined && whereAlias !== undefined) {
    defineCleanAnomalyProp(normalized, "whereClause", whereAlias);
  }
  Reflect.deleteProperty(normalized, "where");
  Reflect.deleteProperty(normalized, "where_clause");

  if (typeof normalized["conditions"] === "string") {
    if (!resolveConditionsStringSlot(normalized, normalized["conditions"])) {
      return false;
    }
  } else if (normalized["whereClause"] !== undefined) {
    if (!resolveWhereClauseSlot(normalized, normalized["whereClause"])) {
      return false;
    }
  }

  if (normalized["conditions"] !== undefined) {
    if (isAnomalyMapLike(normalized["conditions"])) {
      const mapObj = extractCleanCodeModeMap(normalized["conditions"]);
      if (mapObj === null) {
        return false;
      }
      defineCleanAnomalyProp(
        normalized,
        "conditions",
        normalizeConditions(mapObj),
      );
    } else {
      defineCleanAnomalyProp(
        normalized,
        "conditions",
        normalizeConditions(normalized["conditions"]),
      );
    }
  }
  return true;
};
