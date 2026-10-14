/**
 * JSON Operations Helpers
 *
 * Shared validation and normalization helpers for JSON query and aggregation tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  validateIdentifier,
  parseTableReference,
  unquoteIdentifier,
  validateJsonPath,
} from "../../../../utils/index.js";
import { validateColumnExists } from "../column-validation.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { quoteTableColumn } from "../core/convenience.js";
import { isRecord } from "../../../../utils/type-guards.js";

export function resolveConditionsPolymorphism(params: unknown): unknown {
  if (!isRecord(params)) return params;
  const target: Record<string, unknown> = { ...params };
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
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'/g,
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
    /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'/g,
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

function stripTablePrefix(colRef: string, resolvedTableName: string): string {
  const unquoted = unquoteIdentifier(colRef);
  const tablePrefix = `${resolvedTableName.toLowerCase()}.`;
  if (unquoted.toLowerCase().startsWith(tablePrefix)) {
    return unquoteIdentifier(unquoted.slice(tablePrefix.length));
  }
  const parsed = parseTableReference(colRef);
  if (
    parsed.schema !== undefined &&
    parsed.schema !== "" &&
    parsed.schema.toLowerCase() === resolvedTableName.toLowerCase()
  ) {
    return parsed.table;
  }
  return colRef;
}

export function isRowidAlias(
  colRef: string,
  resolvedTableName: string,
): boolean {
  const colName = unquoteIdentifier(
    stripTablePrefix(colRef, resolvedTableName),
  );
  return /^(rowid|_rowid_|oid)$/i.test(colName);
}

export async function resolveAndValidateGroupColumn(
  adapter: SqliteAdapter,
  rawTable: string,
  resolvedTableName: string,
  colInput: string,
): Promise<string> {
  const stripped = stripTablePrefix(colInput, resolvedTableName);
  if (isRowidAlias(stripped, resolvedTableName)) {
    return quoteTableColumn(stripped, resolvedTableName);
  }
  const colPart = unquoteIdentifier(stripped);

  if (
    !colPart.includes(".") ||
    colPart.includes("\0") ||
    /[();']|--|\/\*/.test(colPart) ||
    colPart.trim() === ""
  ) {
    validateIdentifier(colPart);
  }
  try {
    await validateColumnExists(adapter, rawTable, stripped);
  } catch (err: unknown) {
    validateIdentifier(colPart);
    throw err;
  }
  return quoteTableColumn(stripped, resolvedTableName);
}
