/**
 * Virtual Table Helpers
 *
 * Shared utilities for virtual table tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  InvalidIdentifierError,
  quoteSingleIdentifier,
  unquoteIdentifier,
  parseTableReference,
} from "../../../../utils/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import {
  findDbName,
  queryMasterByName,
  parseVirtualLookupTableRef,
  parseVirtualLookupSchemaRef,
  findSwappedExplicitVirtualTable,
  searchDefaultSchemasForVirtualTable,
  type ParsedLookupTableRef,
  type ParsedLookupSchemaRef,
} from "./lookup-helpers.js";

export interface VirtualTableLookupResult {
  displayTable: string;
  schemaPart: string;
  safeSchemaPrefix: string;
  schemaName: string;
  actualTableName: string;
  foundSchema: string;
  schemaNotFound: boolean;
  matchedRow: Record<string, unknown> | undefined;
}

interface LookupMutableState {
  schemaPart: string;
  actualTableName: string;
  displayTable: string;
  sqlResult: { rows?: Record<string, unknown>[] };
  foundSchema: string;
  schemaNotFound: boolean;
}

function buildDefaultSchemaOrder(dbNames: string[]): string[] {
  const defaultSchemas: string[] = [];
  if (dbNames.includes("temp")) defaultSchemas.push("temp");
  if (dbNames.includes("main")) defaultSchemas.push("main");
  for (const name of dbNames) {
    if (name !== "temp" && name !== "main") {
      defaultSchemas.push(name);
    }
  }
  if (defaultSchemas.length === 0) {
    defaultSchemas.push("main");
  }
  return defaultSchemas;
}

function trySwapPositionalExplicitSchema(
  input: { tableName: string; schema?: string | undefined },
  explicitSchema: string,
  tableRef: ParsedLookupTableRef,
  schemaRef: ParsedLookupSchemaRef,
  dbNames: string[],
  state: LookupMutableState,
): { matchedDbName: string; lowerSchema: string; swappedParsedFallbackTable?: string } | undefined {
  const swappedDb = findDbName(dbNames, tableRef.rawUnquotedTable.toLowerCase());
  if (!swappedDb) {
    return undefined;
  }
  state.schemaPart = swappedDb;
  const lowerSchema = swappedDb.toLowerCase();
  const rawSchemaInput =
    input.schema !== undefined ? input.schema.trim() : explicitSchema;
  const swappedParsedRaw = parseTableReference(rawSchemaInput);
  const swappedParsed =
    swappedParsedRaw.schema !== undefined
      ? swappedParsedRaw
      : schemaRef.isQuotedExplicitSchema && explicitSchema.includes(".")
        ? parseTableReference(explicitSchema)
        : swappedParsedRaw;
  const swappedParsedSchema =
    swappedParsed.schema !== undefined
      ? unquoteIdentifier(swappedParsed.schema.trim())
      : undefined;
  state.actualTableName = explicitSchema;
  if (swappedParsedSchema?.toLowerCase() === lowerSchema) {
    const fallback = unquoteIdentifier(swappedParsed.table.trim());
    state.displayTable = `${swappedDb}.${fallback}`;
    return { matchedDbName: swappedDb, lowerSchema, swappedParsedFallbackTable: fallback };
  }
  state.displayTable = `${swappedDb}.${state.actualTableName}`;
  return { matchedDbName: swappedDb, lowerSchema };
}

async function queryMatchedDbMaster(
  adapter: SqliteAdapter,
  matchedDbName: string,
  lowerSchema: string,
  swappedParsedFallbackTable: string | undefined,
  tableRef: ParsedLookupTableRef,
  state: LookupMutableState,
): Promise<void> {
  const prefix = quoteSingleIdentifier(matchedDbName) + ".";
  state.sqlResult = await queryMasterByName(adapter, prefix, state.actualTableName);
  if (state.sqlResult.rows && state.sqlResult.rows.length > 0) {
    state.foundSchema = matchedDbName;
    return;
  }
  if (
    swappedParsedFallbackTable !== undefined ||
    tableRef.parsed.schema?.toLowerCase() === lowerSchema
  ) {
    const fallbackTable = swappedParsedFallbackTable ?? tableRef.parsed.table;
    state.sqlResult = await queryMasterByName(adapter, prefix, fallbackTable);
    state.actualTableName = fallbackTable;
    if (state.sqlResult.rows && state.sqlResult.rows.length > 0) {
      state.foundSchema = matchedDbName;
    }
    return;
  }
  if (
    tableRef.hasQuotedQualifiedFallback &&
    tableRef.parsedUnquoted?.schema?.toLowerCase() === lowerSchema
  ) {
    quoteSingleIdentifier(tableRef.parsedUnquoted.table);
    quoteSingleIdentifier(tableRef.parsedUnquoted.schema);
    state.sqlResult = await queryMasterByName(
      adapter,
      prefix,
      tableRef.parsedUnquoted.table,
    );
    state.actualTableName = tableRef.parsedUnquoted.table;
    state.displayTable = `${matchedDbName}.${tableRef.parsedUnquoted.table}`;
    if (state.sqlResult.rows && state.sqlResult.rows.length > 0) {
      state.foundSchema = matchedDbName;
    }
  }
}

async function resolveExplicitSchemaLookup(
  adapter: SqliteAdapter,
  input: { tableName: string; schema?: string | undefined },
  explicitSchema: string,
  tableRef: ParsedLookupTableRef,
  schemaRef: ParsedLookupSchemaRef,
  dbNames: string[],
  defaultSchemas: string[],
  isCodeMode: boolean,
  state: LookupMutableState,
): Promise<void> {
  let lowerSchema = state.schemaPart.toLowerCase();
  let matchedDbName = schemaRef.hasLeadingUnquotedDotSchema
    ? undefined
    : findDbName(dbNames, lowerSchema);
  let swappedParsedFallbackTable: string | undefined;

  // [INVARIANT] Gate swapped (schema, tableName) positional recovery behind Code Mode.
  if (isCodeMode && !matchedDbName && tableRef.parsed.schema === undefined) {
    const swapped = trySwapPositionalExplicitSchema(
      input,
      explicitSchema,
      tableRef,
      schemaRef,
      dbNames,
      state,
    );
    if (swapped !== undefined) {
      matchedDbName = swapped.matchedDbName;
      lowerSchema = swapped.lowerSchema;
      swappedParsedFallbackTable = swapped.swappedParsedFallbackTable;
    }
  }

  if (!matchedDbName) {
    if (schemaRef.hasLeadingUnquotedDotSchema) {
      throw new InvalidIdentifierError(
        input.schema ?? explicitSchema,
        "Schema name cannot start or end with an unquoted dot",
      );
    }
    if (!schemaRef.isQuotedExplicitSchema && explicitSchema.includes(".")) {
      throw new InvalidIdentifierError(
        input.schema ?? explicitSchema,
        "Schema name cannot contain unquoted dots",
      );
    }
    if (isCodeMode && !input.tableName.trim().includes(".")) {
      const swapped = await findSwappedExplicitVirtualTable(
        adapter,
        defaultSchemas,
        explicitSchema,
        tableRef.rawUnquotedTable,
      );
      if (swapped) {
        state.schemaPart = tableRef.rawUnquotedTable;
        state.actualTableName = explicitSchema;
        state.displayTable = `${tableRef.rawUnquotedTable}.${explicitSchema}`;
      }
    }
    state.schemaNotFound = true;
    return;
  }

  await queryMatchedDbMaster(
    adapter,
    matchedDbName,
    lowerSchema,
    swappedParsedFallbackTable,
    tableRef,
    state,
  );
}

async function resolveImplicitSchemaLookup(
  adapter: SqliteAdapter,
  tableRef: ParsedLookupTableRef,
  dbNames: string[],
  defaultSchemas: string[],
  state: LookupMutableState,
): Promise<void> {
  if (state.schemaPart) {
    const matchedDbName = findDbName(dbNames, state.schemaPart.toLowerCase());
    if (matchedDbName) {
      const prefix = quoteSingleIdentifier(matchedDbName) + ".";
      state.sqlResult = await queryMasterByName(
        adapter,
        prefix,
        state.actualTableName,
      );
      if (state.sqlResult.rows && state.sqlResult.rows.length > 0) {
        state.foundSchema = matchedDbName;
      }
    }
  }

  if (!state.sqlResult.rows || state.sqlResult.rows.length === 0) {
    const fallbackTableName = state.schemaPart
      ? tableRef.rawUnquotedTable
      : state.actualTableName;
    const fallback = await searchDefaultSchemasForVirtualTable(
      adapter,
      defaultSchemas,
      fallbackTableName,
    );
    if (fallback.sqlResult.rows && fallback.sqlResult.rows.length > 0) {
      state.sqlResult = fallback.sqlResult;
      state.foundSchema = fallback.foundSchema;
      if (fallback.matchedTableName !== undefined) {
        state.actualTableName = fallback.matchedTableName;
      }
    }
  }

  if (
    (!state.sqlResult.rows || state.sqlResult.rows.length === 0) &&
    tableRef.hasQuotedQualifiedFallback &&
    tableRef.parsedUnquoted?.schema !== undefined
  ) {
    const matchedDbName = findDbName(
      dbNames,
      tableRef.parsedUnquoted.schema.toLowerCase(),
    );
    if (matchedDbName) {
      quoteSingleIdentifier(tableRef.parsedUnquoted.table);
      quoteSingleIdentifier(tableRef.parsedUnquoted.schema);
      const prefix = quoteSingleIdentifier(matchedDbName) + ".";
      state.sqlResult = await queryMasterByName(
        adapter,
        prefix,
        tableRef.parsedUnquoted.table,
      );
      state.schemaPart = matchedDbName;
      state.actualTableName = tableRef.parsedUnquoted.table;
      state.displayTable = `${matchedDbName}.${tableRef.parsedUnquoted.table}`;
      if (state.sqlResult.rows && state.sqlResult.rows.length > 0) {
        state.foundSchema = matchedDbName;
      }
    }
  }
}

/**
 * Resolve a virtual table reference across main, temp, and attached schemas,
 * supporting explicit schema parameters and fallback for unquoted dotted table names.
 */
