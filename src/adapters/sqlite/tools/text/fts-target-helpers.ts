/**
 * FTS5 Table Target & Schema Resolution Helpers
 *
 * Extracted lookup and positional swapped-schema disambiguation helpers
 * for FTS5 tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  validateIdentifierReference,
  validateTableExists,
} from "../column-validation.js";
import { validateAdminSchemaIdentifier } from "../admin/helpers.js";
import { isSpatialiteSystemTable } from "../schema/system-filters.js";

async function resolveKnownSchemasSet(
  adapter: SqliteAdapter,
): Promise<Set<string>> {
  const dbList = await adapter.executeReadQuery("PRAGMA database_list");
  const knownSchemas = new Set<string>(["main", "temp"]);
  for (const r of dbList.rows ?? []) {
    if (typeof r["name"] === "string" && r["name"] !== "") {
      knownSchemas.add(r["name"]);
    }
  }
  return knownSchemas;
}

function findMatchingSchemaName(
  schemas: ReadonlySet<string>,
  candidate: string,
): string | undefined {
  for (const s of schemas) {
    if (s.toLowerCase() === candidate.toLowerCase()) {
      return s;
    }
  }
  return undefined;
}

async function tryResolveUnquotedInnerSchema(
  adapter: SqliteAdapter,
  rawTable: string,
  allowSwappedPositional: boolean,
  err: unknown,
): Promise<{ schema: string; table: string; displayTable: string } | undefined> {
  if (!allowSwappedPositional || !(err instanceof ResourceNotFoundError)) {
    return undefined;
  }
  const trimmedRaw = rawTable.trim();
  const parsedRaw = parseTableReference(trimmedRaw);
  if (parsedRaw.schema !== undefined && parsedRaw.schema !== "") {
    return undefined;
  }
  const innerParsed = parseTableReference(unquoteIdentifier(trimmedRaw));
  if (
    innerParsed.schema === undefined ||
    innerParsed.schema === "" ||
    innerParsed.table.trim() === ""
  ) {
    return undefined;
  }
  const innerSchemas = await resolveKnownSchemasSet(adapter);
  const matchedInnerSchema = findMatchingSchemaName(
    innerSchemas,
    innerParsed.schema,
  );
  if (matchedInnerSchema === undefined) {
    return undefined;
  }
  const schemaQualifiedRef = `${quoteSingleIdentifier(matchedInnerSchema)}.${quoteSingleIdentifier(innerParsed.table)}`;
  const resolved = await validateTableExists(adapter, schemaQualifiedRef);
  if (resolved.schema.toLowerCase() === matchedInnerSchema.toLowerCase()) {
    return { ...resolved, displayTable: rawTable };
  }
  return undefined;
}

export async function resolveUnqualifiedFtsTable(
  adapter: SqliteAdapter,
  rawTable: string,
  allowSwappedPositional: boolean,
): Promise<{ schema: string; table: string; displayTable: string }> {
  try {
    const resolved = await validateTableExists(
      adapter,
      rawTable,
      allowSwappedPositional,
    );
    return { ...resolved, displayTable: rawTable };
  } catch (err: unknown) {
    const innerResolved = await tryResolveUnquotedInnerSchema(
      adapter,
      rawTable,
      allowSwappedPositional,
      err,
    );
    if (innerResolved !== undefined) {
      return innerResolved;
    }
    if (err instanceof ResourceNotFoundError && err.code === "TABLE_NOT_FOUND") {
      const spatialParsed = parseTableReference(rawTable.trim());
      const spatialCandidate = unquoteIdentifier(
        spatialParsed.table !== "" ? spatialParsed.table : rawTable.trim(),
      );
      if (isSpatialiteSystemTable(spatialCandidate)) {
        throw new ValidationError(
          `Table name '${spatialCandidate}' is a protected SpatiaLite system table.`,
          "SHADOW_TABLE_PROTECTED",
        );
      }
    }
    throw err;
  }
}

async function tryLookupQualifiedInMatchedSchema(
  adapter: SqliteAdapter,
  matchedSchema: string,
  effectiveTable: string,
  parsed: ReturnType<typeof parseTableReference>,
  fullUnquoted: string,
): Promise<{ schema: string; table: string; displayTable: string } | undefined> {
  const effectiveParsed =
    parsed.schema === undefined || parsed.schema === ""
      ? parseTableReference(fullUnquoted)
      : parsed;
  if (
    effectiveParsed.schema === undefined ||
    effectiveParsed.schema === "" ||
    effectiveParsed.table.trim() === ""
  ) {
    return undefined;
  }
  if (effectiveParsed.schema.toLowerCase() !== matchedSchema.toLowerCase()) {
    throw new ResourceNotFoundError(
      `Table '${effectiveTable}' does not exist in schema '${matchedSchema}'`,
      "TABLE_NOT_FOUND",
      {
        suggestion:
          "Ensure the schema parameter matches the table's schema qualifier.",
        resourceType: "table",
        resourceName: effectiveTable,
      },
    );
  }
  const qualifiedCheck = await adapter.executeReadQuery(
    "SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?)",
    [matchedSchema, effectiveParsed.table],
  );
  if (qualifiedCheck.rows && qualifiedCheck.rows.length > 0) {
    const row = qualifiedCheck.rows[0];
    return {
      schema:
        typeof row?.["schema"] === "string" ? row["schema"] : matchedSchema,
      table:
        typeof row?.["name"] === "string"
          ? row["name"]
          : effectiveParsed.table,
      displayTable: effectiveTable,
    };
  }
  return undefined;
}

async function lookupTableInMatchedSchema(
  adapter: SqliteAdapter,
  matchedSchema: string,
  effectiveTable: string,
): Promise<{ schema: string; table: string; displayTable: string }> {
  const parsed = parseTableReference(effectiveTable);
  const fullUnquoted = unquoteIdentifier(effectiveTable.trim());

  const literalCheck = await adapter.executeReadQuery(
    "SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?)",
    [matchedSchema, fullUnquoted],
  );
  if (literalCheck.rows && literalCheck.rows.length > 0) {
    const row = literalCheck.rows[0];
    return {
      schema: typeof row?.["schema"] === "string" ? row["schema"] : matchedSchema,
      table: typeof row?.["name"] === "string" ? row["name"] : fullUnquoted,
      displayTable: effectiveTable,
    };
  }

  const qualifiedResolved = await tryLookupQualifiedInMatchedSchema(
    adapter,
    matchedSchema,
    effectiveTable,
    parsed,
    fullUnquoted,
  );
  if (qualifiedResolved !== undefined) {
    return qualifiedResolved;
  }

  const isSystemSchemaTable = [
    "sqlite_master",
    "sqlite_schema",
    "sqlite_temp_master",
    "sqlite_temp_schema",
  ].includes(fullUnquoted.toLowerCase());
  if (isSpatialiteSystemTable(fullUnquoted)) {
    throw new ValidationError(
      `Table name '${fullUnquoted}' is a protected SpatiaLite system table.`,
      "SHADOW_TABLE_PROTECTED",
    );
  }
  if (isSystemSchemaTable) {
    return {
      schema: matchedSchema,
      table: fullUnquoted,
      displayTable: effectiveTable,
    };
  }

  throw new ResourceNotFoundError(
    `Table '${effectiveTable}' does not exist`,
    "TABLE_NOT_FOUND",
    {
      suggestion:
        "Table not found. Run sqlite_list_tables to see available tables.",
      resourceType: "table",
      resourceName: effectiveTable,
    },
  );
}

export async function resolveQualifiedFtsTable(
  adapter: SqliteAdapter,
  rawTable: string,
  rawSchema: string,
  allowSwappedPositional: boolean,
): Promise<{ schema: string; table: string; displayTable: string }> {
  const knownSchemas = await resolveKnownSchemasSet(adapter);
  let effectiveTable = rawTable;
  let effectiveSchema = rawSchema;
  if (allowSwappedPositional) {
    const cleanTable = unquoteIdentifier(rawTable.trim());
    const cleanSchema = unquoteIdentifier(rawSchema.trim());
    if (
      findMatchingSchemaName(knownSchemas, cleanTable) !== undefined &&
      findMatchingSchemaName(knownSchemas, cleanSchema) === undefined
    ) {
      effectiveSchema = rawTable;
      effectiveTable = rawSchema;
    }
  }

  validateIdentifierReference(effectiveSchema);
  validateAdminSchemaIdentifier(effectiveSchema);
  validateIdentifierReference(effectiveTable);

  const cleanTargetSchema = unquoteIdentifier(effectiveSchema.trim());
  const matchedSchema = findMatchingSchemaName(knownSchemas, cleanTargetSchema);
  if (!matchedSchema) {
    throw new ResourceNotFoundError(
      `Database schema '${cleanTargetSchema}' does not exist`,
      "DATABASE_NOT_FOUND",
      {
        suggestion:
          "Run PRAGMA database_list to see attached database schemas.",
        resourceType: "database",
        resourceName: cleanTargetSchema,
      },
    );
  }

  return lookupTableInMatchedSchema(adapter, matchedSchema, effectiveTable);
}

export async function parseFtsTargetSchemaAndTable(
  adapter: SqliteAdapter,
  tableName: string,
  resolved?: { schema: string; table: string },
): Promise<{ schema: string | null; tableBaseName: string }> {
  if (resolved) {
    return {
      schema: resolved.schema !== "" ? resolved.schema : null,
      tableBaseName: resolved.table,
    };
  }
  const parsed = parseTableReference(tableName);
  if (!parsed.schema) {
    return {
      schema: null,
      tableBaseName:
        parsed.schema === undefined || parsed.schema === ""
          ? unquoteIdentifier(tableName)
          : parsed.table,
    };
  }
  const dbList = await adapter.executeReadQuery("PRAGMA database_list");
  const isRealSchema = (dbList.rows ?? []).some(
    (r) => String(r["name"]).toLowerCase() === parsed.schema?.toLowerCase(),
  );
  if (isRealSchema) {
    return { schema: parsed.schema, tableBaseName: parsed.table };
  }
  return { schema: null, tableBaseName: unquoteIdentifier(tableName) };
}
