/**
 * db-mcp - Code Mode Normalization Primitives
 *
 * Shared guards, condition/whereClause polymorphism, and method alias defaults.
 */

import { isRecord } from "../../utils/type-guards.js";

/**
 * Handle polymorphism for conditions vs whereClause:
 * - Resolve condition/filter -> conditions and where -> whereClause
 * - If conditions is a raw SQL string (not a JSON array or object), map to whereClause
 * - If whereClause is an array or object of conditions, map to conditions
 */
export function applyConditionPolymorphism(
  target: Record<string, unknown>,
): void {
  if (target["whereClause"] === null) {
    delete target["whereClause"];
  }
  if (target["conditions"] === null) {
    delete target["conditions"];
  }
  if (target["conditions"] === undefined) {
    if (target["condition"] !== undefined && target["condition"] !== null) {
      target["conditions"] = target["condition"];
      delete target["condition"];
    } else if (target["filter"] !== undefined && target["filter"] !== null) {
      target["conditions"] = target["filter"];
      delete target["filter"];
    }
  }
  if (
    target["whereClause"] === undefined &&
    target["where"] !== undefined &&
    target["where"] !== null
  ) {
    target["whereClause"] = target["where"];
    delete target["where"];
  }

  if (
    target["conditions"] !== undefined &&
    typeof target["conditions"] === "string"
  ) {
    try {
      const parsed = JSON.parse(target["conditions"]) as unknown;
      if (!Array.isArray(parsed) && !isRecord(parsed)) {
        target["whereClause"] = target["conditions"];
        delete target["conditions"];
      }
    } catch {
      target["whereClause"] = target["conditions"];
      delete target["conditions"];
    }
  } else if (target["whereClause"] !== undefined) {
    if (
      Array.isArray(target["whereClause"]) ||
      isRecord(target["whereClause"]) ||
      target["whereClause"] instanceof Set ||
      target["whereClause"] instanceof Map ||
      Object.prototype.toString.call(target["whereClause"]) ===
        "[object Set]" ||
      Object.prototype.toString.call(target["whereClause"]) === "[object Map]"
    ) {
      target["conditions"] = target["whereClause"];
      delete target["whereClause"];
    } else if (
      typeof target["whereClause"] === "string" &&
      target["conditions"] === undefined
    ) {
      const trimmedWhere = target["whereClause"].trim();
      if (
        (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
        (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))
      ) {
        try {
          const parsed = JSON.parse(trimmedWhere) as unknown;
          if (Array.isArray(parsed) || isRecord(parsed)) {
            target["conditions"] = parsed;
            delete target["whereClause"];
          }
        } catch {
          // Leave as SQL whereClause
        }
      }
    }
  }

  if (
    target["conditions"] instanceof Set ||
    Object.prototype.toString.call(target["conditions"]) === "[object Set]"
  ) {
    target["conditions"] = Array.from(
      target["conditions"] as Iterable<unknown>,
    );
  }
  if (
    target["conditions"] instanceof Map ||
    Object.prototype.toString.call(target["conditions"]) === "[object Map]"
  ) {
    target["conditions"] = Object.fromEntries(
      target["conditions"] as Iterable<[unknown, unknown]>,
    );
  }

  if (isRecord(target["conditions"])) {
    const cond = target["conditions"];
    if (
      ("column" in cond || "field" in cond || "col" in cond) &&
      ("operator" in cond || "op" in cond || "value" in cond || "val" in cond)
    ) {
      target["conditions"] = [cond];
    } else {
      const mappedConditions = Object.entries(cond).map(([column, value]) => {
        if (
          isRecord(value) &&
          !isSetOrMap(value) &&
          !isBinaryOrDateValue(value) &&
          ("operator" in value || "op" in value)
        ) {
          const valKeys = Object.keys(value);
          if (
            valKeys.length > 0 &&
            valKeys.every((k) =>
              ["operator", "op", "value", "val", "isExpression"].includes(k),
            )
          ) {
            return {
              column,
              ...value,
            };
          }
        }
        const normalizedVal =
          value instanceof Set ||
          Object.prototype.toString.call(value) === "[object Set]"
            ? Array.from(value as Iterable<unknown>)
            : value;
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
      Object.defineProperty(mappedConditions, "_rawConditionMap", {
        value: cond,
        enumerable: false,
        configurable: true,
      });
      target["conditions"] = mappedConditions;
    }
  }
}

export function isSetOrMap(val: unknown): boolean {
  if (val === null || typeof val !== "object") return false;
  if (val instanceof Set || val instanceof Map) return true;
  const tag = Object.prototype.toString.call(val);
  return tag === "[object Set]" || tag === "[object Map]";
}

export function isBinaryOrDateValue(val: unknown): boolean {
  if (val === null || typeof val !== "object") return false;
  if (
    Buffer.isBuffer(val) ||
    val instanceof Uint8Array ||
    val instanceof ArrayBuffer ||
    ArrayBuffer.isView(val) ||
    val instanceof Date ||
    val instanceof RegExp ||
    val instanceof Set ||
    val instanceof Map
  ) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  return (
    tag === "[object Uint8Array]" ||
    tag === "[object ArrayBuffer]" ||
    tag === "[object SharedArrayBuffer]" ||
    tag === "[object DataView]" ||
    tag === "[object Date]" ||
    tag === "[object RegExp]" ||
    tag === "[object Set]" ||
    tag === "[object Map]" ||
    /^\[object (?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(
      tag,
    )
  );
}

export function applyMethodAliasDefaults(
  methodName: string,
  target: Record<string, unknown>,
): void {
  const isOrderDirString = (v: unknown): boolean =>
    typeof v === "string" &&
    /^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i.test(
      v
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim(),
    );
  if (
    (methodName === "lead" ||
      methodName === "windowLead" ||
      methodName === "lag" ||
      methodName === "windowLag" ||
      methodName === "lagLead" ||
      methodName === "windowLagLead") &&
    isOrderDirString(target["direction"])
  ) {
    target["orderDirection"] ??= target["direction"];
    delete target["direction"];
  }
  const hasDirectionKey =
    target["direction"] !== undefined ||
    target["operation"] !== undefined ||
    target["type"] !== undefined ||
    target["method"] !== undefined ||
    target["function"] !== undefined ||
    target["func"] !== undefined ||
    target["mode"] !== undefined ||
    (target["dir"] !== undefined && !isOrderDirString(target["dir"]));
  const hasRankTypeKey =
    target["rankType"] !== undefined ||
    target["type"] !== undefined ||
    target["method"] !== undefined ||
    target["function"] !== undefined ||
    target["rankFunction"] !== undefined ||
    target["func"] !== undefined ||
    target["mode"] !== undefined ||
    target["rank"] !== undefined;

  if (
    (methodName === "lead" || methodName === "windowLead") &&
    !hasDirectionKey
  ) {
    target["direction"] = "lead";
  } else if (
    (methodName === "lag" || methodName === "windowLag") &&
    !hasDirectionKey
  ) {
    target["direction"] = "lag";
  } else if (
    (methodName === "denseRank" || methodName === "windowDenseRank") &&
    !hasRankTypeKey
  ) {
    target["rankType"] = "dense_rank";
  } else if (
    (methodName === "percentRank" || methodName === "windowPercentRank") &&
    !hasRankTypeKey
  ) {
    target["rankType"] = "percent_rank";
  } else if (
    (methodName === "cumeDist" || methodName === "windowCumeDist") &&
    !hasRankTypeKey
  ) {
    target["rankType"] = "cume_dist";
  } else if (
    (methodName === "upper" ||
      methodName === "uppercase" ||
      methodName === "toUpperCase") &&
    target["mode"] === undefined &&
    target["caseMode"] === undefined &&
    target["case"] === undefined &&
    target["type"] === undefined &&
    target["operation"] === undefined &&
    target["action"] === undefined &&
    target["format"] === undefined &&
    target["to"] === undefined &&
    target["direction"] === undefined
  ) {
    target["mode"] = "upper";
  } else if (
    (methodName === "lower" ||
      methodName === "lowercase" ||
      methodName === "toLowerCase") &&
    target["mode"] === undefined &&
    target["caseMode"] === undefined &&
    target["case"] === undefined &&
    target["type"] === undefined &&
    target["operation"] === undefined &&
    target["action"] === undefined &&
    target["format"] === undefined &&
    target["to"] === undefined &&
    target["direction"] === undefined
  ) {
    target["mode"] = "lower";
  }
}
