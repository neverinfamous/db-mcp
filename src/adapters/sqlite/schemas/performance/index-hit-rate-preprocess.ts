import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";

export const INVALID_INDEX_HIT_RATE_INPUT = Symbol.for(
  "db-mcp.invalid-index-hit-rate-input",
);

/**
 * Direct MCP preprocessor for `sqlite_index_hit_rate`:
 * Accepts `undefined` (as `{}`) or clean plain objects with no Symbol/`__proto__`/function values,
 * leaving all properties literal for strict `IndexHitRateSchema` validation.
 */
export const preprocessIndexHitRateDirectParams = (val: unknown): unknown => {
  if (val === undefined) return {};
  if (
    !isPlainZeroArgObject(val) ||
    Object.getOwnPropertySymbols(val).length > 0 ||
    Object.hasOwn(val, "__proto__") ||
    Object.getOwnPropertyNames(val).includes("__proto__")
  ) {
    return INVALID_INDEX_HIT_RATE_INPUT;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (typeof v === "symbol" || typeof v === "function") {
      return INVALID_INDEX_HIT_RATE_INPUT;
    }
    Object.defineProperty(clean, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return clean;
};

/**
 * Code Mode preprocessor for `sqlite_index_hit_rate`:
 * Unwraps positional arrays, `Set`/`Map` containers, `[schema, table]` tuples,
 * and snake_case aliases when `context.isCodeMode === true`.
 */
export const unwrapIndexHitRateInput = (val: unknown): unknown => {
  if (val === null || val === undefined) return {};
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return unwrapIndexHitRateInput(
      Object.fromEntries(val as Iterable<[unknown, unknown]>),
    );
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return unwrapIndexHitRateInput(Array.from(val as Iterable<unknown>));
  }
  const isBoolLike = (v: unknown): boolean =>
    typeof v === "boolean" ||
    v === 1 ||
    v === 0 ||
    v === 1n ||
    v === 0n ||
    (typeof v === "string" &&
      ["true", "false", "1", "0"].includes(
        v.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase(),
      ));
  const cleanSchemaStr = (s: string): string =>
    s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase();
  if (Array.isArray(val)) {
    const arr = val as unknown[];
    if (arr.length === 0) return {};
    if (arr.length === 1) {
      const first = arr[0];
      if (first === null || first === undefined) return {};
      if (typeof first === "object") return unwrapIndexHitRateInput(first);
      if (isBoolLike(first)) return { excludeSystemIndexes: first };
      if (
        typeof first === "string" &&
        ["main", "temp"].includes(cleanSchemaStr(first))
      ) {
        return { schema: first };
      }
      return { table: first };
    }
    const out: Record<string, unknown> = {};
    const strItems = arr.filter(
      (item): item is string => typeof item === "string" && !isBoolLike(item),
    );
    const firstStrIsSchema =
      strItems.length >= 2 &&
      (["main", "temp"].includes(cleanSchemaStr(strItems[0] ?? "")) ||
        (!(strItems[0] ?? "").includes(".") &&
          (strItems[1] ?? "").includes(".")));
    for (const item of arr) {
      if (item === null || item === undefined) continue;
      if (
        typeof item === "object" &&
        !Array.isArray(item) &&
        !(item instanceof Set)
      ) {
        Object.assign(out, unwrapIndexHitRateInput(item));
      } else if (isBoolLike(item) && out["excludeSystemIndexes"] === undefined) {
        out["excludeSystemIndexes"] = item;
      } else if (typeof item === "string") {
        if (
          strItems.length === 1 &&
          ["main", "temp"].includes(cleanSchemaStr(item)) &&
          out["schema"] === undefined
        ) {
          out["schema"] = item;
        } else if (firstStrIsSchema) {
          if (out["schema"] === undefined) out["schema"] = item;
          else out["table"] ??= item;
        } else {
          if (out["table"] === undefined) out["table"] = item;
          else out["schema"] ??= item;
        }
      }
    }
    return unwrapIndexHitRateInput(out);
  }
  if (typeof val === "object") {
    const out: Record<string, unknown> = { ...(val as Record<string, unknown>) };
    const snakeAliases: [string, string][] = [
      ["table_name", "tableName"],
      ["exclude_system_indexes", "excludeSystemIndexes"],
      ["exclude_system", "excludeSystem"],
      ["include_system_indexes", "includeSystemIndexes"],
      ["include_system", "includeSystem"],
    ];
    for (const [snakeKey, camelKey] of snakeAliases) {
      if (snakeKey in out) {
        out[camelKey] ??= out[snakeKey];
        Reflect.deleteProperty(out, snakeKey);
      }
    }
    const fieldKeys = [
      "table",
      "tableName",
      "tbl",
      "name",
      "schema",
      "database",
      "db",
      "alias",
      "excludeSystemIndexes",
      "excludeSystem",
      "includeSystemIndexes",
      "includeSystem",
    ];
    for (const k of fieldKeys) {
      let fv = out[k];
      if (
        fv instanceof Set ||
        Object.prototype.toString.call(fv) === "[object Set]"
      ) {
        fv = Array.from(fv as Iterable<unknown>);
      }
      if (Array.isArray(fv)) {
        if (fv.length === 0) {
          Reflect.deleteProperty(out, k);
        } else if (fv.length === 1) {
          out[k] = fv[0];
        } else if (
          fv.length === 2 &&
          typeof fv[0] === "string" &&
          typeof fv[1] === "string"
        ) {
          const s0 = cleanSchemaStr(fv[0]);
          const s1 = cleanSchemaStr(fv[1]);
          if (["main", "temp"].includes(s0) && !["main", "temp"].includes(s1)) {
            out["schema"] ??= fv[0];
            out[k] = fv[1];
          } else {
            out[k] = fv[0];
            out["schema"] ??= fv[1];
          }
        }
      }
    }
    return out;
  }
  return val;
};
