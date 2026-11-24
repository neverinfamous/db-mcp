/**
 * JSON Operations Helpers
 *
 * Shared validation and normalization helpers for JSON query and aggregation tools.
 */

import { Buffer } from "node:buffer";
import { validateJsonPath } from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { isArrayBuffer, isRecord } from "../../../../utils/type-guards.js";
import {
  isDateObject,
  isMapValue,
  isSetValue,
} from "../json-helpers/helpers.js";

export {
  unwrapJsonTupleOrMapParams,
  stripTablePrefix,
  isRowidAlias,
  unwrapSinglePathParam,
  unwrapSingleStringFields,
  splitLastUnquotedDot,
  resolveNormalizedConditions,
  resolveValidatedColumnAndConditions,
  resolveAndValidateGroupColumn,
  resolveAndValidateAggregateExpression,
} from "./helpers-validator-columns.js";
export {
  resolveAttachedSchemaPositionalShift,
  classifyRawColPayload,
  resolveSecondaryDottedSchemaSwaps,
  type PathsTargetKey,
  type RawColPayloadClassification,
} from "./helpers-schema-shift.js";
export { resolveDottedTableColumnParam } from "./helpers-dotted-params.js";

function isSharedArrayBufferValue(val: unknown): val is SharedArrayBuffer {
  return (
    typeof SharedArrayBuffer !== "undefined" &&
    (val instanceof SharedArrayBuffer ||
      Object.prototype.toString.call(val) === "[object SharedArrayBuffer]")
  );
}

function isArrayBufferViewLike(val: unknown): val is ArrayBufferView {
  if (ArrayBuffer.isView(val)) return true;
  if (typeof val !== "object" || val === null) return false;
  const tag = Object.prototype.toString.call(val);
  return (
    (tag === "[object Uint8Array]" ||
      tag === "[object DataView]" ||
      /^\[object (?:Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(
        tag,
      )) &&
    "buffer" in val &&
    "byteOffset" in val &&
    "byteLength" in val
  );
}

export function toBinaryOrStringInput(
  val: unknown,
): string | Uint8Array | Buffer | undefined {
  if (
    typeof val === "string" ||
    Buffer.isBuffer(val) ||
    val instanceof Uint8Array
  ) {
    return val;
  }
  if (isArrayBuffer(val) || isSharedArrayBufferValue(val)) {
    return new Uint8Array(val);
  }
  if (isArrayBufferViewLike(val)) {
    return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
  }
  if (
    isRecord(val) &&
    val["type"] === "Buffer" &&
    Array.isArray(val["data"]) &&
    val["data"].every((n) => typeof n === "number")
  ) {
    return Buffer.from(val["data"]);
  }
  return undefined;
}

interface JsonCheckFrame {
  node: unknown;
  exiting?: object;
}

function enqueueJsonObjectChildren(
  current: object,
  ancestors: WeakSet<object>,
  visited: WeakSet<object>,
  stack: JsonCheckFrame[],
): string | null {
  if (toBinaryOrStringInput(current) !== undefined) {
    return null;
  }
  const objTag = Object.prototype.toString.call(current);
  if (
    current instanceof Error ||
    objTag === "[object Error]" ||
    current instanceof RegExp ||
    objTag === "[object RegExp]" ||
    objTag === "[object WeakMap]" ||
    objTag === "[object WeakSet]" ||
    objTag === "[object Promise]"
  ) {
    const typeLabel = objTag.slice(8, -1);
    return `Invalid JSON: ${typeLabel} is not a valid JSON value`;
  }
  if (ancestors.has(current)) {
    return "Invalid JSON: Circular reference detected in JSON structure";
  }
  if (visited.has(current)) {
    return null;
  }
  visited.add(current);
  ancestors.add(current);
  stack.push({ node: null, exiting: current });

  if (Array.isArray(current)) {
    for (let i = current.length - 1; i >= 0; i--) {
      stack.push({ node: current[i] });
    }
    return null;
  }
  if (isSetValue(current)) {
    const items = Array.from(current);
    for (let i = items.length - 1; i >= 0; i--) {
      stack.push({ node: items[i] });
    }
    return null;
  }
  if (isMapValue(current)) {
    const entries = Array.from(current);
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (entry !== undefined) {
        stack.push({ node: entry[1] });
        stack.push({ node: entry[0] });
      }
    }
    return null;
  }
  if (isRecord(current)) {
    if (Object.getOwnPropertySymbols(current).length > 0) {
      return "Invalid JSON: symbol is not a valid JSON value";
    }
    const values = Object.values(current);
    for (let i = values.length - 1; i >= 0; i--) {
      stack.push({ node: values[i] });
    }
  }
  return null;
}

export function findInvalidJsonJsValue(val: unknown): string | null {
  const ancestors = new WeakSet();
  const visited = new WeakSet();
  const stack: JsonCheckFrame[] = [{ node: val }];
  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) continue;
    if (frame.exiting !== undefined) {
      ancestors.delete(frame.exiting);
      continue;
    }
    const current = frame.node;
    if (typeof current === "number" && !Number.isFinite(current)) {
      return "Invalid JSON: NaN and Infinity are not valid JSON values";
    }
    if (
      typeof current === "function" ||
      typeof current === "symbol" ||
      typeof current === "bigint"
    ) {
      return `Invalid JSON: ${typeof current} is not a valid JSON value`;
    }
    if (isDateObject(current)) {
      if (isNaN(current.getTime())) {
        return "Invalid JSON: Invalid Date is not a valid JSON value";
      }
      continue;
    }
    if (current !== null && typeof current === "object") {
      const errMsg = enqueueJsonObjectChildren(
        current,
        ancestors,
        visited,
        stack,
      );
      if (errMsg !== null) return errMsg;
    }
  }
  return null;
}

export { resolveConditionsPolymorphism } from "../../../../utils/conditions-polymorphism.js";

export function validateJsonKeysPath(path: string): void {
  validateJsonPath(path);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (unquotedPath.includes("[*]")) {
    throw new ValidationError(
      "SQLite json_keys does not support wildcard '[*]' paths. Use sqlite_json_each or specify an array index like $[0].",
      "INVALID_JSON_PATH",
    );
  }
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      "SQLite json_keys does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.",
      "INVALID_JSON_PATH",
    );
  }
  if (unquotedPath.includes("[#]")) {
    throw new ValidationError(
      "SQLite json_keys does not support '[#]' append paths. Use $[#-1] to reference the last element of an array.",
      "INVALID_JSON_PATH",
    );
  }
}

export function validateJsonEachPath(path: string): void {
  validateJsonPath(path);
  const unquotedPath = path.replace(
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
    "",
  );
  if (unquotedPath.includes("[*]")) {
    throw new ValidationError(
      "SQLite json_each does not support wildcard '[*]' paths. Specify the array path directly (e.g., $.tags) or an index like $[0].",
      "INVALID_JSON_PATH",
    );
  }
  if (/\[-\d+\]/.test(unquotedPath)) {
    throw new ValidationError(
      "SQLite json_each does not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.",
      "INVALID_JSON_PATH",
    );
  }
  if (unquotedPath.includes("[#]")) {
    throw new ValidationError(
      "SQLite json_each does not support '[#]' append paths. Use $[#-1] to reference the last element of an array.",
      "INVALID_JSON_PATH",
    );
  }
}
