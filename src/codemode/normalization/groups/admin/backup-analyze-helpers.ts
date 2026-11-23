/**
 * Code Mode Positional, Container & Snake-Case Conflict Helpers for `admin.backup` & `admin.analyze`
 */

import { ValidationError } from "../../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { normalizeVacuumDumpObjectArg } from "./csv-attach-helpers.js";

const BACKUP_PATH_KEYS = new Set([
  "targetPath", "target_path", "backupPath", "backup_path",
  "outputPath", "output_path", "filePath", "file_path",
  "filepath", "path", "file", "destination", "dest",
]);

const ANALYZE_TABLE_KEYS = new Set([
  "table", "tableName", "table_name", "tbl", "target",
  "index", "indexName", "index_name", "name",
]);

const ANALYZE_SCHEMA_KEYS = new Set(["schema", "database", "db", "alias"]);

const PRESERVE_SNAKE_CONFLICT_METHODS = new Set([
  "vacuumInto", "compact", "dump", "sqlDump", "exportSql", "exportDump",
  "reindex", "wal", "backup", "integrityCheck", "check", "optimize",
]);

/** True when a single-object Code Mode call should preserve conflicting snake_case keys rather than silently overwriting camelCase siblings. */
export function isPreserveSnakeConflictMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
): boolean {
  if (
    PRESERVE_SNAKE_CONFLICT_METHODS.has(methodName) ||
    scopedKey === "admin.reindex" ||
    scopedKey === "admin.wal" ||
    scopedKey === "admin.backup" ||
    scopedKey === "admin.integrityCheck" ||
    scopedKey === "admin.check" ||
    scopedKey === "admin.optimize"
  ) {
    return true;
  }
  return isAdminAnalyzeMethod(methodName, scopedKey, groupName);
}

/** True when targeting `admin.analyze` (excluding `geo.analyze`). */
export function isAdminAnalyzeMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
): boolean {
  return (
    (methodName === "analyze" &&
      groupName !== "geo" &&
      scopedKey !== "geo.analyze") ||
    scopedKey === "admin.analyze"
  );
}

const stripOuterQuotesAndTrim = (val: string): string => {
  const t = val.trim();
  const q = t.slice(0, 1);
  if (
    t.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    t.endsWith(q) &&
    !t.slice(1, -1).includes(q)
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
};

const isBlankLiteral = (val: unknown): boolean =>
  typeof val === "string" && val.trim() === "";

const cleanSchemaToken = (val: string): string =>
  val
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim();

const valuesTrimEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) {
    return true;
  }
  return (
    typeof a === "string" && typeof b === "string" && a.trim() === b.trim()
  );
};

const identifiersEqual = (a: unknown, b: unknown): boolean => {
  if (valuesTrimEqual(a, b)) {
    return true;
  }
  if (typeof a !== "string" || typeof b !== "string") {
    return false;
  }
  return (
    unquoteIdentifier(a.trim()).trim() === unquoteIdentifier(b.trim()).trim()
  );
};

const unwrapCleanItem = (arg: unknown): unknown => {
  if (typeof arg !== "object" || arg === null) {
    return arg;
  }
  if (
    arg instanceof Set ||
    Object.prototype.toString.call(arg) === "[object Set]"
  ) {
    if (hasExtraContainerProperties(arg, false)) {
      return arg;
    }
    const items = Array.from(arg as Iterable<unknown>);
    return items.length === 1 ? items[0] : arg;
  }
  if (Array.isArray(arg)) {
    if (hasExtraContainerProperties(arg, true)) {
      return arg;
    }
    return arg.length === 1 ? (arg as unknown[])[0] : arg;
  }
  if (
    arg instanceof Map ||
    Object.prototype.toString.call(arg) === "[object Map]"
  ) {
    if (hasExtraContainerProperties(arg, false)) {
      return arg;
    }
    return Object.fromEntries(arg as Iterable<[PropertyKey, unknown]>);
  }
  return arg;
};

