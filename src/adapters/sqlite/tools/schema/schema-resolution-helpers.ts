/**
 * Scoped Table Reference Resolution Helpers
 *
 * Extracted from schema-resolution.ts to keep files under 500 lines and
 * functions concise with shallow nesting.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { validateTableExists } from "../column-validation.js";
import { isEntirelyQuotedIdentifier } from "./system-filters.js";
import {
  databaseNotFoundError,
  dottedNameSuggestion,
  getDatabaseSchemas,
} from "./schema-resolution.js";

export interface ResolvedScopedTableRef {
  schema: string;
  table: string;
  tableRefToValidate: string;
}

async function tryValidateInExpectedSchema(
  adapter: SqliteAdapter,
  ref: string,
  expectedSchema: string,
  tableRefToValidate: string,
  isCodeMode: boolean,
): Promise<ResolvedScopedTableRef | undefined> {
  try {
    const resolved = await validateTableExists(adapter, ref, isCodeMode);
    if (resolved.schema.toLowerCase() === expectedSchema.toLowerCase()) {
      return {
        schema: resolved.schema,
        table: resolved.table,
        tableRefToValidate,
      };
    }
  } catch (err: unknown) {
    if (!(err instanceof ResourceNotFoundError)) throw err;
  }
  return undefined;
}

async function resolveExplicitSchemaDottedRef(
  adapter: SqliteAdapter,
  rawTableInput: string,
  parsedTable: { schema?: string; table: string },
  literalQualifiedRef: string,
  explicitSchema: string,
  isCodeMode: boolean,
): Promise<ResolvedScopedTableRef | undefined> {
  if (parsedTable.schema === undefined || parsedTable.schema === "") {
    return undefined;
  }
  if (parsedTable.schema.toLowerCase() === explicitSchema.toLowerCase()) {
    const schemaQualifiedRef = `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(parsedTable.table)}`;
    return tryValidateInExpectedSchema(
      adapter,
      schemaQualifiedRef,
      explicitSchema,
      rawTableInput,
      isCodeMode,
    );
  }
  const literalMatch = await tryValidateInExpectedSchema(
    adapter,
    literalQualifiedRef,
    explicitSchema,
    literalQualifiedRef,
    isCodeMode,
  );
  if (literalMatch !== undefined) return literalMatch;

  const schemas = await getDatabaseSchemas(adapter);
  if (schemas.some((s) => s.toLowerCase() === parsedTable.schema?.toLowerCase())) {
    throw new ValidationError(
      `Schema mismatch: table schema '${parsedTable.schema}' does not match schema '${explicitSchema}'`,
    );
  }
  return undefined;
}

async function resolveExplicitSchemaQuotedInnerRef(
  adapter: SqliteAdapter,
  rawUnquoted: string,
  explicitSchema: string,
  isCodeMode: boolean,
): Promise<ResolvedScopedTableRef | undefined> {
  const parsedUnquoted = parseTableReference(rawUnquoted);
  if (
    parsedUnquoted.schema === undefined ||
    parsedUnquoted.schema === "" ||
    parsedUnquoted.table.trim() === ""
  ) {
    return undefined;
  }
  if (parsedUnquoted.schema.toLowerCase() === explicitSchema.toLowerCase()) {
    const schemaQualifiedRef = `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(parsedUnquoted.table)}`;
    return tryValidateInExpectedSchema(
      adapter,
      schemaQualifiedRef,
      explicitSchema,
      schemaQualifiedRef,
      isCodeMode,
    );
  }
  const schemas = await getDatabaseSchemas(adapter);
  if (schemas.some((s) => s.toLowerCase() === parsedUnquoted.schema?.toLowerCase())) {
    throw new ValidationError(
      `Schema mismatch: table schema '${parsedUnquoted.schema}' does not match schema '${explicitSchema}'`,
    );
  }
  return undefined;
}

async function resolveWithExplicitSchema(
  adapter: SqliteAdapter,
  rawTableInput: string,
  rawUnquoted: string,
  parsedTable: { schema?: string; table: string },
  entirelyQuoted: boolean,
  explicitSchema: string,
  isCodeMode: boolean,
): Promise<ResolvedScopedTableRef> {
  const literalQualifiedRef = `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(rawUnquoted)}`;

  if (!entirelyQuoted) {
    const dottedMatch = await resolveExplicitSchemaDottedRef(
      adapter,
      rawTableInput,
      parsedTable,
      literalQualifiedRef,
      explicitSchema,
      isCodeMode,
    );
    if (dottedMatch !== undefined) return dottedMatch;
  }

  const directMatch = await tryValidateInExpectedSchema(
    adapter,
    literalQualifiedRef,
    explicitSchema,
    literalQualifiedRef,
    isCodeMode,
  );
  if (directMatch !== undefined) return directMatch;

  if (entirelyQuoted) {
    const innerMatch = await resolveExplicitSchemaQuotedInnerRef(
      adapter,
      rawUnquoted,
      explicitSchema,
      isCodeMode,
    );
    if (innerMatch !== undefined) return innerMatch;
  }

  throw new ResourceNotFoundError(`Table '${rawTableInput}' does not exist`, "TABLE_NOT_FOUND", {
    suggestion: "Table not found. Run sqlite_list_tables to see available tables.",
    resourceType: "table",
    resourceName: rawTableInput,
  });
}

async function resolveWithoutExplicitSchema(
  adapter: SqliteAdapter,
  rawTableInput: string,
  rawUnquoted: string,
  parsedTable: { schema?: string; table: string },
  entirelyQuoted: boolean,
  isCodeMode: boolean,
): Promise<ResolvedScopedTableRef> {
  try {
    const resolved = await validateTableExists(adapter, rawTableInput, isCodeMode);
    return { schema: resolved.schema, table: resolved.table, tableRefToValidate: rawTableInput };
  } catch (err: unknown) {
    if (!(err instanceof ResourceNotFoundError)) throw err;
    if (
      !entirelyQuoted &&
      parsedTable.schema !== undefined &&
      parsedTable.schema !== ""
    ) {
      const schemas = await getDatabaseSchemas(adapter);
      if (!schemas.some((s) => s.toLowerCase() === parsedTable.schema?.toLowerCase())) {
        throw databaseNotFoundError(
          parsedTable.schema,
          dottedNameSuggestion(parsedTable.schema, parsedTable.table),
        );
      }
      throw err;
    }
    if (!entirelyQuoted) throw err;

    const parsedUnquoted = parseTableReference(rawUnquoted);
    if (
      parsedUnquoted.schema === undefined ||
      parsedUnquoted.schema === "" ||
      parsedUnquoted.table.trim() === ""
    ) {
      throw err;
    }
    const schemas = await getDatabaseSchemas(adapter);
    const matchedSchema = schemas.find(
      (s) => s.toLowerCase() === parsedUnquoted.schema?.toLowerCase(),
    );
    if (matchedSchema !== undefined) {
      const schemaQualifiedRef = `${quoteSingleIdentifier(matchedSchema)}.${quoteSingleIdentifier(parsedUnquoted.table)}`;
      const resolved = await validateTableExists(adapter, schemaQualifiedRef, isCodeMode);
      if (resolved.schema.toLowerCase() === matchedSchema.toLowerCase()) {
        return {
          schema: resolved.schema,
          table: resolved.table,
          tableRefToValidate: schemaQualifiedRef,
        };
      }
    }
    throw err;
  }
}

export async function resolveScopedTableRef(
  adapter: SqliteAdapter,
  rawTableInput: string,
  explicitSchema?: string | null,
  isCodeMode = false,
): Promise<ResolvedScopedTableRef> {
  const trimmedTableInput = rawTableInput.trim();
  const parsedTable = parseTableReference(trimmedTableInput);
  const rawUnquoted = unquoteIdentifier(trimmedTableInput);
  const entirelyQuoted = isEntirelyQuotedIdentifier(trimmedTableInput);

  if (explicitSchema !== undefined && explicitSchema !== null) {
    return resolveWithExplicitSchema(
      adapter,
      rawTableInput,
      rawUnquoted,
      parsedTable,
      entirelyQuoted,
      explicitSchema,
      isCodeMode,
    );
  }
  return resolveWithoutExplicitSchema(
    adapter,
    rawTableInput,
    rawUnquoted,
    parsedTable,
    entirelyQuoted,
    isCodeMode,
  );
}
