/**
 * JSON Operations Helpers
 *
 * Shared validation and normalization helpers for JSON query and aggregation tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { Buffer } from "node:buffer";
import {
  quoteSingleIdentifier,
  validateIdentifier,
  parseTableReference,
  unquoteIdentifier,
  validateJsonPath,
} from "../../../../utils/index.js";
import { validateColumnExists } from "../column-validation.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import {
  quoteTableColumn,
  normalizeConvenienceConditions,
} from "../core/convenience.js";
import {
  preprocessTableParams,
  validateConvenienceTableExists,
} from "../core/convenience-schemas.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isDateObject } from "../json-helpers/helpers.js";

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

function stripTablePrefix(
  colRef: string,
  resolvedTableName: string,
  resolvedSchema?: string | null,
): string {
  const unquoted = unquoteIdentifier(colRef);
  const tablePrefix = `${resolvedTableName.toLowerCase()}.`;
  const schemaTablePrefix =
    resolvedSchema !== undefined &&
    resolvedSchema !== null &&
    resolvedSchema !== ""
      ? `${resolvedSchema.toLowerCase()}.${tablePrefix}`
      : "";
  if (
    schemaTablePrefix !== "" &&
    unquoted.toLowerCase().startsWith(schemaTablePrefix) &&
    unquoted.length > schemaTablePrefix.length
  ) {
    return unquoteIdentifier(unquoted.slice(schemaTablePrefix.length));
  }
  if (unquoted.toLowerCase().startsWith(tablePrefix)) {
    return unquoteIdentifier(unquoted.slice(tablePrefix.length));
  }
  const parsed = parseTableReference(colRef);
  if (parsed.schema !== undefined && parsed.schema !== "") {
    if (parsed.schema.toLowerCase() === resolvedTableName.toLowerCase()) {
      return parsed.table;
    }
    if (
      resolvedSchema === undefined ||
      resolvedSchema === null ||
      resolvedSchema === "" ||
      parsed.schema.toLowerCase() === resolvedSchema.toLowerCase()
    ) {
      const innerUnquoted = unquoteIdentifier(parsed.table);
      if (
        innerUnquoted.toLowerCase().startsWith(tablePrefix) &&
        innerUnquoted.length > tablePrefix.length
      ) {
        return unquoteIdentifier(innerUnquoted.slice(tablePrefix.length));
      }
      const innerParsed = parseTableReference(parsed.table);
      if (
        innerParsed.schema !== undefined &&
        innerParsed.schema !== "" &&
        innerParsed.schema.toLowerCase() === resolvedTableName.toLowerCase() &&
        innerParsed.table !== ""
      ) {
        return innerParsed.table;
      }
    }
  }
  return colRef;
}

export function isRowidAlias(
  colRef: string,
  resolvedTableName: string,
  resolvedSchema?: string | null,
): boolean {
  const colName = unquoteIdentifier(
    stripTablePrefix(colRef, resolvedTableName, resolvedSchema),
  );
  return /^(rowid|_rowid_|oid)$/i.test(colName);
}

export function unwrapSinglePathParam(params: unknown): unknown {
  if (!isRecord(params)) return params;
  const rawPath =
    params["path"] instanceof Set ||
    Object.prototype.toString.call(params["path"]) === "[object Set]"
      ? Array.from(params["path"] as Iterable<unknown>)
      : params["path"];
  if (
    Array.isArray(rawPath) &&
    rawPath.length === 1 &&
    typeof rawPath[0] === "string"
  ) {
    return {
      ...params,
      path: rawPath[0],
    };
  }
  if (
    typeof rawPath === "string" &&
    rawPath.trim().startsWith("[") &&
    rawPath.trim().endsWith("]")
  ) {
    try {
      const parsed = JSON.parse(rawPath) as unknown;
      if (
        Array.isArray(parsed) &&
        parsed.length === 1 &&
        typeof parsed[0] === "string"
      ) {
        return {
          ...params,
          path: parsed[0],
        };
      }
    } catch {
      // fall through
    }
  }
  return params;
}

export function unwrapSingleStringFields(
  params: unknown,
  keys: readonly string[],
): unknown {
  if (!isRecord(params)) return params;
  let updated: Record<string, unknown> | undefined;
  for (const key of keys) {
    const rawVal =
      params[key] instanceof Set ||
      Object.prototype.toString.call(params[key]) === "[object Set]"
        ? Array.from(params[key] as Iterable<unknown>)
        : params[key];
    if (
      Array.isArray(rawVal) &&
      rawVal.length === 1 &&
      typeof rawVal[0] === "string"
    ) {
      updated ??= { ...params };
      updated[key] = rawVal[0];
    } else if (
      typeof rawVal === "string" &&
      rawVal.trim().startsWith("[") &&
      rawVal.trim().endsWith("]")
    ) {
      try {
        const parsed = JSON.parse(rawVal) as unknown;
        if (
          Array.isArray(parsed) &&
          parsed.length === 1 &&
          typeof parsed[0] === "string"
        ) {
          updated ??= { ...params };
          updated[key] = parsed[0];
        }
      } catch {
        // fall through
      }
    }
  }
  return updated ?? params;
}

export async function resolveAttachedSchemaPositionalShift(
  adapter: SqliteAdapter,
  params: unknown,
  thirdKey: "outputFormat" | "sampleSize" | "whereClause" | "path",
): Promise<unknown> {
  if (!isRecord(params)) return params;
  const rawTable = params["table"];
  const rawCol = params["column"];
  const shiftedFromValue =
    thirdKey === "path" &&
    params["path"] === undefined &&
    typeof params["value"] === "string" &&
    (params["conditions"] !== undefined || params["whereClause"] !== undefined);
  const rawThird = shiftedFromValue ? params["value"] : params[thirdKey];
  if (
    typeof rawTable !== "string" ||
    typeof rawCol !== "string" ||
    typeof rawThird !== "string"
  ) {
    return params;
  }
  const cleanSchema = unquoteIdentifier(rawTable.trim()).trim();
  const cleanTbl = unquoteIdentifier(rawCol.trim()).trim();
  const cleanThird = rawThird.trim();
  if (
    cleanSchema === "" ||
    cleanTbl === "" ||
    cleanThird === "" ||
    rawTable.includes(".") ||
    rawCol.includes(".")
  ) {
    return params;
  }
  if (
    thirdKey === "outputFormat" &&
    ["preserve", "text", "jsonb"].includes(
      cleanThird
        .replace(/^["'`]|["'`]$/g, "")
        .trim()
        .toLowerCase(),
    )
  ) {
    return params;
  }
  if (thirdKey === "sampleSize" && !isNaN(Number(cleanThird))) {
    return params;
  }
  if (thirdKey === "path" && cleanThird.startsWith("$")) {
    return params;
  }
  if (
    thirdKey === "whereClause" &&
    (/[=<>!()]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(
      cleanThird,
    ) ||
      cleanThird.startsWith("{") ||
      cleanThird.startsWith("["))
  ) {
    return params;
  }
  try {
    const dbRes = await adapter.executeReadQuery(
      `SELECT name FROM pragma_database_list WHERE (LOWER(name) = LOWER(?) OR LOWER(name) = LOWER(?)) AND LOWER(name) NOT IN ('main', 'temp')`,
      [cleanSchema, cleanTbl],
    );
    const attachedNames = new Set(
      (dbRes.rows ?? [])
        .map((r) =>
          typeof r["name"] === "string" ? r["name"].toLowerCase() : "",
        )
        .filter((n) => n !== ""),
    );
    const isFirstSchema = attachedNames.has(cleanSchema.toLowerCase());
    const isSecondSchema =
      !isFirstSchema &&
      (attachedNames.has(cleanTbl.toLowerCase()) ||
        ["main", "temp"].includes(cleanTbl.toLowerCase()));
    if (isFirstSchema || isSecondSchema) {
      const resolvedSchema = isFirstSchema ? cleanSchema : cleanTbl;
      const resolvedTbl = isFirstSchema ? cleanTbl : cleanSchema;
      const isSimple =
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(resolvedSchema) &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(resolvedTbl);
      const combinedTable = isSimple
        ? `${resolvedSchema}.${resolvedTbl}`
        : `"${resolvedSchema.replace(/"/g, '""')}"."${resolvedTbl.replace(/"/g, '""')}"`;
      if (
        (isSecondSchema || shiftedFromValue) &&
        (await validateConvenienceTableExists(adapter, combinedTable)) !== null
      ) {
        return params;
      }
      if (shiftedFromValue) {
        const next: Record<string, unknown> = { ...params };
        next["table"] = combinedTable;
        next["column"] = rawThird;
        if (params["conditions"] !== undefined) {
          const rawCondMap: unknown =
            typeof params["conditions"] === "object" &&
            params["conditions"] !== null
              ? Reflect.get(params["conditions"], "_rawConditionMap")
              : undefined;
          next["value"] =
            rawCondMap !== undefined ? rawCondMap : params["conditions"];
          delete next["conditions"];
        } else if (params["whereClause"] !== undefined) {
          next["value"] = params["whereClause"];
          delete next["whereClause"];
        }
        return next;
      }
      const next: Record<string, unknown> = Object.fromEntries(
        Object.entries(params).filter(([k]) => k !== thirdKey),
      );
      next["table"] = combinedTable;
      next["column"] = rawThird;
      if (
        (thirdKey === "path" ||
          thirdKey === "outputFormat" ||
          thirdKey === "sampleSize") &&
        typeof params["whereClause"] === "string"
      ) {
        const rawFourth = params["whereClause"].trim();
        const isFourthWhere =
          /[=<>!()]|--|\/\*|;|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(
            rawFourth,
          ) ||
          rawFourth.startsWith("{") ||
          rawFourth.startsWith("[");
        if (!isFourthWhere) {
          next[thirdKey] = params["whereClause"];
          delete next["whereClause"];
        }
      }
      return next;
    }
  } catch {
    // Ignore pragma errors and let normal validation proceed
  }
  return params;
}

function splitLastUnquotedDot(
  ref: string,
): { prefix: string; suffix: string } | null {
  let inQuote: string | null = null;
  let lastDot = -1;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i];
    if (inQuote !== null) {
      if (ch === inQuote) {
        if (i + 1 < ref.length && ref[i + 1] === inQuote) {
          i++;
        } else {
          inQuote = null;
        }
      } else if (inQuote === "[" && ch === "]") {
        inQuote = null;
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
    } else if (ch === ".") {
      lastDot = i;
    }
  }
  if (lastDot <= 0 || lastDot >= ref.length - 1) return null;
  return {
    prefix: ref.slice(0, lastDot).trim(),
    suffix: ref.slice(lastDot + 1).trim(),
  };
}

export async function resolveDottedTableColumnParam(
  adapter: SqliteAdapter,
  params: unknown,
  pathsTargetKey:
    | "path"
    | "paths"
    | "selectPaths"
    | "sets"
    | "value"
    | "mergeData"
    | "sampleSize"
    | "expectedVersion"
    | "outputFormat" = "path",
): Promise<unknown> {
  if (!isRecord(params)) return params;
  const rawTable = params["table"];
  const rawCol = params["column"];
  const isSetEntryRecord = (e: unknown): boolean =>
    isRecord(e) &&
    (typeof e["path"] === "string" || typeof e["jsonPath"] === "string") &&
    ("value" in e || "newValue" in e || "data" in e);
  const isRawColSetsPayload = (() => {
    if (
      Array.isArray(rawCol) ||
      rawCol instanceof Set ||
      Object.prototype.toString.call(rawCol) === "[object Set]"
    ) {
      const arr = Array.isArray(rawCol)
        ? rawCol
        : Array.from(rawCol as Iterable<unknown>);
      return arr.length > 0 && arr.every(isSetEntryRecord);
    }
    if (
      rawCol instanceof Map ||
      Object.prototype.toString.call(rawCol) === "[object Map]"
    ) {
      const entries = Array.from(rawCol as Iterable<[unknown, unknown]>);
      return (
        pathsTargetKey === "sets" &&
        entries.length > 0 &&
        entries.every(([k]) => typeof k === "string" && k.trim().startsWith("$"))
      );
    }
    if (isRecord(rawCol)) {
      if (isSetEntryRecord(rawCol)) return true;
      const keys = Object.keys(rawCol);
      return (
        pathsTargetKey === "sets" &&
        keys.length > 0 &&
        keys.every((k) => k.trim().startsWith("$"))
      );
    }
    if (typeof rawCol === "string") {
      const trimmed = rawCol.trim();
      if (
        (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            return parsed.length > 0 && parsed.every(isSetEntryRecord);
          }
          if (isRecord(parsed)) {
            if (isSetEntryRecord(parsed)) return true;
            const keys = Object.keys(parsed);
            return (
              pathsTargetKey === "sets" &&
              keys.length > 0 &&
              keys.every((k) => k.trim().startsWith("$"))
            );
          }
        } catch {
          return false;
        }
      }
    }
    return false;
  })();
  const isRawColCondArray = (() => {
    if (isRawColSetsPayload) return false;
    if (
      Array.isArray(rawCol) ||
      rawCol instanceof Set ||
      Object.prototype.toString.call(rawCol) === "[object Set]"
    ) {
      const arr = Array.isArray(rawCol)
        ? rawCol
        : Array.from(rawCol as Iterable<unknown>);
      return arr.length > 0 && arr.every((e) => isRecord(e));
    }
    if (typeof rawCol === "string" && rawCol.trim().startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(rawCol.trim());
        return (
          Array.isArray(parsed) &&
          parsed.length > 0 &&
          parsed.every((e) => isRecord(e))
        );
      } catch {
        return false;
      }
    }
    return false;
  })();
  const isRawColPathsLike =
    !isRawColSetsPayload &&
    !isRawColCondArray &&
    (Array.isArray(rawCol) ||
      rawCol instanceof Set ||
      Object.prototype.toString.call(rawCol) === "[object Set]" ||
      (typeof rawCol === "string" &&
        (rawCol.trim().startsWith("[") || rawCol.includes(","))));
  const isRawColWhereCondition =
    !isRawColSetsPayload &&
    isRecord(rawCol) &&
    ("column" in rawCol || "field" in rawCol || "col" in rawCol) &&
    ("operator" in rawCol ||
      "op" in rawCol ||
      "value" in rawCol ||
      "val" in rawCol) &&
    !Object.keys(rawCol).some((k) => k.trim().startsWith("$"));
  const isRawColFilterOrCondObj =
    !isRawColSetsPayload &&
    (isRecord(rawCol) ||
      rawCol instanceof Map ||
      Object.prototype.toString.call(rawCol) === "[object Map]" ||
      (typeof rawCol === "string" &&
        rawCol.trim().startsWith("{") &&
        rawCol.trim().endsWith("}")));
  const isRawColWhereClauseStr =
    typeof rawCol === "string" &&
    !rawCol.trim().startsWith("$") &&
    !rawCol.trim().startsWith("[") &&
    !rawCol.trim().startsWith("{") &&
    /[=<>!]|--|\/\*|;|^\s*not\s+|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(
      rawCol,
    );
  const isRawColOutputFormatStr =
    pathsTargetKey === "outputFormat" &&
    typeof rawCol === "string" &&
    /^(?:preserve|text|jsonb)$/i.test(
      rawCol
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim(),
    );
  if (
    typeof rawTable === "string" &&
    (rawCol === undefined ||
      rawCol === null ||
      (typeof rawCol === "string" && rawCol.trim().startsWith("$")) ||
      isRawColSetsPayload ||
      isRawColCondArray ||
      isRawColPathsLike ||
      isRawColFilterOrCondObj ||
      isRawColWhereClauseStr ||
      isRawColOutputFormatStr ||
      typeof rawCol === "number" ||
      typeof rawCol === "bigint" ||
      (typeof rawCol === "string" &&
        /^-?\d+$/.test(
          rawCol
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim(),
        )) ||
      pathsTargetKey === "value" ||
      pathsTargetKey === "mergeData")
  ) {
    const trimmedRawTable = rawTable.trim();
    const unquotedRawTable = unquoteIdentifier(trimmedRawTable);
    const split =
      splitLastUnquotedDot(trimmedRawTable) ??
      (unquotedRawTable !== trimmedRawTable
        ? splitLastUnquotedDot(unquotedRawTable)
        : null);
    if (split !== null) {
      const directExists = await validateConvenienceTableExists(
        adapter,
        rawTable,
      );
      if (directExists !== null) {
        let resolvedPrefix = split.prefix;
        let resolvedSuffix = split.suffix;
        let prefixExists = await validateConvenienceTableExists(
          adapter,
          resolvedPrefix,
        );
        if (prefixExists !== null) {
          const unquotedSuffix = unquoteIdentifier(split.suffix.trim());
          if (unquotedSuffix !== split.suffix.trim()) {
            const innerSplit = splitLastUnquotedDot(unquotedSuffix);
            if (innerSplit !== null) {
              const candidatePrefix = `${split.prefix}.${innerSplit.prefix}`;
              const candidateExists = await validateConvenienceTableExists(
                adapter,
                candidatePrefix,
              );
              if (candidateExists === null) {
                resolvedPrefix = candidatePrefix;
                resolvedSuffix = innerSplit.suffix;
                prefixExists = null;
              }
            }
          }
          if (prefixExists !== null) {
            const prefixSplit = splitLastUnquotedDot(split.prefix);
            if (prefixSplit !== null) {
              const candidateTable = prefixSplit.prefix;
              const candidateColumn = `${unquoteIdentifier(prefixSplit.suffix)}.${unquoteIdentifier(split.suffix)}`;
              const candidateTableExists = await validateConvenienceTableExists(
                adapter,
                candidateTable,
              );
              if (candidateTableExists === null) {
                try {
                  const matchedCol = await validateColumnExists(
                    adapter,
                    candidateTable,
                    quoteSingleIdentifier(candidateColumn),
                  );
                  if (
                    matchedCol.toLowerCase() === candidateColumn.toLowerCase()
                  ) {
                    resolvedPrefix = candidateTable;
                    resolvedSuffix = quoteSingleIdentifier(matchedCol);
                    prefixExists = null;
                  }
                } catch {
                  // Ignore if dotted column does not exist on candidateTable
                }
              }
            }
          }
        }
        const isSwappedMainOrPathSchema =
          (pathsTargetKey === "value" &&
            typeof rawCol === "string" &&
            !rawCol.trim().startsWith("$") &&
            splitLastUnquotedDot(rawCol.trim()) === null &&
            ((typeof params["path"] === "string" &&
              params["path"].trim().startsWith("$") &&
              params["value"] !== undefined) ||
              (["main", "temp"].includes(
                unquoteIdentifier(rawCol.trim()).trim().toLowerCase(),
              ) &&
                params["value"] !== undefined &&
                !isRecord(params["value"]) &&
                !Array.isArray(params["value"])))) ||
          (pathsTargetKey === "mergeData" &&
            typeof rawCol === "string" &&
            !rawCol.trim().startsWith("{") &&
            splitLastUnquotedDot(rawCol.trim()) === null &&
            params["mergeData"] !== undefined);
        const isUnquotedDottedTableColumnFallback =
          splitLastUnquotedDot(trimmedRawTable) !== null &&
          (rawCol === undefined ||
            rawCol === null ||
            (typeof rawCol === "string" && rawCol.trim().startsWith("$")) ||
            isRawColPathsLike) &&
          !/^(?:main|temp)$/i.test(
            unquoteIdentifier(resolvedPrefix.trim()).trim(),
          );
        if (
          (prefixExists === null || isUnquotedDottedTableColumnFallback) &&
          !isSwappedMainOrPathSchema
        ) {
          const nextParams: Record<string, unknown> = {
            ...params,
            table: resolvedPrefix,
            column: resolvedSuffix,
          };
          if (isRawColSetsPayload) {
            if (params["sets"] === undefined) {
              nextParams["sets"] = rawCol;
              if (params["path"] !== undefined) {
                if (params["conditions"] === undefined) {
                  nextParams["conditions"] = params["path"];
                } else if (params["expectedVersion"] === undefined) {
                  nextParams["expectedVersion"] = params["conditions"];
                  nextParams["conditions"] = params["path"];
                }
                delete nextParams["path"];
              }
            }
          } else if (typeof rawCol === "string" && rawCol.trim().startsWith("$")) {
            if (pathsTargetKey === "paths") {
              if (
                typeof params["path"] === "string" &&
                params["path"].trim().startsWith("$")
              ) {
                nextParams["paths"] = [rawCol, params["path"]];
                delete nextParams["path"];
              } else if (Array.isArray(params["paths"])) {
                nextParams["paths"] = [
                  rawCol,
                  ...(params["paths"] as unknown[]),
                ];
              } else if (
                params["paths"] === undefined &&
                params["path"] === undefined
              ) {
                nextParams["paths"] = rawCol;
              } else if (params["path"] !== undefined) {
                nextParams["path"] = rawCol;
                if (params["conditions"] === undefined) {
                  nextParams["conditions"] = params["path"];
                } else if (params["expectedVersion"] === undefined) {
                  nextParams["expectedVersion"] = params["conditions"];
                  nextParams["conditions"] = params["path"];
                }
              }
            } else if (
              pathsTargetKey === "selectPaths" &&
              params["selectPaths"] === undefined
            ) {
              nextParams["selectPaths"] = rawCol;
            } else if (
              params["path1"] !== undefined &&
              params["path2"] === undefined
            ) {
              nextParams["path1"] = rawCol;
              nextParams["path2"] = params["path1"];
            } else if (
              params["path1"] === undefined &&
              params["path2"] !== undefined
            ) {
              nextParams["path1"] = rawCol;
            } else if (params["path"] === undefined) {
              nextParams["path"] = rawCol;
            } else if (params["value"] === undefined) {
              nextParams["path"] = rawCol;
              nextParams["value"] = params["path"];
            } else {
              nextParams["path"] = rawCol;
              nextParams["value"] = params["path"];
              if (
                typeof params["value"] === "number" ||
                typeof params["value"] === "bigint" ||
                (typeof params["value"] === "string" &&
                  /^\s*-?\d+\s*$/.test(params["value"]))
              ) {
                if (params["expectedVersion"] === undefined) {
                  nextParams["expectedVersion"] = params["value"];
                }
              } else if (params["conditions"] === undefined) {
                nextParams["conditions"] = params["value"];
              } else if (params["expectedVersion"] === undefined) {
                nextParams["expectedVersion"] = params["conditions"];
                nextParams["conditions"] = params["value"];
              }
            }
          } else if (pathsTargetKey === "value" && rawCol !== undefined) {
            const shiftedAfterVal =
              params["value"] !== undefined ? params["value"] : params["path"];
            nextParams["value"] = rawCol;
            if (params["path"] !== undefined && params["value"] === undefined) {
              delete nextParams["path"];
            }
            if (shiftedAfterVal !== undefined) {
              if (
                typeof shiftedAfterVal === "number" ||
                typeof shiftedAfterVal === "bigint" ||
                (typeof shiftedAfterVal === "string" &&
                  /^\s*-?\d+\s*$/.test(shiftedAfterVal))
              ) {
                if (params["expectedVersion"] === undefined) {
                  nextParams["expectedVersion"] = shiftedAfterVal;
                }
              } else if (
                params["conditions"] === undefined &&
                params["whereClause"] === undefined
              ) {
                nextParams["conditions"] = shiftedAfterVal;
              } else if (params["expectedVersion"] === undefined) {
                nextParams["expectedVersion"] = params["conditions"];
                nextParams["conditions"] = shiftedAfterVal;
              }
            }
          } else if (pathsTargetKey === "mergeData" && rawCol !== undefined) {
            const shiftedAfterMerge = params["mergeData"];
            nextParams["mergeData"] = rawCol;
            if (shiftedAfterMerge !== undefined) {
              if (typeof shiftedAfterMerge === "boolean") {
                if (params["deep"] === undefined) {
                  nextParams["deep"] = shiftedAfterMerge;
                }
              } else if (
                typeof shiftedAfterMerge === "number" ||
                typeof shiftedAfterMerge === "bigint" ||
                (typeof shiftedAfterMerge === "string" &&
                  /^\s*-?\d+\s*$/.test(shiftedAfterMerge))
              ) {
                if (params["expectedVersion"] === undefined) {
                  nextParams["expectedVersion"] = shiftedAfterMerge;
                }
              } else if (
                params["conditions"] === undefined &&
                params["whereClause"] === undefined
              ) {
                nextParams["conditions"] = shiftedAfterMerge;
              } else if (params["expectedVersion"] === undefined) {
                nextParams["expectedVersion"] = params["conditions"];
                nextParams["conditions"] = shiftedAfterMerge;
              }
            }
          } else if (isRawColPathsLike) {
            const targetKey =
              pathsTargetKey === "selectPaths"
                ? "selectPaths"
                : pathsTargetKey === "path"
                  ? "path"
                  : "paths";
            if (params[targetKey] === undefined) {
              nextParams[targetKey] = rawCol;
            }
          } else if (isRawColWhereCondition || isRawColCondArray) {
            if (params["conditions"] === undefined) {
              nextParams["conditions"] = rawCol;
            }
          } else if (isRawColFilterOrCondObj) {
            if (
              pathsTargetKey === "selectPaths" &&
              params["filterPaths"] === undefined
            ) {
              nextParams["filterPaths"] = rawCol;
            } else if (params["conditions"] === undefined) {
              nextParams["conditions"] = rawCol;
            }
          } else if (isRawColWhereClauseStr) {
            if (params["whereClause"] === undefined) {
              nextParams["whereClause"] = rawCol;
            }
          } else if (isRawColOutputFormatStr) {
            if (params["outputFormat"] === undefined) {
              nextParams["outputFormat"] = rawCol;
            }
          } else if (
            rawCol !== undefined &&
            rawCol !== null &&
            (typeof rawCol !== "string" ||
              /^-?\d+$/.test(
                rawCol
                  .trim()
                  .replace(/^["'`]|["'`]$/g, "")
                  .trim(),
              ))
          ) {
            if (pathsTargetKey === "sampleSize") {
              if (params["sampleSize"] === undefined) {
                nextParams["sampleSize"] = rawCol;
              }
            } else if (
              pathsTargetKey === "expectedVersion" ||
              pathsTargetKey === "outputFormat"
            ) {
              if (params["expectedVersion"] === undefined) {
                nextParams["expectedVersion"] = rawCol;
              }
            } else if (params["limit"] === undefined) {
              nextParams["limit"] = rawCol;
            } else if (params["offset"] === undefined) {
              nextParams["offset"] = params["limit"];
              nextParams["limit"] = rawCol;
            }
          }
          const resolvedNext =
            pathsTargetKey === "value" ||
            pathsTargetKey === "mergeData" ||
            nextParams["conditions"] !== params["conditions"] ||
            nextParams["whereClause"] !== params["whereClause"]
              ? (resolveConditionsPolymorphism(nextParams) as Record<
                  string,
                  unknown
                >)
              : nextParams;
          return pathsTargetKey === "path" || pathsTargetKey === "value"
            ? unwrapSinglePathParam(resolvedNext)
            : resolvedNext;
        }
      }
    }
  }
  if (
    typeof rawTable === "string" &&
    typeof rawCol === "string" &&
    splitLastUnquotedDot(rawTable.trim()) === null
  ) {
    const colSplit = splitLastUnquotedDot(rawCol.trim());
    if (colSplit !== null) {
      const directExists = await validateConvenienceTableExists(
        adapter,
        rawTable,
      );
      if (directExists !== null) {
        const cleanSchema = unquoteIdentifier(rawTable.trim()).trim();
        const cleanTbl = unquoteIdentifier(colSplit.prefix).trim();
        const isSimple =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchema) &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTbl);
        const combinedTable = isSimple
          ? `${cleanSchema}.${cleanTbl}`
          : `"${cleanSchema.replace(/"/g, '""')}"."${cleanTbl.replace(/"/g, '""')}"`;
        const combinedExists = await validateConvenienceTableExists(
          adapter,
          combinedTable,
        );
        if (combinedExists === null) {
          return {
            ...params,
            table: combinedTable,
            column: colSplit.suffix,
          };
        }
      }
    }
  }
  if (
    typeof rawTable === "string" &&
    typeof rawCol === "string" &&
    splitLastUnquotedDot(rawCol.trim()) === null
  ) {
    const trimmedRawTable = rawTable.trim();
    const unquotedRawTable = unquoteIdentifier(trimmedRawTable);
    const tblSplit =
      splitLastUnquotedDot(trimmedRawTable) ??
      (unquotedRawTable !== trimmedRawTable
        ? splitLastUnquotedDot(unquotedRawTable)
        : null);
    if (tblSplit !== null) {
      const directExists = await validateConvenienceTableExists(
        adapter,
        rawTable,
      );
      if (directExists !== null) {
        const cleanSchema = unquoteIdentifier(rawCol.trim()).trim();
        const cleanTbl = unquoteIdentifier(tblSplit.prefix).trim();
        const isSimple =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanSchema) &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanTbl);
        const combinedTable = isSimple
          ? `${cleanSchema}.${cleanTbl}`
          : `"${cleanSchema.replace(/"/g, '""')}"."${cleanTbl.replace(/"/g, '""')}"`;
        const combinedExists = await validateConvenienceTableExists(
          adapter,
          combinedTable,
        );
        if (combinedExists === null) {
          return {
            ...params,
            table: combinedTable,
            column: tblSplit.suffix,
          };
        }
        if (!rawCol.trim().startsWith("$")) {
          const revSchema = unquoteIdentifier(tblSplit.suffix).trim();
          const revTbl = cleanTbl;
          if (revSchema !== "" && revTbl !== "") {
            const isRevSimple =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(revSchema) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(revTbl);
            const reversedTable = isRevSimple
              ? `${revSchema}.${revTbl}`
              : `"${revSchema.replace(/"/g, '""')}"."${revTbl.replace(/"/g, '""')}"`;
            const reversedExists = await validateConvenienceTableExists(
              adapter,
              reversedTable,
            );
            if (reversedExists === null) {
              return {
                ...params,
                table: reversedTable,
              };
            }
          }
        }
      }
    }
  }
  if (rawTable === undefined && typeof rawCol === "string") {
    const split = splitLastUnquotedDot(rawCol.trim());
    if (split !== null) {
      const candidateParams = preprocessTableParams({
        ...params,
        table: split.prefix,
        column: split.suffix,
      });
      const candidateTable =
        isRecord(candidateParams) &&
        typeof candidateParams["table"] === "string"
          ? candidateParams["table"]
          : split.prefix;
      const prefixExists = await validateConvenienceTableExists(
        adapter,
        candidateTable,
      );
      if (prefixExists === null) {
        return isRecord(candidateParams)
          ? candidateParams
          : {
              ...params,
              table: candidateTable,
              column: split.suffix,
            };
      }
    }
  }
  return params;
}

export async function resolveNormalizedConditions<
  T extends { column: string; isExpression?: boolean | undefined },
>(
  adapter: SqliteAdapter,
  rawTable: string,
  resolvedTarget: { table: string; safeTable: string; schema?: string },
  conditions?: T[],
): Promise<T[] | undefined> {
  if (!conditions) return undefined;
  const resolvedColMap = new Map<string, string>();
  for (const cond of conditions) {
    if (!cond.isExpression) {
      const rawCondCol = quoteTableColumn(
        cond.column,
        resolvedTarget.table,
        resolvedTarget.schema,
      );
      try {
        const resolvedCondCol = await validateColumnExists(
          adapter,
          rawTable,
          cond.column,
        );
        if (
          resolvedCondCol.toLowerCase() ===
            unquoteIdentifier(cond.column).toLowerCase() ||
          resolvedCondCol.toLowerCase() ===
            unquoteIdentifier(rawCondCol).toLowerCase()
        ) {
          resolvedColMap.set(cond.column, resolvedCondCol);
        }
      } catch (colErr: unknown) {
        if (
          isRowidAlias(cond.column, resolvedTarget.table, resolvedTarget.schema)
        ) {
          try {
            const safeRowidCol = quoteTableColumn(
              cond.column,
              resolvedTarget.table,
              resolvedTarget.schema,
            );
            await adapter.executeReadQuery(
              `SELECT ${safeRowidCol} FROM ${resolvedTarget.safeTable} LIMIT 0`,
            );
          } catch {
            throw colErr;
          }
        } else {
          throw colErr;
        }
      }
    }
  }
  return normalizeConvenienceConditions(
    conditions,
    resolvedTarget.table,
    resolvedColMap,
    resolvedTarget.schema,
  );
}

export async function resolveValidatedColumnAndConditions<
  T extends { column: string; isExpression?: boolean | undefined },
>(
  adapter: SqliteAdapter,
  rawTable: string,
  resolvedTarget: { table: string; safeTable: string; schema?: string },
  column: string,
  conditions?: T[],
): Promise<{
  safeColumn: string;
  normalizedConditions: T[] | undefined;
}> {
  const rawSafeMainCol = quoteTableColumn(
    column,
    resolvedTarget.table,
    resolvedTarget.schema,
  );
  const resolvedMainCol = await validateColumnExists(
    adapter,
    rawTable,
    column,
  );
  const safeColumn =
    resolvedMainCol.toLowerCase() === unquoteIdentifier(column).toLowerCase() ||
    resolvedMainCol.toLowerCase() ===
      unquoteIdentifier(rawSafeMainCol).toLowerCase()
      ? quoteSingleIdentifier(resolvedMainCol)
      : rawSafeMainCol;

  const normalizedConditions = await resolveNormalizedConditions(
    adapter,
    rawTable,
    resolvedTarget,
    conditions,
  );

  return { safeColumn, normalizedConditions };
}

export async function resolveAndValidateGroupColumn(
  adapter: SqliteAdapter,
  rawTable: string,
  resolvedTableName: string,
  colInput: string,
  safeTable?: string,
  resolvedSchema?: string | null,
): Promise<string> {
  const stripped = stripTablePrefix(colInput, resolvedTableName, resolvedSchema);
  const colPart = unquoteIdentifier(stripped);

  if (
    colPart.includes("\0") ||
    /[();'"{}[\]$\\]|--|\/\*/.test(colPart) ||
    colPart.trim() === ""
  ) {
    validateIdentifier(colPart);
  }
  const rawSafeCol = quoteTableColumn(
    colInput,
    resolvedTableName,
    resolvedSchema,
  );
  let resolvedCol: string;
  try {
    resolvedCol = await validateColumnExists(adapter, rawTable, colInput);
  } catch (err: unknown) {
    if (isRowidAlias(colInput, resolvedTableName, resolvedSchema)) {
      const safeRowidCol = quoteTableColumn(
        stripped,
        resolvedTableName,
        resolvedSchema,
      );
      if (safeTable !== undefined) {
        try {
          await adapter.executeReadQuery(
            `SELECT ${safeRowidCol} FROM ${safeTable} LIMIT 0`,
          );
          return safeRowidCol;
        } catch {
          throw err;
        }
      }
      return safeRowidCol;
    }
    if (!colPart.includes(".")) {
      validateIdentifier(colPart);
    }
    throw err;
  }
  return resolvedCol.toLowerCase() ===
    unquoteIdentifier(colInput).toLowerCase() ||
    resolvedCol.toLowerCase() === unquoteIdentifier(rawSafeCol).toLowerCase()
    ? quoteSingleIdentifier(resolvedCol)
    : rawSafeCol;
}

