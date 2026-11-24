/**
 * Analyze JSON Schema Helpers
 *
 * Schema inference, positional argument recovery, batched row scanning,
 * and property nullability helpers for sqlite_json_analyze_schema.
 */

import { Buffer } from "node:buffer";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { findInvalidJsonJsValue } from "../json-operations/helpers.js";
import { collectNestedObjects } from "./read-filters.js";

export interface PropertyType {
  type: string;
  nullable: boolean;
  count: number;
  itemType?: string;
  properties?: Record<string, PropertyType>;
}

export interface SchemaAnalysisState {
  properties: Record<string, PropertyType>;
  objectCounts: WeakMap<Record<string, PropertyType>, number>;
  nullCount: number;
  errorCount: number;
  rootType: string;
  rootItemType: string | undefined;
}

const MAX_OBJECT_DEPTH = 10;

export function inferStringFormat(str: string): string {
  const isoDateTimeMatch =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/.exec(
      str,
    );
  if (isoDateTimeMatch) {
    const year = Number(isoDateTimeMatch[1]);
    const month = Number(isoDateTimeMatch[2]);
    const day = Number(isoDateTimeMatch[3]);
    const hour = Number(isoDateTimeMatch[4]);
    const min = Number(isoDateTimeMatch[5]);
    const sec = Number(isoDateTimeMatch[6]);
    const d = new Date(Date.UTC(year, month - 1, day, hour, min, sec));
    if (
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31 &&
      hour >= 0 &&
      hour <= 23 &&
      min >= 0 &&
      min <= 59 &&
      sec >= 0 &&
      sec <= 59 &&
      d.getUTCFullYear() === year &&
      d.getUTCMonth() === month - 1 &&
      d.getUTCDate() === day
    ) {
      return "datetime";
    }
    return "string";
  }
  const isoDateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (isoDateMatch) {
    const year = Number(isoDateMatch[1]);
    const month = Number(isoDateMatch[2]);
    const day = Number(isoDateMatch[3]);
    const d = new Date(Date.UTC(year, month - 1, day));
    if (
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31 &&
      d.getUTCFullYear() === year &&
      d.getUTCMonth() === month - 1 &&
      d.getUTCDate() === day
    ) {
      return "date";
    }
    return "string";
  }
  return "string";
}

function classifyElementValueType(item: unknown): string {
  if (item === null) return "null";
  if (Array.isArray(item)) return "array";
  if (typeof item === "string") return inferStringFormat(item);
  return typeof item;
}

function inferArrayElementType(
  arr: unknown[],
  existingItemType?: string,
): string | undefined {
  if (arr.length === 0) return existingItemType;
  let currentItemType = "null";
  const len = Math.min(arr.length, 100);
  for (let j = 0; j < len; j++) {
    const nextItemType = classifyElementValueType(arr[j]);
    if (currentItemType === "null") {
      currentItemType = nextItemType;
    } else if (nextItemType !== "null" && nextItemType !== currentItemType) {
      currentItemType = "mixed";
      break;
    }
  }
  if (existingItemType === undefined || existingItemType === "null") {
    return currentItemType;
  }
  if (existingItemType !== currentItemType && currentItemType !== "null") {
    return "mixed";
  }
  return existingItemType;
}

function formatSchemaTableQualified(schema: string, table: string): string {
  const isSimple =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table);
  return isSimple
    ? `${schema}.${table}`
    : `"${schema.replace(/"/g, '""')}"."${table.replace(/"/g, '""')}"`;
}

/**
 * Recover positional/attached-DB swapped arguments in Code Mode when `sampleSize`
 * received an identifier string instead of a number.
 */
export async function resolveAnalyzeSchemaSwappedArgs(
  adapter: SqliteAdapter,
  aliasedParams: unknown,
): Promise<unknown> {
  if (
    !isRecord(aliasedParams) ||
    typeof aliasedParams["table"] !== "string" ||
    typeof aliasedParams["column"] !== "string" ||
    typeof aliasedParams["sampleSize"] !== "string"
  ) {
    return aliasedParams;
  }
  const sampleTrimmed = aliasedParams["sampleSize"].trim();
  if (sampleTrimmed === "" || !isNaN(Number(sampleTrimmed))) {
    return aliasedParams;
  }

  const tblRef = aliasedParams["table"].trim();
  const colRef = aliasedParams["column"].trim();
  const candidateSchema = unquoteIdentifier(tblRef).trim();
  const candidateSecondSchema = unquoteIdentifier(colRef).trim();
  const knownSchemas = new Set<string>(["main", "temp"]);
  try {
    const dbList = await adapter.executeReadQuery("PRAGMA database_list", []);
    for (const r of dbList.rows ?? []) {
      if (typeof r["name"] === "string") {
        knownSchemas.add(r["name"].toLowerCase());
      }
    }
  } catch {
    // Ignore pragma error
  }

  const parsedTbl = parseTableReference(tblRef);
  const hasKnownTblSchema =
    parsedTbl.schema !== undefined &&
    parsedTbl.schema !== "" &&
    knownSchemas.has(parsedTbl.schema.toLowerCase());
  if (hasKnownTblSchema) return aliasedParams;

  if (knownSchemas.has(candidateSchema.toLowerCase())) {
    return {
      ...aliasedParams,
      table: formatSchemaTableQualified(candidateSchema, candidateSecondSchema),
      column: sampleTrimmed,
      sampleSize: undefined,
    };
  }
  if (knownSchemas.has(candidateSecondSchema.toLowerCase())) {
    return {
      ...aliasedParams,
      table: formatSchemaTableQualified(candidateSecondSchema, candidateSchema),
      column: sampleTrimmed,
      sampleSize: undefined,
    };
  }
  return aliasedParams;
}

