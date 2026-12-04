/**
 * JSON Collection Identifier & Column Helpers
 *
 * Qualification, schema folding, and table-qualified column stripping helpers
 * for sqlite_create_json_collection.
 */

import {
  quoteSingleIdentifier,
  unquoteIdentifier,
  parseTableReference,
} from "../../../../utils/index.js";
import { ValidationError } from "../../../../utils/errors/index.js";

export function formatQualifiedCollectionTable(
  schema: string,
  table: string,
): string {
  const isSimple =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table);
  return isSimple
    ? `${schema}.${table}`
    : `"${schema.replace(/"/g, '""')}"."${table.replace(/"/g, '""')}"`;
}

export function foldExplicitCollectionSchema(
  rawSchemaVal: string,
  rawTableVal: string,
): string {
  const rawSchemaTrimmed = rawSchemaVal.trim();
  const rawTableTrimmed = rawTableVal.trim();
  const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
  const rawTable = unquoteIdentifier(rawTableTrimmed);
  if (rawSchemaTrimmed === "" || rawSchema.trim() === "") {
    return `"".${rawTableTrimmed}`;
  }
  const parsedRef = parseTableReference(rawTableTrimmed);
  if (parsedRef.schema === undefined) {
    return formatQualifiedCollectionTable(rawSchema, rawTable);
  }
  if (
    parsedRef.schema === "" ||
    parsedRef.schema.toLowerCase() !== rawSchema.toLowerCase()
  ) {
    return `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
  }
  return rawTableVal;
}

function splitFirstUnquotedDot(ref: string): string | undefined {
  let inQuote: string | null = null;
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
      return ref.slice(i + 1).trim();
    }
  }
  return undefined;
}

export function resolveCollectionCol(
  rawColInput: string,
  actualTableName: string,
  resolvedSchema?: string,
): string {
  const trimmedCol = rawColInput.trim();
  const rawUnquoted = unquoteIdentifier(trimmedCol);
  const tablePrefix = `${actualTableName.toLowerCase()}.`;
  const colParsed = parseTableReference(trimmedCol);
  if (colParsed.schema === undefined || colParsed.schema === "") {
    return rawUnquoted;
  }
  if (colParsed.table.trim() === "") {
    quoteSingleIdentifier("");
  }
  const rawRest = splitFirstUnquotedDot(trimmedCol) ?? colParsed.table;
  if (
    colParsed.schema.toLowerCase() === actualTableName.toLowerCase() &&
    parseTableReference(rawRest).schema === undefined
  ) {
    return colParsed.table;
  }
  if (
    rawUnquoted.toLowerCase().startsWith(tablePrefix) &&
    rawUnquoted.length > tablePrefix.length
  ) {
    const rem = rawUnquoted.slice(tablePrefix.length).trim();
    if (rem !== "" && parseTableReference(rem).schema === undefined) {
      return unquoteIdentifier(rem);
    }
  }
  const effectiveSchema = (resolvedSchema ?? "main").toLowerCase();
  if (colParsed.schema.toLowerCase() === effectiveSchema) {
    const innerParsed = parseTableReference(rawRest);
    if (
      innerParsed.schema !== undefined &&
      innerParsed.schema !== "" &&
      innerParsed.schema.toLowerCase() === actualTableName.toLowerCase() &&
      innerParsed.table.trim() !== ""
    ) {
      return innerParsed.table;
    }
    const innerUnquoted = unquoteIdentifier(rawRest);
    if (
      innerUnquoted.toLowerCase().startsWith(tablePrefix) &&
      innerUnquoted.length > tablePrefix.length
    ) {
      const rem = innerUnquoted.slice(tablePrefix.length).trim();
      if (rem !== "" && parseTableReference(rem).schema === undefined) {
        return unquoteIdentifier(rem);
      }
    }
  }
  throw new ValidationError(
    `Column qualifier in '${rawColInput}' does not match table '${actualTableName}'`,
    "VALIDATION_ERROR",
  );
}
