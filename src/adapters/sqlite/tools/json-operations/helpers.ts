/**
 * JSON Operations Helpers
 *
 * Shared validation and normalization helpers for JSON query and aggregation tools.
 */

import { Buffer } from "node:buffer";
import { validateJsonPath } from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isDateObject } from "../json-helpers/helpers.js";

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
  if (val instanceof ArrayBuffer) {
    return new Uint8Array(val);
  }
  if (ArrayBuffer.isView(val)) {
    return new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
  }
  if (val !== null && typeof val === "object") {
    const tag = Object.prototype.toString.call(val);
    if (tag === "[object ArrayBuffer]" || tag === "[object SharedArrayBuffer]") {
      return new Uint8Array(val as ArrayBuffer);
    }
    if (
      tag === "[object Uint8Array]" ||
      tag === "[object DataView]" ||
      /^\[object (?:Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(tag)
    ) {
      const view = val as ArrayBufferView;
      return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    }
    if (
      isRecord(val) &&
      val["type"] === "Buffer" &&
      Array.isArray(val["data"]) &&
      val["data"].every((n) => typeof n === "number")
    ) {
      return Buffer.from(val["data"]);
    }
  }
  return undefined;
}

export function findInvalidJsonJsValue(val: unknown): string | null {
  const ancestors = new WeakSet();
  const visited = new WeakSet();
  const stack: { node: unknown; exiting?: object }[] = [{ node: val }];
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
      if (toBinaryOrStringInput(current) !== undefined) {
        continue;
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
        continue;
      }
      visited.add(current);
      ancestors.add(current);
      stack.push({ node: null, exiting: current });
      if (Array.isArray(current)) {
        for (let i = current.length - 1; i >= 0; i--) {
          stack.push({ node: current[i] });
        }
      } else if (current instanceof Set || objTag === "[object Set]") {
        const items = Array.from(current as Iterable<unknown>);
        for (let i = items.length - 1; i >= 0; i--) {
          stack.push({ node: items[i] });
        }
      } else if (current instanceof Map || objTag === "[object Map]") {
        const entries = Array.from(current as Iterable<[unknown, unknown]>);
        for (let i = entries.length - 1; i >= 0; i--) {
          const entry = entries[i];
          if (entry !== undefined) {
            stack.push({ node: entry[1] });
            stack.push({ node: entry[0] });
          }
        }
      } else if (isRecord(current)) {
        const values = Object.values(current);
        for (let i = values.length - 1; i >= 0; i--) {
          stack.push({ node: values[i] });
        }
      }
    }
  }
  return null;
}

const TRAILING_COLUMN_OPTIONS_KEYS = new Set([
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "jsonColumn",
  "json_column",
  "dataColumn",
  "data_column",
  "path",
  "paths",
  "selectPaths",
  "select_paths",
  "selectPath",
  "select_path",
  "jsonPath",
  "json_path",
  "jsonPaths",
  "json_paths",
  "keys",
  "filterPaths",
  "filter_paths",
  "filters",
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
  "where_clause",
  "limit",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
  "offset",
  "skip",
  "pageOffset",
  "page_offset",
  "outputFormat",
  "output_format",
  "targetFormat",
  "target_format",
  "format",
  "mode",
  "sampleSize",
  "sample_size",
  "sample",
  "expectedVersion",
  "expected_version",
  "version",
  "arrayPath",
  "array_path",
  "targetPath",
  "target_path",
  "objectPath",
  "object_path",
  "value",
  "newValue",
  "new_value",
  "data",
  "mergeData",
  "merge_data",
  "patch",
  "values",
  "object",
  "json",
  "doc",
  "document",
  "deep",
  "deepMerge",
  "deep_merge",
  "recursive",
  "item",
  "element",
  "sets",
  "set",
  "updates",
  "entries",
]);

const COLUMN_OPTION_KEY_NAMES = [
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "jsonColumn",
  "json_column",
  "dataColumn",
  "data_column",
] as const;

const WHERE_CONDITION_ONLY_KEYS = new Set([
  "column",
  "col",
  "field",
  "columnName",
  "column_name",
  "operator",
  "op",
  "value",
  "val",
  "values",
  "isExpression",
  "is_expression",
  "rawExpression",
  "raw_expression",
]);

export function resolveConditionsPolymorphism(params: unknown): unknown {
  if (!isRecord(params)) return params;
  const target: Record<string, unknown> = { ...params };
  if (
    target["column"] === undefined &&
    isRecord(target["conditions"]) &&
    !(
      "operator" in target["conditions"] ||
      "op" in target["conditions"] ||
      "val" in target["conditions"] ||
      ("value" in target["conditions"] &&
        Object.keys(target["conditions"]).every((k) =>
          WHERE_CONDITION_ONLY_KEYS.has(k),
        ))
    )
  ) {
    const condObj = target["conditions"];
    const condKeys = Object.keys(condObj);
    if (
      condKeys.length > 0 &&
      COLUMN_OPTION_KEY_NAMES.some((k) => k in condObj) &&
      condKeys.every((k) => TRAILING_COLUMN_OPTIONS_KEYS.has(k))
    ) {
      delete target["conditions"];
      for (const [k, v] of Object.entries(condObj)) {
        if (
          k === "table" ||
          k === "tableName" ||
          k === "table_name" ||
          k === "name" ||
          k === "tbl"
        ) {
          if (target["table"] === undefined) {
            target[k] = v;
          }
        } else if (target[k] === undefined) {
          target[k] = v;
        }
      }
    }
  }
  if (target["whereClause"] === null) {
    delete target["whereClause"];
  }
  if (target["conditions"] === null) {
    delete target["conditions"];
  }
  if (typeof target["conditions"] === "string") {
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
  } else if (
    target["whereClause"] !== undefined &&
    (Array.isArray(target["whereClause"]) || isRecord(target["whereClause"]))
  ) {
    target["conditions"] = target["whereClause"];
    delete target["whereClause"];
  }
  return target;
}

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
