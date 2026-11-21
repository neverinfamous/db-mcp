/**
 * Code Mode Input Preprocessing & Dirty-Input Guards for
 * `sqlite_spatialite_load` and `sqlite_spatialite_create_table`.
 *
 * Supports Code Mode container unwrapping (`Map`/`Set`/`Array`), scalar/boolean
 * coercions, `snake_case` aliases, dotted `table.geomCol` and omitted-`tableName`
 * shorthand derivation, while rejecting dirty containers, `Symbol` keys,
 * own `__proto__`/`constructor`/`prototype`, non-plain classes, and cycles.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  CREATE_ADDCOLS_ALIASES,
  CREATE_DIMENSION_ALIASES,
  CREATE_GEOM_COL_ALIASES,
  CREATE_GEOM_TYPE_ALIASES,
  CREATE_SCHEMA_ALIASES,
  CREATE_SRID_ALIASES,
  CREATE_TABLE_NAME_ALIASES,
  LOAD_FORCE_RELOAD_ALIASES,
} from "./load-create-direct-preprocess.js";
import {
  FORBIDDEN_SPATIAL_OWN_KEYS,
  INVALID_SPATIAL_DIRECT_INPUT,
} from "./query-analysis-direct-preprocess.js";
import {
  hasForbiddenContainerKey,
  resolveAliasGroup,
} from "./query-analysis-preprocess.js";
import { coerceSingleString } from "./schema-coercers.js";
import { deriveTableNameFromGeometryColumn } from "./table-helpers.js";

const isSetLike = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]");

const isMapLike = (
  val: unknown,
): val is object & Iterable<[unknown, unknown]> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]");

const hasForbiddenOwnKeysOrSymbols = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((k) => FORBIDDEN_SPATIAL_OWN_KEYS.has(k));

function isNumericTypedArray(val: unknown): boolean {
  return (
    ArrayBuffer.isView(val) &&
    !(val instanceof DataView) &&
    !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
    !(val instanceof Uint8Array)
  );
}

function hasSparseArrayHole(arr: unknown[]): boolean {
  for (let i = 0; i < arr.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(arr, i)) {
      return true;
    }
  }
  return false;
}

/**
 * Recursively reject non-plain objects, dirty containers, `Symbol` keys,
 * prototype-pollution keys, and cyclic structures inside Code Mode inputs.
 */