export async function lookupVirtualTable(
  adapter: SqliteAdapter,
  input: { tableName: string; schema?: string | undefined },
  isCodeMode = false,
): Promise<VirtualTableLookupResult> {
  const tableRef = parseVirtualLookupTableRef(input.tableName, isCodeMode);
  const schemaRef = parseVirtualLookupSchemaRef(input.schema, isCodeMode);
  const { parsed, rawUnquotedTable } = tableRef;
  const { explicitSchema } = schemaRef;

  const hasMatchingSchemaPrefix =
    explicitSchema !== undefined &&
    parsed.schema !== undefined &&
    parsed.schema !== "" &&
    parsed.schema.toLowerCase() === explicitSchema.toLowerCase();

  const state: LookupMutableState = {
    schemaPart: explicitSchema ?? parsed.schema ?? "",
    actualTableName:
      explicitSchema !== undefined || parsed.schema === ""
        ? rawUnquotedTable
        : parsed.table,
    displayTable:
      explicitSchema !== undefined
        ? hasMatchingSchemaPrefix
          ? `${explicitSchema}.${parsed.table}`
          : `${explicitSchema}.${input.tableName}`
        : input.tableName,
    sqlResult: { rows: [] },
    foundSchema: "",
    schemaNotFound: false,
  };

  const dbsResult = await adapter.executeReadQuery("PRAGMA database_list");
  const dbNames = dbsResult.rows
    ? dbsResult.rows.map((row: Record<string, unknown>) =>
        rowString(row, "name"),
      )
    : [];
  const defaultSchemas = buildDefaultSchemaOrder(dbNames);

  if (explicitSchema !== undefined) {
    await resolveExplicitSchemaLookup(
      adapter,
      input,
      explicitSchema,
      tableRef,
      schemaRef,
      dbNames,
      defaultSchemas,
      isCodeMode,
      state,
    );
  } else {
    await resolveImplicitSchemaLookup(
      adapter,
      tableRef,
      dbNames,
      defaultSchemas,
      state,
    );
  }

  let schemaName = state.schemaPart ? state.schemaPart + "." : "";
  let safeSchemaPrefix = state.schemaPart
    ? quoteSingleIdentifier(state.schemaPart) + "."
    : "";

  if (state.foundSchema) {
    state.schemaPart = state.foundSchema;
    safeSchemaPrefix = quoteSingleIdentifier(state.foundSchema) + ".";
    schemaName = state.foundSchema + ".";
  }

  return {
    displayTable: state.displayTable,
    schemaPart: state.schemaPart,
    safeSchemaPrefix,
    schemaName,
    actualTableName: state.actualTableName,
    foundSchema: state.foundSchema,
    schemaNotFound: state.schemaNotFound,
    matchedRow: state.sqlResult.rows?.[0],
  };
}

export { extractVirtualTableModule } from "./module-parser.js";