function analyzeObjectPropertyEntry(
  key: string,
  value: unknown,
  targetProps: Record<string, PropertyType>,
  depth: number,
  objectCounts: WeakMap<Record<string, PropertyType>, number>,
): void {
  const propInfo = targetProps[key];
  if (!propInfo) return;
  propInfo.count++;

  const valueType = classifyElementValueType(value);
  if (value === null) {
    propInfo.nullable = true;
  } else if (Array.isArray(value)) {
    const inferredElem = inferArrayElementType(value, propInfo.itemType);
    if (inferredElem !== undefined) {
      propInfo.itemType = inferredElem;
    }
  }

  if (propInfo.type === "unknown" || propInfo.type === "null") {
    propInfo.type = valueType;
  } else if (propInfo.type !== valueType && valueType !== "null") {
    propInfo.type = "mixed";
  }

  if (isRecord(value)) {
    propInfo.properties ??= {};
    analyzeObjectProperties(value, propInfo.properties, depth + 1, objectCounts);
    return;
  }
  if (Array.isArray(value)) {
    const objectsInArray = collectNestedObjects(value, 10);
    for (const item of objectsInArray) {
      propInfo.properties ??= {};
      analyzeObjectProperties(item, propInfo.properties, depth + 1, objectCounts);
    }
  }
}

function analyzeObjectProperties(
  obj: Record<string, unknown>,
  targetProps: Record<string, PropertyType>,
  depth: number,
  objectCounts: WeakMap<Record<string, PropertyType>, number>,
): void {
  objectCounts.set(targetProps, (objectCounts.get(targetProps) ?? 0) + 1);
  if (depth > MAX_OBJECT_DEPTH) return;
  let propCount = Object.keys(targetProps).length;

  for (const key in obj) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      continue;
    }
    if (!Object.hasOwn(obj, key)) continue;

    if (!Object.hasOwn(targetProps, key)) {
      if (propCount >= 100) continue;
      propCount++;
      Object.defineProperty(targetProps, key, {
        value: { type: "unknown", nullable: false, count: 0 },
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    analyzeObjectPropertyEntry(
      key,
      obj[key],
      targetProps,
      depth,
      objectCounts,
    );
  }
}

function analyzeSchemaRow(
  row: Record<string, unknown>,
  state: SchemaAnalysisState,
): void {
  const jsonData = row["json_data"];
  const isValid = row["is_valid"];
  if (isValid === 0) {
    state.errorCount++;
    return;
  }
  if (jsonData === null || jsonData === undefined) {
    state.nullCount++;
    return;
  }

  try {
    const jsonStr = Buffer.isBuffer(jsonData)
      ? jsonData.toString("utf8")
      : jsonData instanceof Uint8Array
        ? Buffer.from(jsonData).toString("utf8")
        : jsonData;
    const parsed: unknown =
      typeof jsonStr === "string" ? JSON.parse(jsonStr) : jsonStr;

    if (parsed === null) {
      state.nullCount++;
      return;
    }
    if (findInvalidJsonJsValue(parsed) !== null) {
      state.errorCount++;
      return;
    }

    const currentRootType = classifyElementValueType(parsed);
    if (Array.isArray(parsed)) {
      state.rootItemType = inferArrayElementType(parsed, state.rootItemType);
    }
    if (state.rootType === "unknown" || state.rootType === "null") {
      state.rootType = currentRootType;
    } else if (state.rootType !== currentRootType && currentRootType !== "null") {
      state.rootType = "mixed";
    }

    if (isRecord(parsed)) {
      analyzeObjectProperties(parsed, state.properties, 1, state.objectCounts);
      return;
    }
    if (Array.isArray(parsed)) {
      const objectsInArray = collectNestedObjects(parsed, MAX_OBJECT_DEPTH);
      for (const item of objectsInArray) {
        analyzeObjectProperties(item, state.properties, 1, state.objectCounts);
      }
    }
  } catch {
    state.errorCount++;
  }
}

/**
 * Analyze sampled rows in chunks of 500, yielding to the event loop between chunks.
 */
export async function analyzeSchemaRowsInBatches(
  rows: Record<string, unknown>[],
  state: SchemaAnalysisState,
): Promise<void> {
  const chunkStarts: number[] = [];
  for (let i = 0; i < rows.length; i += 500) {
    chunkStarts.push(i);
  }
  await chunkStarts.reduce<Promise<void>>(async (prev, start) => {
    await prev;
    if (start > 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const end = Math.min(start + 500, rows.length);
    for (let i = start; i < end; i++) {
      const row = rows[i];
      if (row) analyzeSchemaRow(row, state);
    }
  }, Promise.resolve());
}

/**
 * Recursively mark properties as nullable when their occurrence count is below parent count.
 */
export function markNullableProperties(
  props: Record<string, PropertyType>,
  parentCount: number,
  objectCounts: WeakMap<Record<string, PropertyType>, number>,
): void {
  for (const prop of Object.values(props)) {
    if (prop.count < parentCount) {
      prop.nullable = true;
    }
    if (prop.properties) {
      markNullableProperties(
        prop.properties,
        objectCounts.get(prop.properties) ?? prop.count,
        objectCounts,
      );
    }
  }
}
