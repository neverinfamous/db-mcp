/**
 * Target Resolution for Index Statistics Tool
 *
 * Resolves table and schema targets for `sqlite_index_stats`, gating Code Mode
 * attached-database promotion, outer-quoted splitting, and swapped-(schema, table)
 * heuristics behind `isCodeMode === true`.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { isEntirelyQuotedIdentifier } from "../schema/system-filters.js";
import { validateTableExists } from "../column-validation.js";
import {
  getAttachedDatabaseNames,
  resolveAdminTarget,
  validateAdminSchemaIdentifier,
} from "./helpers.js";

function databaseNotFound(rawSchema: string): ResourceNotFoundError {
  return new ResourceNotFoundError(
    `Database schema '${rawSchema}' does not exist`,
    "DATABASE_NOT_FOUND",
    {
      suggestion: "Run sqlite_pragma_database_list to see attached databases.",
      resourceType: "database",
      resourceName: rawSchema,
    },
  );
}

function tableNotFound(tableName: string): ResourceNotFoundError {
  return new ResourceNotFoundError(
    `Table '${tableName}' does not exist`,
    "TABLE_NOT_FOUND",
    {
      suggestion:
        "Table not found. Run sqlite_list_tables to see available tables.",
      resourceType: "table",
      resourceName: tableName,
    },
  );
}

async function resolveSchemaOnlyIndexTarget(
  adapter: SqliteAdapter,
  targetSchema: string | undefined,
): Promise<{ schemas: string[]; tableNameStr: string | undefined }> {
  if (targetSchema === undefined) {
    const dbsResult = await adapter.executeQuery("pragma database_list");
    return {
      schemas: (dbsResult.rows ?? []).map((row) => rowString(row, "name")),
      tableNameStr: undefined,
    };
  }

  const rawSchema = validateAdminSchemaIdentifier(targetSchema);
  const dbNames = await getAttachedDatabaseNames(adapter);
  const matchedDb = dbNames.find(
    (n) => n.toLowerCase() === rawSchema.toLowerCase(),
  );
  if (!matchedDb) {
    throw databaseNotFound(rawSchema);
  }
  return { schemas: [matchedDb], tableNameStr: undefined };
}

async function resolveQualifiedIndexTarget(
  adapter: SqliteAdapter,
  targetTable: string,
  targetSchema: string,
  isCodeMode: boolean,
): Promise<{ schemas: string[]; tableNameStr: string | undefined }> {
  const {
    targetSchema: resolvedSchema,
    actualTarget,
    displayTarget,
    dbNames,
  } = await resolveAdminTarget(adapter, targetTable, targetSchema, isCodeMode);
  const rawSchema =
    resolvedSchema ?? validateAdminSchemaIdentifier(targetSchema);
  const matchedDb = dbNames.find(
    (n) => n.toLowerCase() === rawSchema.toLowerCase(),
  );
  if (!matchedDb) {
    throw databaseNotFound(rawSchema);
  }
  const qualifiedLookup = `${quoteSingleIdentifier(matchedDb)}.${quoteSingleIdentifier(actualTarget)}`;
  try {
    const resolved = await validateTableExists(
      adapter,
      qualifiedLookup,
      isCodeMode,
    );
    if (
      !isCodeMode &&
      resolved.table.toLowerCase() !== actualTarget.toLowerCase()
    ) {
      throw new Error("Disallowed outer-quoted schema split in direct mode");
    }
    return { schemas: [resolved.schema], tableNameStr: resolved.table };
  } catch {
    throw tableNotFound(displayTarget);
  }
}

async function resolveUnqualifiedIndexTarget(
  adapter: SqliteAdapter,
  targetTable: string,
  isCodeMode: boolean,
): Promise<{ schemas: string[]; tableNameStr: string | undefined }> {
  const trimmedTarget = targetTable.trim();
  const cleanTarget = unquoteIdentifier(trimmedTarget).trim();
  try {
    const resolved = await validateTableExists(
      adapter,
      targetTable,
      isCodeMode,
    );
    if (
      !isCodeMode &&
      isEntirelyQuotedIdentifier(trimmedTarget) &&
      resolved.table.toLowerCase() !== cleanTarget.toLowerCase()
    ) {
      throw tableNotFound(targetTable);
    }
    return { schemas: [resolved.schema], tableNameStr: resolved.table };
  } catch (err: unknown) {
    const dbNames = await getAttachedDatabaseNames(adapter);
    const matchedAttachedDb = isCodeMode
      ? dbNames.find(
          (n) =>
            n.toLowerCase() === cleanTarget.toLowerCase() &&
            n.toLowerCase() !== "main" &&
            n.toLowerCase() !== "temp",
        )
      : undefined;
    if (matchedAttachedDb !== undefined) {
      return { schemas: [matchedAttachedDb], tableNameStr: undefined };
    }
    if (
      err instanceof ResourceNotFoundError &&
      !isEntirelyQuotedIdentifier(trimmedTarget)
    ) {
      const schemaPrefix = parseTableReference(trimmedTarget).schema;
      if (
        schemaPrefix !== undefined &&
        schemaPrefix !== "" &&
        !dbNames.some((n) => n.toLowerCase() === schemaPrefix.toLowerCase())
      ) {
        throw databaseNotFound(schemaPrefix);
      }
    }
    throw err;
  }
}

/**
 * Resolve schema list and optional table filter for `sqlite_index_stats`.
 */
export async function resolveIndexStatsTarget(
  adapter: SqliteAdapter,
  targetTable: string | undefined,
  targetSchema: string | undefined,
  isCodeMode: boolean,
): Promise<{ schemas: string[]; tableNameStr: string | undefined }> {
  if (targetTable === undefined) {
    return resolveSchemaOnlyIndexTarget(adapter, targetSchema);
  }
  if (targetSchema !== undefined) {
    return resolveQualifiedIndexTarget(
      adapter,
      targetTable,
      targetSchema,
      isCodeMode,
    );
  }
  return resolveUnqualifiedIndexTarget(adapter, targetTable, isCodeMode);
}