const hasExtraContainer = (val: unknown): boolean => {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (Array.isArray(val)) {
    return hasExtraContainerProperties(val, true);
  }
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]" ||
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return hasExtraContainerProperties(val, false);
  }
  return false;
};

const isPlainArgRecord = (val: unknown): val is Record<string, unknown> =>
  isPlainZeroArgObject(val) &&
  isRecord(val) &&
  Object.getOwnPropertySymbols(val).length === 0;

const defineProp = (
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void => {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
};

const mergeNormalizedRecords = (
  records: readonly Record<string, unknown>[],
): Record<string, unknown> => {
  const merged: Record<string, unknown> = {};
  for (const rec of records) {
    const normalized = normalizeVacuumDumpObjectArg(rec);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) {
        continue;
      }
      if (!(k in merged) || merged[k] === undefined || merged[k] === null) {
        defineProp(merged, k, v);
        continue;
      }
      if (
        v !== null &&
        !isBlankLiteral(v) &&
        !Object.is(merged[k], v)
      ) {
        if (isBlankLiteral(merged[k])) {
          defineProp(merged, k, v);
        } else {
          throw new ValidationError(
            `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
          );
        }
      }
    }
  }
  return merged;
};

/**
 * Normalize multi-argument Code Mode `sqlite.admin.backup(...)` calls while
 * rejecting conflicting positional paths, positional+options overrides, and snake_case collisions.
 */
export function normalizeAdminBackupArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  const unwrapped = rawArgs.map(unwrapCleanItem);
  for (const item of unwrapped) {
    if (hasExtraContainer(item)) {
      return { targetPath: item };
    }
  }

  const definedArgs = unwrapped.filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return {};
  }

  const records: Record<string, unknown>[] = [];
  const positionals: unknown[] = [];
  for (const item of definedArgs) {
    if (isPlainArgRecord(item)) {
      records.push(item);
    } else {
      positionals.push(item);
    }
  }

  const mergedOpts = mergeNormalizedRecords(records);

  const nonBlankPositionals = positionals.filter((p) => !isBlankLiteral(p));
  let chosenPos: unknown;
  if (nonBlankPositionals.length > 0) {
    chosenPos = nonBlankPositionals[0];
    if (typeof chosenPos !== "string") {
      return { ...mergedOpts, targetPath: chosenPos };
    }
    const normFirst = stripOuterQuotesAndTrim(chosenPos);
    for (let i = 1; i < nonBlankPositionals.length; i++) {
      const other = nonBlankPositionals[i];
      if (
        typeof other !== "string" ||
        stripOuterQuotesAndTrim(other) !== normFirst
      ) {
        throw new ValidationError(
          "Conflicting positional 'targetPath' values: specify only one targetPath or ensure they match",
        );
      }
    }
  } else if (positionals.length > 0 && Object.keys(mergedOpts).length === 0) {
    chosenPos = positionals[0];
  }

  if (chosenPos !== undefined && typeof chosenPos === "string") {
    const normPos = stripOuterQuotesAndTrim(chosenPos);
    for (const [optKey, optVal] of Object.entries(mergedOpts)) {
      if (
        !BACKUP_PATH_KEYS.has(optKey) ||
        optVal === undefined ||
        optVal === null ||
        isBlankLiteral(optVal)
      ) {
        continue;
      }
      if (
        typeof optVal !== "string" ||
        stripOuterQuotesAndTrim(optVal) !== normPos
      ) {
        throw new ValidationError(
          "Conflicting positional and options 'targetPath' values: specify only one targetPath or ensure they match",
        );
      }
    }
  }

  if (chosenPos !== undefined) {
    const hasOptTarget =
      "targetPath" in mergedOpts &&
      mergedOpts["targetPath"] !== undefined &&
      mergedOpts["targetPath"] !== null &&
      !isBlankLiteral(mergedOpts["targetPath"]);
    if (!hasOptTarget) {
      defineProp(mergedOpts, "targetPath", chosenPos);
    }
  }

  return mergedOpts;
}

const assertAnalyzeGroupMatch = (
  canonKey: "table" | "schema",
  posVal: unknown,
  opts: Record<string, unknown>,
  groupKeys: ReadonlySet<string>,
  compare: (a: unknown, b: unknown) => boolean,
): void => {
  if (posVal === undefined || posVal === null || isBlankLiteral(posVal)) {
    return;
  }
  for (const [optKey, optVal] of Object.entries(opts)) {
    if (
      !groupKeys.has(optKey) ||
      optVal === undefined ||
      optVal === null ||
      isBlankLiteral(optVal)
    ) {
      continue;
    }
    if (!compare(posVal, optVal)) {
      throw new ValidationError(
        `Conflicting positional and options '${canonKey}' values: specify only one ${canonKey} or ensure they match`,
      );
    }
  }
};

/**
 * Normalize multi-argument or array-wrapped Code Mode `sqlite.admin.analyze(...)` calls
 * while rejecting conflicting positional+options overrides and snake_case collisions.
 */
export function normalizeAdminAnalyzeArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  const unwrapped = rawArgs.map(unwrapCleanItem);
  for (const item of unwrapped) {
    if (hasExtraContainer(item)) {
      return { table: item };
    }
  }

  const definedArgs = unwrapped.filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return {};
  }

  const records: Record<string, unknown>[] = [];
  const positionals: unknown[] = [];
  for (const item of definedArgs) {
    if (isPlainArgRecord(item)) {
      records.push(item);
    } else {
      positionals.push(item);
    }
  }

  if (positionals.length > 2) {
    throw new ValidationError(
      "Too many positional arguments for method: analyze. Expected at most 2 positional arguments plus an optional options object.",
    );
  }

  const mergedOpts = mergeNormalizedRecords(records);

  let posTable: unknown;
  let posSchema: unknown;

  if (positionals.length === 1) {
    const p0 = positionals[0];
    const is0KnownSchema =
      typeof p0 === "string" &&
      ["main", "temp"].includes(cleanSchemaToken(p0).toLowerCase());
    if (is0KnownSchema) {
      posSchema = p0;
    } else {
      posTable = p0;
    }
  } else if (positionals.length === 2) {
    const [p0, p1] = positionals;
    if (typeof p0 === "string" && typeof p1 === "string") {
      const clean0 = cleanSchemaToken(p0);
      const clean1 = cleanSchemaToken(p1);
      const is0Schema = ["main", "temp"].includes(clean0.toLowerCase());
      const is1Schema = ["main", "temp"].includes(clean1.toLowerCase());
      if (
        (is0Schema && !is1Schema) ||
        (!is1Schema && !clean0.includes(".") && clean1.includes("."))
      ) {
        posSchema = p0;
        posTable = p1;
      } else {
        posTable = p0;
        posSchema = p1;
      }
    } else {
      posTable = p0;
      posSchema = p1;
    }
  }

  assertAnalyzeGroupMatch(
    "table",
    posTable,
    mergedOpts,
    ANALYZE_TABLE_KEYS,
    valuesTrimEqual,
  );
  assertAnalyzeGroupMatch(
    "schema",
    posSchema,
    mergedOpts,
    ANALYZE_SCHEMA_KEYS,
    identifiersEqual,
  );

  if (
    posTable !== undefined &&
    (!("table" in mergedOpts) ||
      mergedOpts["table"] === undefined ||
      mergedOpts["table"] === null ||
      isBlankLiteral(mergedOpts["table"]))
  ) {
    defineProp(mergedOpts, "table", posTable);
  }
  if (
    posSchema !== undefined &&
    (!("schema" in mergedOpts) ||
      mergedOpts["schema"] === undefined ||
      mergedOpts["schema"] === null ||
      isBlankLiteral(mergedOpts["schema"]))
  ) {
    defineProp(mergedOpts, "schema", posSchema);
  }

  return mergedOpts;
}