export async function resolveAndValidateAggregateExpression(
  adapter: SqliteAdapter,
  rawTable: string,
  resolvedTableName: string,
  aggExpr: string,
  safeTable?: string,
  resolvedSchema?: string | null,
): Promise<string> {
  const match = /^(\w+)\s*\(\s*(DISTINCT\s+)?(.+?)\s*\)$/i.exec(
    aggExpr.trim(),
  );
  if (!match?.[1] || !match[3]) {
    return aggExpr;
  }
  const funcName = match[1].toUpperCase();
  const distinctPart = match[2] ? "DISTINCT " : "";
  const innerArgs = match[3].trim();
  if (innerArgs === "*") {
    return `${funcName}(*)`;
  }
  const jsonExtractMatch =
    /^json_extract\s*\(\s*((?:[a-zA-Z_]\w*|"(?:[^"]|"")+")(?:\.(?:[a-zA-Z_]\w*|"(?:[^"]|"")+"))*)\s*,\s*'((?:[^']|'')*)'\s*\)(?:\s*,\s*('(?:[^']|'')*'))?$/i.exec(
      innerArgs,
    );
  if (
    jsonExtractMatch?.[1] !== undefined &&
    jsonExtractMatch[2] !== undefined
  ) {
    const resolvedCol = await resolveAndValidateGroupColumn(
      adapter,
      rawTable,
      resolvedTableName,
      jsonExtractMatch[1].trim(),
      safeTable,
      resolvedSchema,
    );
    if (jsonExtractMatch[3] !== undefined) {
      return `${funcName}(${distinctPart}json_extract(${resolvedCol}, '${jsonExtractMatch[2]}'), ${jsonExtractMatch[3]})`;
    }
    return `${funcName}(${distinctPart}json_extract(${resolvedCol}, '${jsonExtractMatch[2]}'))`;
  }
  const colWithSepMatch =
    /^((?:[a-zA-Z_]\w*|"(?:[^"]|"")+")(?:\.(?:[a-zA-Z_]\w*|"(?:[^"]|"")+"))*)(?:\s*,\s*('(?:[^']|'')*'))?$/i.exec(
      innerArgs,
    );
  const colArg =
    colWithSepMatch?.[1]?.trim() ??
    innerArgs.split(/\s*,\s*(?=(?:[^']*'[^']*')*[^']*$)/)[0]?.trim() ??
    "";
  const sepArg = colWithSepMatch?.[2]?.trim();
  const resolvedCol = await resolveAndValidateGroupColumn(
    adapter,
    rawTable,
    resolvedTableName,
    colArg,
    safeTable,
    resolvedSchema,
  );
  if (sepArg !== undefined) {
    return `${funcName}(${distinctPart}${resolvedCol}, ${sepArg})`;
  }
  return `${funcName}(${distinctPart}${resolvedCol})`;
}
