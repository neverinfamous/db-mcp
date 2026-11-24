/**
 * SQLite Performance Index Validation & Resolution Helpers
 *
 * Schema/table identifier syntax validation, attached-DB fallback resolution,
 * and sqlite_stat1 row filtering helpers.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  isSpatialiteSystemIndex,
  isSpatialiteSystemTable,
} from "../core/index.js";
import {
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "../admin/helpers.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";

export function validateTableIdentifierSyntax(tableName: string): void {
  const trimmed = tableName.trim();
  const rawUnquoted = unquoteIdentifier(trimmed);
  if (rawUnquoted.trim() === "") {
    quoteSingleIdentifier("");
  }
  quoteSingleIdentifier(rawUnquoted);
  const parsed = parseTableReference(trimmed);
  if (parsed.schema !== undefined) {
    if (parsed.table.trim() === "") {
      quoteSingleIdentifier("");
    }
    quoteSingleIdentifier(parsed.table);
    if (parsed.schema !== "" || /^(""|''|``|\[\])\./.test(trimmed)) {
      if (parsed.schema.trim() === "") {
        quoteSingleIdentifier("");
      }
      quoteSingleIdentifier(parsed.schema);
    }
  }
}

export async function checkTableExistsInSchema(
  adapter: SqliteAdapter,
  schemaName: string,
  tableName: string,
): Promise<string | undefined> {
  const lowerTable = tableName.toLowerCase();
  const effectiveTable =
    lowerTable === "sqlite_master"
      ? "sqlite_schema"
      : lowerTable === "sqlite_temp_master"
        ? "sqlite_temp_schema"
        : tableName;
  const res = await adapter.executeReadQuery(
    `SELECT name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?) LIMIT 1`,
    [schemaName, effectiveTable],
  );
  const matched = res.rows?.[0]?.["name"];
  return typeof matched === "string" ? matched : undefined;
}

async function resolveSwappedCodeModeSchemaAndTable(
  adapter: SqliteAdapter,
  targetSchema: string,
  targetTable: string,
  prelimRawSchema: string,
  dbNames: string[],
): Promise<{
  targetSchema: string;
  targetTable: string;
  matchedDb: string | undefined;
}> {
  const rawTargetTable = unquoteIdentifier(targetTable).trim();
  const targetAsDb = !targetTable.trim().includes(".")
    ? dbNames.find(
        (name) => name.toLowerCase() === rawTargetTable.toLowerCase(),
      )
    : undefined;
  if (targetAsDb !== undefined) {
    return {
      targetSchema: targetAsDb,
      targetTable: targetSchema,
      matchedDb: targetAsDb,
    };
  }
  if (rawTargetTable !== "") {
    const schemaExistsAsTable =
      (await checkTableExistsInSchema(adapter, "main", prelimRawSchema)) ??
      (await checkTableExistsInSchema(adapter, "temp", prelimRawSchema));
    const tableExistsAsTable =
      (await checkTableExistsInSchema(adapter, "main", rawTargetTable)) ??
      (await checkTableExistsInSchema(adapter, "temp", rawTargetTable));
    if (schemaExistsAsTable !== undefined && tableExistsAsTable === undefined) {
      return {
        targetSchema: targetTable,
        targetTable: targetSchema,
        matchedDb: undefined,
      };
    }
  }
  return { targetSchema, targetTable, matchedDb: undefined };
}

async function findMatchedTableInValidatedSchema(
  adapter: SqliteAdapter,
  validatedSchema: string,
  targetTable: string,
): Promise<{ matchedTable: string; rawUnquoted: string }> {
  validateTableIdentifierSyntax(targetTable);
  const trimmedTarget = targetTable.trim();
  const rawUnquoted = unquoteIdentifier(trimmedTarget);
  const parsedInput = parseTableReference(trimmedTarget);

  let matchedTable: string | undefined;
  if (
    parsedInput.schema !== undefined &&
    parsedInput.schema !== "" &&
    parsedInput.schema.toLowerCase() === validatedSchema.toLowerCase()
  ) {
    matchedTable =
      (await checkTableExistsInSchema(
        adapter,
        validatedSchema,
        parsedInput.table,
      )) ??
      (await checkTableExistsInSchema(adapter, validatedSchema, rawUnquoted));
  } else {
    matchedTable = await checkTableExistsInSchema(
      adapter,
      validatedSchema,
      rawUnquoted,
    );
    if (
      matchedTable === undefined &&
      rawUnquoted !== trimmedTarget &&
      rawUnquoted.includes(".") &&
      !rawUnquoted.startsWith(".")
    ) {
      const innerParsed = parseTableReference(rawUnquoted);
      if (
        innerParsed.schema !== undefined &&
        innerParsed.schema !== "" &&
        innerParsed.schema.toLowerCase() === validatedSchema.toLowerCase()
      ) {
        matchedTable = await checkTableExistsInSchema(
          adapter,
          validatedSchema,
          innerParsed.table,
        );
      }
    }
  }

  if (matchedTable === undefined) {
    throw new ResourceNotFoundError(
      `Table '${rawUnquoted}' does not exist in schema '${validatedSchema}'`,
      "TABLE_NOT_FOUND",
      {
        suggestion:
          "Table not found. Run sqlite_list_tables to see available tables.",
        resourceType: "table",
        resourceName: rawUnquoted,
      },
    );
  }
  return { matchedTable, rawUnquoted };
}

export async function resolveValidatedSchemaAndTable(
  adapter: SqliteAdapter,
  inputSchema: string,
  inputTable?: string,
  isCodeMode = false,
): Promise<{
  validatedSchema: string;
  matchedTable: string | undefined;
  effectiveTable: string | undefined;
}> {
  let targetSchema = inputSchema;
  let targetTable = inputTable;
  const dbNames = await getAttachedDatabaseNames(adapter);
  const prelimRawSchema = unquoteIdentifier(targetSchema).trim();
  let matchedDb = dbNames.find(
    (name) => name.toLowerCase() === prelimRawSchema.toLowerCase(),
  );

  if (
    isCodeMode &&
    matchedDb === undefined &&
    prelimRawSchema !== "" &&
    targetTable !== undefined
  ) {
    const swapped = await resolveSwappedCodeModeSchemaAndTable(
      adapter,
      targetSchema,
      targetTable,
      prelimRawSchema,
      dbNames,
    );
    targetSchema = swapped.targetSchema;
    targetTable = swapped.targetTable;
    matchedDb = swapped.matchedDb;
  }

  const trimmedSchema = targetSchema.trim();
  const isQuotedSchema =
    (trimmedSchema.startsWith('"') && trimmedSchema.endsWith('"')) ||
    (trimmedSchema.startsWith("'") && trimmedSchema.endsWith("'")) ||
    (trimmedSchema.startsWith("`") && trimmedSchema.endsWith("`")) ||
    (trimmedSchema.startsWith("[") && trimmedSchema.endsWith("]"));
  if (!isQuotedSchema && trimmedSchema.includes(".")) {
    throw new ValidationError(
      `Invalid schema identifier '${targetSchema}': unquoted dot-qualified schema names are not allowed.`,
      "INVALID_IDENTIFIER",
    );
  }
  const rawSchema = validateAdminSchemaIdentifier(targetSchema);
  matchedDb ??= dbNames.find(
    (name) => name.toLowerCase() === rawSchema.toLowerCase(),
  );
  if (matchedDb === undefined) {
    throw new ResourceNotFoundError(
      `Database '${rawSchema}' not found`,
      "DATABASE_NOT_FOUND",
      {
        suggestion:
          "Run sqlite_pragma_database_list to see attached databases.",
        resourceType: "database",
        resourceName: rawSchema,
      },
    );
  }

  const validatedSchema = matchedDb;
  if (targetTable === undefined) {
    return {
      validatedSchema,
      matchedTable: undefined,
      effectiveTable: undefined,
    };
  }

  const { matchedTable } = await findMatchedTableInValidatedSchema(
    adapter,
    validatedSchema,
    targetTable,
  );
  return { validatedSchema, matchedTable, effectiveTable: targetTable };
}

export async function fetchShadowTablesForSchema(
  adapter: SqliteAdapter,
  statSchema: string,
): Promise<Set<string>> {
  const shadowTables = new Set<string>();
  try {
    const shadowRes = await adapter.executeReadQuery(
      `SELECT name FROM pragma_table_list WHERE LOWER(schema) = LOWER(?) AND type = 'shadow'`,
      [statSchema],
    );
    for (const sr of shadowRes.rows ?? []) {
      if (typeof sr["name"] === "string") {
        shadowTables.add(sr["name"].toLowerCase());
      }
    }
  } catch {
    // Ignore if pragma_table_list is unavailable
  }
  return shadowTables;
}

export function filterHitRateStatRows(
  rawRows: Record<string, unknown>[],
  excludeSystem: boolean,
  shadowTables: Set<string>,
  targetTable: string | undefined,
): Record<string, unknown>[] {
  if (!excludeSystem) return rawRows;
  return rawRows.filter((r: Record<string, unknown>) => {
    const tblName = typeof r["table_name"] === "string" ? r["table_name"] : "";
    const idxName =
      typeof r["index_name"] === "string" ? r["index_name"] : null;
    if (idxName === null) return false;
    if (
      idxName.toLowerCase().startsWith("sqlite_autoindex_") ||
      isSpatialiteSystemIndex(idxName) ||
      isSpatialiteSystemTable(tblName) ||
      shadowTables.has(tblName.toLowerCase())
    ) {
      return false;
    }
    if (targetTable === undefined && tblName.toLowerCase().startsWith("_mcp_")) {
      return false;
    }
    return true;
  });
}
