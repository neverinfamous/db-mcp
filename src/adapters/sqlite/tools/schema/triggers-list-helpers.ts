/**
 * List Triggers Table Filter Helpers
 *
 * Extracted from triggers-list.ts to keep files under 500 lines and functions
 * concise with shallow nesting.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import {
  isEntirelyQuotedIdentifier,
  databaseNotFoundError,
  dottedNameSuggestion,
  validateTargetIdentifier,
  getDatabaseSchemas,
} from "./system-filters.js";
import { ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import { validateTableExists } from "../column-validation.js";

function normalizeTableNotFound(rawTableForError: string, err: unknown): unknown {
  if (err instanceof ResourceNotFoundError && err.code === "TABLE_NOT_FOUND") {
    return new ResourceNotFoundError(
      `Table '${rawTableForError}' does not exist`,
      "TABLE_NOT_FOUND",
      {
        suggestion: "Table not found. Run sqlite_list_tables to see available tables.",
        resourceType: "table",
        resourceName: rawTableForError,
      },
    );
  }
  return err;
}

async function resolveConflictingTableSchema(
  adapter: SqliteAdapter,
  trimmedTableInput: string,
  parsedSchema: string,
  schemaPrefix: string,
  isCodeMode: boolean,
): Promise<{ schemaPrefix: string | null; actualTableName: string }> {
  const literalCandidate = `${quoteSingleIdentifier(schemaPrefix)}.${quoteSingleIdentifier(unquoteIdentifier(trimmedTableInput))}`;
  try {
    const resolvedLiteral = await validateTableExists(adapter, literalCandidate, isCodeMode);
    return { actualTableName: resolvedLiteral.table, schemaPrefix: resolvedLiteral.schema };
  } catch {
    if (schemaPrefix.toLowerCase() === "temp") {
      const resolvedMain = await validateTableExists(adapter, trimmedTableInput, isCodeMode);
      return { actualTableName: resolvedMain.table, schemaPrefix };
    }
    throw new ValidationError(
      `Schema mismatch: table schema '${parsedSchema}' does not match schema '${schemaPrefix}'`,
    );
  }
}

async function recoverQuotedTriggerTableNotFound(
  adapter: SqliteAdapter,
  rawTableForError: string,
  trimmedTableInput: string,
  parsed: { schema?: string; table: string },
  knownSchemas: string[],
  schemaPrefix: string | null,
  isCodeMode: boolean,
  error: unknown,
): Promise<{
  schemaPrefix: string | null;
  actualTableName: string | undefined;
}> {
  const parsedUnquoted = parseTableReference(unquoteIdentifier(trimmedTableInput));
  const unquotedSchemaMatched =
    parsedUnquoted.schema !== undefined &&
    parsedUnquoted.schema !== "" &&
    parsedUnquoted.table.trim() !== ""
      ? knownSchemas.find(
          (s) => s.toLowerCase() === parsedUnquoted.schema?.toLowerCase(),
        )
      : undefined;
  if (
    unquotedSchemaMatched !== undefined &&
    (schemaPrefix === null ||
      schemaPrefix.toLowerCase() === unquotedSchemaMatched.toLowerCase() ||
      schemaPrefix.toLowerCase() === "temp")
  ) {
    try {
      const resolvedUnquoted = await validateTableExists(
        adapter,
        `${quoteSingleIdentifier(unquotedSchemaMatched)}.${quoteSingleIdentifier(parsedUnquoted.table)}`,
        isCodeMode,
      );
      return {
        actualTableName: resolvedUnquoted.table,
        schemaPrefix:
          schemaPrefix?.toLowerCase() !== "temp"
            ? resolvedUnquoted.schema
            : schemaPrefix,
      };
    } catch {
      throw normalizeTableNotFound(rawTableForError, error);
    }
  }
  if (unquotedSchemaMatched !== undefined && schemaPrefix !== null) {
    throw new ValidationError(
      `Schema mismatch: table schema '${unquotedSchemaMatched}' does not match schema '${schemaPrefix}'`,
    );
  }
  if (isCodeMode && schemaPrefix === null && parsed.schema === undefined) {
    const cleanTarget = unquoteIdentifier(trimmedTableInput).trim();
    const matchedDb = knownSchemas.find(
      (s) => s.toLowerCase() === cleanTarget.toLowerCase(),
    );
    if (matchedDb !== undefined) {
      return { schemaPrefix: matchedDb, actualTableName: undefined };
    }
  }
  throw normalizeTableNotFound(rawTableForError, error);
}

async function recoverListTriggersTableNotFound(
  adapter: SqliteAdapter,
  rawTableForError: string,
  trimmedTableInput: string,
  parsed: { schema?: string; table: string },
  entirelyQuoted: boolean,
  hasKnownTableSchema: boolean,
  knownSchemas: string[],
  schemaPrefix: string | null,
  isCodeMode: boolean,
  error: unknown,
): Promise<{
  schemaPrefix: string | null;
  actualTableName: string | undefined;
}> {
  if (
    error instanceof ResourceNotFoundError &&
    schemaPrefix !== null &&
    schemaPrefix.toLowerCase() === "temp" &&
    !hasKnownTableSchema
  ) {
    try {
      const resolvedFallback = await validateTableExists(adapter, trimmedTableInput, isCodeMode);
      return { schemaPrefix, actualTableName: resolvedFallback.table };
    } catch {
      throw normalizeTableNotFound(rawTableForError, error);
    }
  }

  if (error instanceof ResourceNotFoundError && entirelyQuoted) {
    return recoverQuotedTriggerTableNotFound(
      adapter,
      rawTableForError,
      trimmedTableInput,
      parsed,
      knownSchemas,
      schemaPrefix,
      isCodeMode,
      error,
    );
  }

  if (
    isCodeMode &&
    error instanceof ResourceNotFoundError &&
    schemaPrefix === null &&
    parsed.schema === undefined
  ) {
    const cleanTarget = unquoteIdentifier(trimmedTableInput).trim();
    const matchedDb = knownSchemas.find(
      (s) => s.toLowerCase() === cleanTarget.toLowerCase(),
    );
    if (matchedDb !== undefined) {
      return { schemaPrefix: matchedDb, actualTableName: undefined };
    }
    throw normalizeTableNotFound(rawTableForError, error);
  }

  if (
    error instanceof ResourceNotFoundError &&
    schemaPrefix === null &&
    !entirelyQuoted &&
    parsed.schema !== undefined &&
    parsed.schema !== "" &&
    !hasKnownTableSchema
  ) {
    throw databaseNotFoundError(
      parsed.schema,
      dottedNameSuggestion(parsed.schema, parsed.table),
    );
  }

  throw normalizeTableNotFound(rawTableForError, error);
}

function validateListTriggersTableInput(tableInput: string): string {
  if (typeof tableInput !== "string" || tableInput.trim() === "") {
    throw new ValidationError(`Invalid table name '${tableInput}': must be a non-empty string`);
  }
  try {
    validateTargetIdentifier(tableInput, "Table");
  } catch (err: unknown) {
    const truncatedTable = tableInput.length > 50 ? tableInput.substring(0, 50) + "..." : tableInput;
    const reason = err instanceof Error ? err.message : "must be a valid identifier";
    throw new ValidationError(`Invalid table name '${truncatedTable}': ${reason}`);
  }
  return tableInput.trim();
}

export async function resolveListTriggersTableFilter(
  adapter: SqliteAdapter,
  tableInput: string,
  initialSchemaPrefix: string | null,
  isCodeMode: boolean,
): Promise<{
  schemaPrefix: string | null;
  actualTableName: string | undefined;
  resolvedTableSchema: string | null;
}> {
  const trimmedTableInput = validateListTriggersTableInput(tableInput);
  const schemaPrefix = initialSchemaPrefix;
  const entirelyQuoted = isEntirelyQuotedIdentifier(trimmedTableInput);
  const parsed = parseTableReference(trimmedTableInput);
  const knownSchemas = await getDatabaseSchemas(adapter);
  const hasKnownTableSchema =
    !entirelyQuoted &&
    parsed.schema !== undefined &&
    parsed.schema !== "" &&
    knownSchemas.some((s) => s.toLowerCase() === parsed.schema?.toLowerCase());

  if (
    schemaPrefix !== null &&
    hasKnownTableSchema &&
    parsed.schema !== undefined &&
    parsed.schema.toLowerCase() !== schemaPrefix.toLowerCase()
  ) {
    const resolved = await resolveConflictingTableSchema(
      adapter,
      trimmedTableInput,
      parsed.schema,
      schemaPrefix,
      isCodeMode,
    );
    return { ...resolved, resolvedTableSchema: null };
  }

  const tableRefToValidate =
    schemaPrefix !== null && !hasKnownTableSchema
      ? `${quoteSingleIdentifier(schemaPrefix)}.${quoteSingleIdentifier(unquoteIdentifier(trimmedTableInput))}`
      : trimmedTableInput;

  try {
    const resolved = await validateTableExists(adapter, tableRefToValidate, isCodeMode);
    const unquotedRawTable = unquoteIdentifier(trimmedTableInput);
    const shouldPromoteSchema =
      schemaPrefix !== null ||
      (!entirelyQuoted &&
        parsed.schema !== undefined &&
        parsed.schema !== "" &&
        resolved.table.toLowerCase() === parsed.table.toLowerCase()) ||
      (entirelyQuoted &&
        resolved.table.toLowerCase() !== unquotedRawTable.toLowerCase());
    return {
      schemaPrefix: shouldPromoteSchema ? resolved.schema : schemaPrefix,
      actualTableName: resolved.table,
      resolvedTableSchema: resolved.schema,
    };
  } catch (error: unknown) {
    const recovered = await recoverListTriggersTableNotFound(
      adapter,
      tableInput,
      trimmedTableInput,
      parsed,
      entirelyQuoted,
      hasKnownTableSchema,
      knownSchemas,
      schemaPrefix,
      isCodeMode,
      error,
    );
    return { ...recovered, resolvedTableSchema: null };
  }
}
