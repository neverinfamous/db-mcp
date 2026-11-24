import { isRecord } from "../../../../utils/type-guards.js";
import {
  isMapInstance,
  isSetInstance,
  mapToCleanRecord,
} from "./regex-codemode-helpers.js";

/** Expand condition object maps `{ id: 1 }` and single-entry arrays into canonical items. */
export function expandCodeModeConditionRecord(
  record: Record<string, unknown>,
): Record<string, unknown>[] {
  return Object.entries(record).map(([column, value]) => {
    const normalizedVal = isSetInstance(value) ? Array.from(value) : value;
    return {
      column,
      operator:
        normalizedVal === null
          ? "IS"
          : Array.isArray(normalizedVal)
            ? "IN"
            : "=",
      value: normalizedVal,
    };
  });
}

function tryParseSplitConcatWhereJson(
  wc: string,
): unknown[] | Record<string, unknown> | undefined {
  const trimmedWhere = wc.trim();
  const looksJson =
    (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
    (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"));
  if (!looksJson) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmedWhere);
    if (Array.isArray(parsed) || isRecord(parsed)) {
      return parsed;
    }
  } catch {
    /* leave as SQL whereClause */
  }
  return undefined;
}

/** Normalize Code Mode `conditions` / `whereClause` polymorphism. */
export function normalizeCodeModeSplitConcatWhere(
  normalized: Record<string, unknown>,
): void {
  if (typeof normalized["conditions"] === "string") {
    const trimmed = normalized["conditions"].trim();
    if (trimmed !== "") {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed) || isRecord(parsed)) {
          normalized["conditions"] = parsed;
        } else {
          normalized["whereClause"] = normalized["conditions"];
          Reflect.deleteProperty(normalized, "conditions");
        }
      } catch {
        normalized["whereClause"] = normalized["conditions"];
        Reflect.deleteProperty(normalized, "conditions");
      }
    }
  } else if (normalized["whereClause"] !== undefined) {
    const wc = normalized["whereClause"];
    if (
      Array.isArray(wc) ||
      isRecord(wc) ||
      isSetInstance(wc) ||
      isMapInstance(wc)
    ) {
      normalized["conditions"] = wc;
      Reflect.deleteProperty(normalized, "whereClause");
    } else if (typeof wc === "string" && normalized["conditions"] === undefined) {
      const parsed = tryParseSplitConcatWhereJson(wc);
      if (parsed !== undefined) {
        normalized["conditions"] = parsed;
        Reflect.deleteProperty(normalized, "whereClause");
      }
    }
  }

  if (isSetInstance(normalized["conditions"])) {
    normalized["conditions"] = Array.from(normalized["conditions"]);
  }
  if (isMapInstance(normalized["conditions"])) {
    normalized["conditions"] = mapToCleanRecord(normalized["conditions"]);
  }

  if (isRecord(normalized["conditions"])) {
    const cond = normalized["conditions"];
    normalized["conditions"] =
      ("column" in cond || "field" in cond || "col" in cond) &&
      ("operator" in cond || "op" in cond || "value" in cond || "val" in cond)
        ? [cond]
        : expandCodeModeConditionRecord(cond);
  }

  if (Array.isArray(normalized["conditions"])) {
    normalized["conditions"] = normalized["conditions"].flatMap(
      (item: unknown) => {
        if (!isRecord(item)) return [item];
        const hasExplicitCondField =
          "column" in item ||
          "field" in item ||
          "col" in item ||
          "operator" in item ||
          "op" in item ||
          "value" in item ||
          "val" in item;
        if (!hasExplicitCondField && Object.keys(item).length > 0) {
          return expandCodeModeConditionRecord(item);
        }
        const copy: Record<string, unknown> = { ...item };
        if (copy["column"] === undefined)
          copy["column"] = copy["field"] ?? copy["col"];
        if (copy["operator"] === undefined && copy["op"] !== undefined)
          copy["operator"] = copy["op"];
        if (copy["value"] === undefined && copy["val"] !== undefined)
          copy["value"] = copy["val"];
        return [copy];
      },
    );
  }
}
