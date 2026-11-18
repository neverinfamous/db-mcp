/**
 * Code Mode Diff Endpoint Normalizer
 *
 * Cycle-free companion helper for normalizing `sqlite_schema_diff` Code Mode
 * `baseline` and `target` inputs (`"current"`, JSON strings, `Set`/`Map`,
 * `describeTable` / `listTables` / `getIndexes` / `listTriggers` wrappers).
 */

const isSetIterable = (val: unknown): val is Iterable<unknown> =>
  val instanceof Set ||
  (typeof val === "object" &&
    val !== null &&
    Object.prototype.toString.call(val) === "[object Set]" &&
    Symbol.iterator in val);

const isMapEntriesIterable = (
  val: unknown,
): val is Iterable<[unknown, unknown]> =>
  val instanceof Map ||
  (typeof val === "object" &&
    val !== null &&
    Object.prototype.toString.call(val) === "[object Map]" &&
    Symbol.iterator in val);

/** Code Mode normalizer for `sqlite_schema_diff` `baseline` / `target` endpoints. */
export const normalizeDiffEndpoint = (val: unknown): unknown => {
  let resolved = val;
  if (isSetIterable(resolved)) {
    resolved = Array.from(resolved);
  }
  if (Array.isArray(resolved) && resolved.length === 1) {
    const first: unknown = resolved[0];
    if (typeof first === "string") {
      const u = first.trim().replace(/^["'`]|["'`]$/g, "").trim();
      if (u.toLowerCase() === "current") return "current";
    }
  }
  if (typeof resolved === "string") {
    const trimmed = resolved.trim();
    const unquoted = trimmed.replace(/^["'`]|["'`]$/g, "").trim();
    if (unquoted.toLowerCase() === "current") return "current";
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        resolved = JSON.parse(trimmed) as unknown;
      } catch {
        return val;
      }
    }
  }
  if (isMapEntriesIterable(resolved)) {
    resolved = Object.fromEntries(
      Array.from(resolved, ([k, v]) => [String(k), v]),
    );
  }
  if (
    resolved !== null &&
    resolved !== undefined &&
    typeof resolved === "object"
  ) {
    if ("snapshot" in resolved) {
      const inner = resolved["snapshot" as keyof typeof resolved];
      return inner !== undefined && inner !== null
        ? normalizeDiffEndpoint(inner)
        : inner;
    }
    if (Array.isArray(resolved)) {
      if (resolved.length === 0) return {};
      return normalizeDiffEndpoint({ tables: resolved });
    }
    if (Object.prototype.toString.call(resolved) !== "[object Object]") {
      return { __invalidDiffEndpoint: true };
    }
    const obj: Record<string, unknown> = {};
    for (const key of Object.keys(resolved)) {
      obj[key] = resolved[key as keyof typeof resolved];
    }
    for (const secKey of ["tables", "views", "indexes", "triggers"] as const) {
      if (obj[secKey] === null) {
        Reflect.deleteProperty(obj, secKey);
      } else if (isSetIterable(obj[secKey])) {
        obj[secKey] = Array.from(obj[secKey]);
      }
    }
    if (
      obj["tables"] === undefined &&
      obj["views"] === undefined &&
      obj["indexes"] === undefined &&
      obj["triggers"] === undefined &&
      Array.isArray(obj["columns"]) &&
      (typeof obj["name"] === "string" ||
        typeof obj["table"] === "string" ||
        typeof obj["tableName"] === "string")
    ) {
      return { tables: [obj] };
    }
    if (Array.isArray(obj["tables"])) {
      const rawTables = obj["tables"];
      const hasListTableItems = rawTables.some(
        (t) =>
          typeof t === "object" &&
          t !== null &&
          typeof Reflect.get(t, "type") === "string",
      );
      if (hasListTableItems) {
        obj["tables"] = rawTables.filter((t) => {
          if (typeof t === "object" && t !== null) {
            const tType: unknown = Reflect.get(t, "type");
            if (typeof tType === "string" && tType.toLowerCase() === "view") {
              return false;
            }
          }
          return true;
        });
      }
    }
    if (Array.isArray(obj["indexes"])) {
      const rawIndexes = obj["indexes"];
      const isGetIndexesResult =
        typeof obj["success"] === "boolean" ||
        rawIndexes.some(
          (idx) =>
            typeof idx === "object" &&
            idx !== null &&
            (typeof Reflect.get(idx, "partial") === "boolean" ||
              Array.isArray(Reflect.get(idx, "columns")) ||
              typeof Reflect.get(idx, "tableName") === "string"),
        );
      if (isGetIndexesResult) {
        obj["indexes"] = rawIndexes.filter((idx) => {
          if (typeof idx === "object" && idx !== null) {
            const idxName: unknown = Reflect.get(idx, "name");
            if (typeof idxName === "string") {
              const lower = idxName.toLowerCase();
              if (lower.startsWith("sqlite_") || lower.startsWith("_mcp_")) {
                return false;
              }
            }
          }
          return true;
        });
      }
    }
    const hasSnapshotSection =
      Array.isArray(obj["tables"]) ||
      Array.isArray(obj["views"]) ||
      Array.isArray(obj["indexes"]) ||
      Array.isArray(obj["triggers"]);
    if (hasSnapshotSection) {
      if (typeof obj["success"] === "boolean") delete obj["success"];
      if (typeof obj["count"] === "number") delete obj["count"];
      if (typeof obj["viewCount"] === "number") delete obj["viewCount"];
      if (typeof obj["totalCount"] === "number") delete obj["totalCount"];
      if (typeof obj["stats"] === "object") delete obj["stats"];
      if (typeof obj["generatedAt"] === "string") delete obj["generatedAt"];
      return obj;
    }
  }
  return resolved;
};