export function hasUnsafeCreateTableCodeModeValue(
  val: unknown,
  seen: WeakSet<object>,
): boolean {
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val === "number") {
    return !Number.isFinite(val);
  }
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (seen.has(val)) {
    return true;
  }
  if (hasForbiddenOwnKeysOrSymbols(val) || hasForbiddenContainerKey(val)) {
    return true;
  }
  if (isMapLike(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    for (const [k, v] of val) {
      if (
        typeof k !== "string" ||
        k === "" ||
        FORBIDDEN_SPATIAL_OWN_KEYS.has(k) ||
        hasUnsafeCreateTableCodeModeValue(v, seen)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isSetLike(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    for (const item of val) {
      if (hasUnsafeCreateTableCodeModeValue(item, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true) || hasSparseArrayHole(val)) {
      return true;
    }
    seen.add(val);
    const dirty = val.some((item) =>
      hasUnsafeCreateTableCodeModeValue(item, seen),
    );
    seen.delete(val);
    return dirty;
  }
  if (isNumericTypedArray(val)) {
    return hasExtraContainerProperties(val, true);
  }
  if (!isPlainZeroArgObject(val)) {
    return true;
  }
  seen.add(val);
  const dirty = Object.entries(val).some(
    ([k, child]) =>
      FORBIDDEN_SPATIAL_OWN_KEYS.has(k) ||
      hasUnsafeCreateTableCodeModeValue(child, seen),
  );
  seen.delete(val);
  return dirty;
}

function convertCleanMapToPlainRecord(
  mapVal: object & Iterable<[unknown, unknown]>,
): Record<string, unknown> | symbol {
  if (
    hasExtraContainerProperties(mapVal, false) ||
    hasForbiddenOwnKeysOrSymbols(mapVal)
  ) {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of mapVal) {
    if (
      typeof k !== "string" ||
      k === "" ||
      FORBIDDEN_SPATIAL_OWN_KEYS.has(k)
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    Object.defineProperty(out, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function copySafeRecordWithSnakeCase(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    Object.defineProperty(out, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  for (const key of Object.keys(out)) {
    if (key.includes("_")) {
      const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
        letter.toUpperCase(),
      );
      if (
        (out[camelKey] === undefined ||
          (out[camelKey] === null && out[key] !== null)) &&
        out[key] !== undefined
      ) {
        out[camelKey] = out[key];
      }
      if (camelKey !== key && camelKey in out) {
        Reflect.deleteProperty(out, key);
      }
    }
  }
  return out;
}

function preprocessLoadSpatialiteInner(
  val: unknown,
  seen: WeakSet<object>,
): unknown {
  if (val === undefined || val === null) {
    return {};
  }
  if (
    typeof val === "boolean" ||
    typeof val === "number" ||
    typeof val === "bigint" ||
    typeof val === "string"
  ) {
    return { forceReload: val };
  }
  if (typeof val !== "object") {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }
  if (seen.has(val) || hasForbiddenOwnKeysOrSymbols(val)) {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }
  if (Array.isArray(val) || isSetLike(val)) {
    const isArr = Array.isArray(val);
    if (
      hasExtraContainerProperties(val, isArr) ||
      (isArr && hasSparseArrayHole(val))
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    const items = Array.from(val);
    if (items.length === 0) {
      return {};
    }
    if (items.length === 1) {
      const first: unknown = items[0];
      if (Array.isArray(first) || isSetLike(first)) {
        return INVALID_SPATIAL_DIRECT_INPUT;
      }
      if (typeof first === "object" && first !== null) {
        seen.add(val);
        const inner = preprocessLoadSpatialiteInner(first, seen);
        seen.delete(val);
        return inner;
      }
      return { forceReload: first };
    }
    return INVALID_SPATIAL_DIRECT_INPUT;
  }

  let record: Record<string, unknown>;
  if (isMapLike(val)) {
    const converted = convertCleanMapToPlainRecord(val);
    if (!isRecord(converted)) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    record = converted;
  } else if (isPlainZeroArgObject(val) && isRecord(val)) {
    record = { ...val };
  } else {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }

  seen.add(val);
  for (const child of Object.values(record)) {
    if (hasUnsafeCreateTableCodeModeValue(child, seen)) {
      seen.delete(val);
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
  }
  seen.delete(val);

  const normalized = copySafeRecordWithSnakeCase(record);
  resolveAliasGroup(normalized, "forceReload", LOAD_FORCE_RELOAD_ALIASES);
  if (
    typeof normalized["forceReload"] === "string" &&
    normalized["forceReload"].trim() === ""
  ) {
    Reflect.deleteProperty(normalized, "forceReload");
  }
  return normalized;
}

/**
 * Code Mode preprocessor for `sqlite_spatialite_load`.
 */
export function preprocessLoadSpatialiteInput(val: unknown): unknown {
  return preprocessLoadSpatialiteInner(val, new WeakSet());
}

/**
 * Code Mode preprocessor for `sqlite_spatialite_create_table`.
 */
export function preprocessCreateSpatialTableInput(val: unknown): unknown {
  if (val === undefined || val === null) {
    return {};
  }

  let candidate: unknown = val;
  if (isSetLike(candidate)) {
    if (
      hasExtraContainerProperties(candidate, false) ||
      hasForbiddenOwnKeysOrSymbols(candidate)
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    const items = Array.from(candidate);
    if (
      items.length !== 1 ||
      typeof items[0] !== "object" ||
      items[0] === null ||
      Array.isArray(items[0]) ||
      isSetLike(items[0])
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    candidate = items[0];
  } else if (Array.isArray(candidate)) {
    if (
      hasExtraContainerProperties(candidate, true) ||
      hasForbiddenOwnKeysOrSymbols(candidate)
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    if (
      candidate.length !== 1 ||
      typeof candidate[0] !== "object" ||
      candidate[0] === null ||
      Array.isArray(candidate[0]) ||
      isSetLike(candidate[0])
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    candidate = candidate[0];
  }

  if (typeof candidate !== "object" || candidate === null) {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }

  let baseRecord: Record<string, unknown>;
  if (isMapLike(candidate)) {
    const converted = convertCleanMapToPlainRecord(candidate);
    if (!isRecord(converted)) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    baseRecord = converted;
  } else if (isPlainZeroArgObject(candidate) && isRecord(candidate)) {
    if (hasForbiddenOwnKeysOrSymbols(candidate)) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    baseRecord = candidate;
  } else {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }

  if (hasUnsafeCreateTableCodeModeValue(candidate, new WeakSet())) {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }

  const aliased = copySafeRecordWithSnakeCase(baseRecord);

  // Preserve pre-resolution type errors on schema aliases when canonical schema is valid
  const schemaAliasKeys = ["schema", ...CREATE_SCHEMA_ALIASES] as const;
  for (const k of schemaAliasKeys) {
    const v = aliased[k];
    if (v !== undefined && v !== null) {
      const unwrapped = coerceSingleString(v);
      if (typeof unwrapped !== "string") {
        return INVALID_SPATIAL_DIRECT_INPUT;
      }
      aliased[k] = unwrapped;
    }
  }

  resolveAliasGroup(aliased, "tableName", CREATE_TABLE_NAME_ALIASES, {
    unwrapSingleString: true,
  });
  resolveAliasGroup(aliased, "schema", CREATE_SCHEMA_ALIASES, {
    unwrapSingleString: true,
  });
  resolveAliasGroup(aliased, "geometryColumn", CREATE_GEOM_COL_ALIASES, {
    unwrapSingleString: true,
    stripIfEmpty: true,
  });
  resolveAliasGroup(aliased, "geometryType", CREATE_GEOM_TYPE_ALIASES, {
    unwrapSingleString: true,
    stripIfEmpty: true,
  });
  resolveAliasGroup(aliased, "srid", CREATE_SRID_ALIASES, {
    stripIfEmpty: true,
  });
  resolveAliasGroup(aliased, "dimension", CREATE_DIMENSION_ALIASES, {
    unwrapSingleString: true,
    stripIfEmpty: true,
  });
  resolveAliasGroup(aliased, "additionalColumns", CREATE_ADDCOLS_ALIASES);

  const rawSchema = aliased["schema"];
  deriveTableNameFromGeometryColumn(aliased, rawSchema);

  if (typeof rawSchema === "string") {
    const trimmedSchema = rawSchema.trim();
    if (trimmedSchema === "") {
      aliased["schema"] = "";
    } else {
      const cleanSchema = trimmedSchema.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (cleanSchema.toLowerCase() === "main") {
        if (
          typeof aliased["tableName"] === "string" &&
          aliased["tableName"].trim() !== "" &&
          !aliased["tableName"].includes(".")
        ) {
          aliased["tableName"] = `${cleanSchema}.${aliased["tableName"].trim()}`;
        }
        Reflect.deleteProperty(aliased, "schema");
      } else {
        aliased["schema"] = trimmedSchema;
      }
    }
  } else if (rawSchema === null || rawSchema === undefined) {
    Reflect.deleteProperty(aliased, "schema");
  }

  if (aliased["tableName"] === null || aliased["tableName"] === undefined) {
    Reflect.deleteProperty(aliased, "tableName");
  }

  return aliased;
}
