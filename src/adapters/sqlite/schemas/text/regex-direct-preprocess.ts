/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for Regex Tools
 *
 * Cycle-free Direct MCP preprocessor (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, containers (`Set`/`Map`/unexpected arrays), Symbols,
 * own `__proto__`, undocumented `snake_case` aliases, and Code Mode coercions,
 * while resolving documented camelCase registration aliases literally.
 */

import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import { normalizeConditions } from "../where.js";

/** [INVARIANT] Sentinel returned when non-plain JS objects or dirty inputs appear. */
export const INVALID_REGEX_INPUT = Symbol("INVALID_REGEX_INPUT");

export const regexDirectNullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

const isSetInstance = (val: unknown): val is Iterable<unknown> =>
  val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";

const isMapInstance = (val: unknown): val is Map<unknown, unknown> =>
  val instanceof Map || Object.prototype.toString.call(val) === "[object Map]";

function isInvalidMapKey(key: unknown): boolean {
  return (
    typeof key === "symbol" ||
    typeof key === "function" ||
    (typeof key === "object" && key !== null) ||
    FORBIDDEN_CORE_OWN_KEYS.has(String(key))
  );
}

/**
 * Recursively reject Symbols, functions, own `__proto__`/`constructor`/`prototype`,
 * cycles (`WeakSet`), sparse arrays, non-plain objects (`Date`, `RegExp`, TypedArrays,
 * `ArrayBuffer`, `Error`, `URL`, etc.), dirty arrays, and `Set`/`Map` containers
 * when `allowContainers` is false.
 */
export function hasDeepDirtyRegexValue(
  val: unknown,
  allowContainers: boolean,
  seen = new WeakSet(),
): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === "symbol" || typeof val === "function") return true;
  if (typeof val !== "object") return false;
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val)) return true;
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) return true;
    seen.add(val);
    try {
      for (let i = 0; i < val.length; i++) {
        if (!Object.hasOwn(val, String(i)) || hasDeepDirtyRegexValue(val[i], allowContainers, seen)) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (isSetInstance(val)) {
    if (!allowContainers || hasExtraContainerProperties(val, false)) return true;
    seen.add(val);
    try {
      for (const item of val) {
        if (hasDeepDirtyRegexValue(item, allowContainers, seen)) return true;
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (isMapInstance(val)) {
    if (!allowContainers || hasExtraContainerProperties(val, false)) return true;
    seen.add(val);
    try {
      for (const entry of val) {
        if (
          !Array.isArray(entry) ||
          entry.length !== 2 ||
          isInvalidMapKey(entry[0]) ||
          hasDeepDirtyRegexValue(entry[1], allowContainers, seen)
        ) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    seen.add(val);
    try {
      for (const k in val) {
        if (!Object.hasOwn(val, k)) continue;
        if (hasDeepDirtyRegexValue(val[k], allowContainers, seen)) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  return true;
}

/** Copy enumerable own properties onto a fresh plain object, skipping forbidden keys. */
export function copySafeOwnRegexProps(
  source: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(source)) {
    if (!FORBIDDEN_CORE_OWN_KEYS.has(k)) {
      Object.defineProperty(out, k, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return out;
}

/** Split a dotted `table.column` reference outside quotes/brackets. */
export function splitRegexDottedRef(
  raw: string,
): { table: string; column: string } | null {
  const trimmed = raw.trim();
  let quoteChar: string | null = null;
  let lastDotIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
    } else if (ch === ".") {
      lastDotIdx = i;
    }
  }
  if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
  const tablePart = trimmed.slice(0, lastDotIdx).trim();
  const columnPart = trimmed.slice(lastDotIdx + 1).trim();
  if (
    tablePart === "" ||
    columnPart === "" ||
    /^(?:""|''|``|\[\])$/.test(tablePart) ||
    /^(?:""|''|``|\[\])$/.test(columnPart)
  ) {
    return null;
  }
  return { table: tablePart, column: columnPart };
}

const DIRECT_TABLE_KEYS = ["table", "tableName", "name", "tbl"] as const;
const DIRECT_SCHEMA_KEYS = ["schema", "database", "db", "alias"] as const;
const DIRECT_COL_ARRAY_KEYS = [
  "columns",
  "columnNames",
  "cols",
  "fields",
] as const;
const DIRECT_COL_KEYS = [
  "column",
  "columnName",
  "col",
  "field",
  ...DIRECT_COL_ARRAY_KEYS,
] as const;

/** Extract raw omitted-table dotted column context for Direct MCP regex tools. */
export function extractDirectRegexDottedContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  dottedCol: string | undefined;
} {
  if (!isPlainZeroArgObject(raw) || !isRecord(raw)) {
    return {
      hasTable: false,
      schemaHint: undefined,
      dottedCol: undefined,
    };
  }
  const hasTable = DIRECT_TABLE_KEYS.some(
    (k) => raw[k] !== undefined && raw[k] !== null,
  );
  const pickSchema = (): string | undefined => {
    for (const k of DIRECT_SCHEMA_KEYS) {
      const v = raw[k];
      if (typeof v === "string" && v.trim() !== "") return v;
    }
    return undefined;
  };
  const pickColumn = (): string | undefined => {
    for (const k of DIRECT_COL_KEYS) {
      const v = raw[k];
      if (typeof v === "string" && v.trim() !== "") return v;
      if (
        (DIRECT_COL_ARRAY_KEYS as readonly string[]).includes(k) &&
        Array.isArray(v) &&
        v.length === 1 &&
        typeof v[0] === "string" &&
        v[0].trim() !== ""
      ) {
        return v[0];
      }
    }
    return undefined;
  };
  const col = pickColumn();
  return {
    hasTable,
    schemaHint: pickSchema(),
    dottedCol: col?.includes(".") === true ? col : undefined,
  };
}

const DIRECT_COMMON_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  name: "table",
  tbl: "table",
  columnName: "column",
  col: "column",
  field: "column",
  columns: "column",
  columnNames: "column",
  cols: "column",
  fields: "column",
  database: "schema",
  db: "schema",
  alias: "schema",
  regex: "pattern",
  regexp: "pattern",
  expr: "pattern",
  expression: "pattern",
  regexFlags: "flags",
  maxResults: "limit",
  maxRows: "limit",
  topK: "limit",
  skip: "offset",
  includeRow: "includeRowData",
  returnRowData: "includeRowData",
  fullRow: "includeRowData",
};

const DIRECT_EXTRACT_ALIAS_MAP: Readonly<Record<string, string>> = {
  group: "groupIndex",
  captureGroup: "groupIndex",
  index: "groupIndex",
};

const DIRECT_MATCH_ALIAS_MAP: Readonly<Record<string, string>> = {
  invert: "invertMatch",
  negate: "invertMatch",
  not: "invertMatch",
};

const DIRECT_OPTIONAL_NULLABLE_KEYS = [
  "schema",
  "flags",
  "conditions",
  "whereClause",
  "limit",
  "offset",
  "includeRowData",
  "groupIndex",
  "invertMatch",
] as const;

export function resolveDirectAliasGroup(
  obj: Record<string, unknown>,
  aliasMap: Readonly<Record<string, string>>,
): void {
  for (const [aliasKey, canonicalKey] of Object.entries(aliasMap)) {
    if (!(aliasKey in obj)) continue;
    let aliasVal = obj[aliasKey];
    if (
      (DIRECT_COL_ARRAY_KEYS as readonly string[]).includes(aliasKey) &&
      Array.isArray(aliasVal) &&
      aliasVal.length === 1 &&
      typeof aliasVal[0] === "string"
    ) {
      aliasVal = aliasVal[0];
    }
    const canonVal = obj[canonicalKey];
    if (canonVal === undefined || canonVal === null) {
      if (aliasVal !== undefined && aliasVal !== null) {
        obj[canonicalKey] = aliasVal;
      }
    }
    Reflect.deleteProperty(obj, aliasKey);
  }
}

export function normalizeDirectWherePolymorphism(obj: Record<string, unknown>): void {
  for (const condAlias of ["condition", "filter"] as const) {
    if (!(condAlias in obj)) continue;
    const aliasVal = obj[condAlias];
    if (aliasVal === null || aliasVal === undefined) {
      Reflect.deleteProperty(obj, condAlias);
    } else if (obj["conditions"] === undefined || obj["conditions"] === null) {
      obj["conditions"] = aliasVal;
      Reflect.deleteProperty(obj, condAlias);
    } else {
      Reflect.deleteProperty(obj, condAlias);
    }
  }

  if ("where" in obj) {
    const whereVal = obj["where"];
    if (whereVal === null || whereVal === undefined) {
      Reflect.deleteProperty(obj, "where");
    } else if (typeof whereVal === "string") {
      let isStructuredWhere = false;
      try {
        const parsedWhere: unknown = JSON.parse(whereVal);
        if (Array.isArray(parsedWhere) || isRecord(parsedWhere)) {
          isStructuredWhere = true;
        }
      } catch {
        // Plain SQL string belongs to whereClause, never conditions
      }
      if (isStructuredWhere) {
        obj["conditions"] ??= whereVal;
      } else {
        obj["whereClause"] ??= whereVal;
      }
      Reflect.deleteProperty(obj, "where");
    } else {
      obj["conditions"] ??= whereVal;
      Reflect.deleteProperty(obj, "where");
    }
  }

  if (
    typeof obj["whereClause"] === "object" &&
    obj["whereClause"] !== null
  ) {
    const rawWhereObj = obj["whereClause"];
    Reflect.deleteProperty(obj, "whereClause");
    obj["conditions"] ??= rawWhereObj;
  }

  if (
    typeof obj["conditions"] === "string" &&
    (obj["whereClause"] === undefined || obj["whereClause"] === null)
  ) {
    let parsedIsStructured = false;
    try {
      const parsed: unknown = JSON.parse(obj["conditions"]);
      if (Array.isArray(parsed) || isRecord(parsed)) {
        parsedIsStructured = true;
      }
    } catch {
      // Raw SQL string falls through to whereClause
    }
    if (!parsedIsStructured) {
      obj["whereClause"] = obj["conditions"];
      Reflect.deleteProperty(obj, "conditions");
    }
  }

  if (obj["conditions"] !== undefined && obj["conditions"] !== null) {
    obj["conditions"] = normalizeConditions(obj["conditions"]);
  }
}

export function foldNonBlankSchemaIntoTable(obj: Record<string, unknown>): void {
  if (
    typeof obj["schema"] !== "string" ||
    typeof obj["table"] !== "string" ||
    obj["table"].trim() === ""
  ) {
    return;
  }
  const rawSchemaTrimmed = obj["schema"].trim();
  const rawTableTrimmed = obj["table"].trim();
  const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
  const rawTable = unquoteIdentifier(rawTableTrimmed);
  if (rawSchemaTrimmed === "" || rawSchema.trim() === "") {
    return;
  }
  const parsed = parseTableReference(rawTableTrimmed);
  if (parsed.schema === undefined) {
    const isSimple =
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema) &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable);
    obj["table"] = isSimple
      ? `${rawSchema}.${rawTable}`
      : `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
  } else if (
    parsed.schema === "" ||
    parsed.schema.toLowerCase() !== rawSchema.toLowerCase()
  ) {
    obj["table"] =
      `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
  }
}

/**
 * Direct MCP preprocessor for `sqlite_regex_extract` and `sqlite_regex_match`.
 */
export function preprocessRegexDirectParams(
  raw: unknown,
  methodName:
    | "regexExtract"
    | "regexMatch"
    | "sqlite_regex_extract"
    | "sqlite_regex_match" = "regexMatch",
): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyRegexValue(raw, false)
  ) {
    return INVALID_REGEX_INPUT;
  }

  const isExtract =
    methodName === "regexExtract" || methodName === "sqlite_regex_extract";
  const obj = copySafeOwnRegexProps(raw);

  resolveDirectAliasGroup(obj, DIRECT_COMMON_ALIAS_MAP);
  resolveDirectAliasGroup(
    obj,
    isExtract ? DIRECT_EXTRACT_ALIAS_MAP : DIRECT_MATCH_ALIAS_MAP,
  );
  normalizeDirectWherePolymorphism(obj);

  if (typeof obj["flags"] === "string" && obj["flags"].trim() === "") {
    Reflect.deleteProperty(obj, "flags");
  }

  if (obj["table"] === undefined && typeof obj["column"] === "string") {
    const split =
      splitRegexDottedRef(obj["column"]) ??
      splitRegexDottedRef(unquoteIdentifier(obj["column"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  }

  foldNonBlankSchemaIntoTable(obj);

  for (const key of DIRECT_OPTIONAL_NULLABLE_KEYS) {
    if (obj[key] === null || obj[key] === undefined) {
      Reflect.deleteProperty(obj, key);
    }
  }

  return obj;
}
