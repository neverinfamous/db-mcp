import {
  hasExtraContainerProperties,
  hasForbiddenOwnKey,
  isArrayBuffer,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { isMapLike, isSetLike } from "../schema-container-guards.js";

const FORBIDDEN_SCHEMA_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

export type DirtyMode = "schema" | "createTable" | "default";

export function hasForbiddenSchemaOwnKeys(val: object): boolean {
  return (
    Object.getOwnPropertySymbols(val).length > 0 || hasForbiddenOwnKey(val)
  );
}

function isInvalidMapKey(key: unknown): boolean {
  return (
    typeof key !== "string" || FORBIDDEN_SCHEMA_OWN_KEYS.has(key)
  );
}

function isCreateDefaultKey(key: unknown, allowContainers: boolean): boolean {
  return (
    key === "defaultValue" ||
    (allowContainers && (key === "default" || key === "default_value"))
  );
}

function resolveChildModeAndDepth(
  key: unknown,
  allowContainers: boolean,
  mode: DirtyMode,
  nextDepth: number,
): { childMode: DirtyMode; childDepth: number } {
  const childMode: DirtyMode =
    mode === "createTable" && isCreateDefaultKey(key, allowContainers)
      ? "default"
      : mode;
  const childDepth =
    childMode === "default" && mode !== "default" ? 0 : nextDepth;
  return { childMode, childDepth };
}

function hasDirtyPrimitive(
  val: unknown,
  allowContainers: boolean,
  mode: DirtyMode,
  defaultDepth: number,
): boolean | undefined {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val !== "object") {
    if (typeof val === "symbol" || typeof val === "function") {
      return true;
    }
    if (typeof val === "number") {
      return !Number.isFinite(val);
    }
    if (typeof val === "bigint") {
      return mode === "default"
        ? !allowContainers && defaultDepth > 0
        : !allowContainers;
    }
    return false;
  }
  return undefined;
}

function hasDirtyDefaultSpecialObject(val: object): boolean | undefined {
  if (
    val instanceof Date ||
    Object.prototype.toString.call(val) === "[object Date]"
  ) {
    return hasExtraContainerProperties(val, false);
  }
  if (ArrayBuffer.isView(val) || isArrayBuffer(val)) {
    return hasExtraContainerProperties(val, true);
  }
  return undefined;
}

function hasDirtyNodeArray(
  val: readonly unknown[],
  allowContainers: boolean,
  mode: DirtyMode,
  seen: WeakSet<object>,
  nextDepth: number,
): boolean {
  if (hasExtraContainerProperties(val, true)) {
    return true;
  }
  seen.add(val);
  try {
    for (let i = 0; i < val.length; i++) {
      if (
        !(i in val) ||
        hasDirtyNodeInternal(val[i], allowContainers, mode, seen, nextDepth)
      ) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function hasDirtyNodeSet(
  val: object & Iterable<unknown>,
  allowContainers: boolean,
  mode: DirtyMode,
  seen: WeakSet<object>,
  nextDepth: number,
): boolean {
  if (!allowContainers || hasExtraContainerProperties(val, false)) {
    return true;
  }
  seen.add(val);
  try {
    for (const item of val) {
      if (hasDirtyNodeInternal(item, allowContainers, mode, seen, nextDepth)) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function hasDirtyNodeMap(
  val: object & Iterable<[unknown, unknown]>,
  allowContainers: boolean,
  mode: DirtyMode,
  seen: WeakSet<object>,
  nextDepth: number,
): boolean {
  if (!allowContainers || hasExtraContainerProperties(val, false)) {
    return true;
  }
  seen.add(val);
  try {
    for (const entry of val) {
      if (!Array.isArray(entry) || entry.length !== 2) {
        return true;
      }
      const key: unknown = entry[0];
      if (isInvalidMapKey(key)) {
        return true;
      }
      const { childMode, childDepth } = resolveChildModeAndDepth(
        key,
        allowContainers,
        mode,
        nextDepth,
      );
      if (
        hasDirtyNodeInternal(
          entry[1],
          allowContainers,
          childMode,
          seen,
          childDepth,
        )
      ) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function hasDirtyNodeRecord(
  val: Record<string, unknown>,
  allowContainers: boolean,
  mode: DirtyMode,
  seen: WeakSet<object>,
  nextDepth: number,
): boolean {
  seen.add(val);
  try {
    for (const k in val) {
      if (!Object.hasOwn(val, k)) continue;
      if (FORBIDDEN_SCHEMA_OWN_KEYS.has(k)) {
        return true;
      }
      const childMode: DirtyMode =
        mode === "createTable" && isCreateDefaultKey(k, allowContainers)
          ? "default"
          : mode;
      const childDepth =
        childMode === "default" && mode !== "default" ? 0 : nextDepth;
      if (
        hasDirtyNodeInternal(
          val[k],
          allowContainers,
          childMode,
          seen,
          childDepth,
        )
      ) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function hasDirtyNodeInternal(
  val: unknown,
  allowContainers: boolean,
  mode: DirtyMode,
  seen: WeakSet<object>,
  defaultDepth: number,
): boolean {
  const primResult = hasDirtyPrimitive(val, allowContainers, mode, defaultDepth);
  if (primResult !== undefined) {
    return primResult;
  }
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (seen.has(val) || hasForbiddenSchemaOwnKeys(val)) {
    return true;
  }
  if (mode === "default") {
    const specialResult = hasDirtyDefaultSpecialObject(val);
    if (specialResult !== undefined) {
      return specialResult;
    }
  }
  const nextDepth = mode === "default" ? defaultDepth + 1 : 0;
  if (Array.isArray(val)) {
    return hasDirtyNodeArray(val, allowContainers, mode, seen, nextDepth);
  }
  if (isSetLike(val)) {
    return hasDirtyNodeSet(val, allowContainers, mode, seen, nextDepth);
  }
  if (isMapLike(val)) {
    return hasDirtyNodeMap(val, allowContainers, mode, seen, nextDepth);
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    return hasDirtyNodeRecord(val, allowContainers, mode, seen, nextDepth);
  }
  return true;
}

export function hasDirtyDefaultValue(
  val: unknown,
  allowContainers: boolean,
  seen = new WeakSet(),
  depth = 0,
): boolean {
  return hasDirtyNodeInternal(val, allowContainers, "default", seen, depth);
}

export function hasDeepDirtySchemaValue(
  val: unknown,
  allowContainers: boolean,
  seen = new WeakSet(),
): boolean {
  return hasDirtyNodeInternal(val, allowContainers, "schema", seen, 0);
}

export function hasDirtyCreateTableNode(
  val: unknown,
  allowContainers: boolean,
  isDefaultValue = false,
  seen = new WeakSet(),
): boolean {
  return hasDirtyNodeInternal(
    val,
    allowContainers,
    isDefaultValue ? "default" : "createTable",
    seen,
    0,
  );
}
