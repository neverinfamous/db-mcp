/**
 * List Constraints Tool
 *
 * Aggregates all constraint information for a given table:
 * primary keys, foreign keys, unique indexes, and CHECK constraints.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  databaseNotFoundError,
  dottedNameSuggestion,
  isEntirelyQuotedIdentifier,
  resolveExplicitSchema,
  validateTargetIdentifier,
} from "./system-filters.js";
import {
  ListConstraintsSchema,
  ListConstraintsValidationSchema,
  ListConstraintsCodeModeValidationSchema,
  ListConstraintsOutputSchema,
} from "../../schemas/schema.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";
import {
  collectUniqueIndexes,
  groupForeignKeys,
  parseCheckConstraints,
  resolveSwappedSchemaAndTable,
} from "./constraints-helpers.js";

interface ConstraintsTarget {
  resolvedSchema: string | undefined;
  schemaPrefix: string;
  tableStr: string;
  actualTableName: string;
  resourceType: string;
}

async function queryMasterInDb(
  adapter: SqliteAdapter,
  db: string,
  candidate: string,
): Promise<ConstraintsTarget | undefined> {
  const res = await adapter.executeReadQuery(
    `SELECT name, type FROM ${quoteSingleIdentifier(db)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
    [candidate],
  );
  const row = res.rows?.[0];
  if (!row) return undefined;
  const actualTableName = rowString(row, "name");
  return {
    resolvedSchema: db,
    schemaPrefix: `${quoteSingleIdentifier(db)}.`,
    tableStr: quoteSingleIdentifier(actualTableName),
    actualTableName,
    resourceType: rowString(row, "type"),
  };
}

async function findFirstConstraintTarget<T>(
  items: readonly T[],
  probe: (item: T) => Promise<ConstraintsTarget | undefined>,
): Promise<ConstraintsTarget | undefined> {
  return items.reduce<Promise<ConstraintsTarget | undefined>>(
    async (accPromise, item) => {
      const existing = await accPromise;
      if (existing !== undefined) return existing;
      return probe(item);
    },
    Promise.resolve(undefined),
  );
}

async function tryQuotedInnerConstraintTarget(
  adapter: SqliteAdapter,
  rawUnquotedTable: string,
  searchOrder: string[],
  resolvedInputSchema: string | undefined,
  rawSchemaInput: string | undefined,
): Promise<ConstraintsTarget | undefined> {
  const parsedUnquoted = parseTableReference(rawUnquotedTable);
  if (
    parsedUnquoted.schema === undefined ||
    parsedUnquoted.schema === "" ||
    parsedUnquoted.table.trim() === ""
  ) {
    return undefined;
  }
  const matchedQuotedDb = searchOrder.find(
    (d) => d.toLowerCase() === parsedUnquoted.schema?.toLowerCase(),
  );
  if (matchedQuotedDb === undefined) return undefined;

  if (
    resolvedInputSchema !== undefined &&
    matchedQuotedDb.toLowerCase() !== resolvedInputSchema.toLowerCase()
  ) {
    throw new ValidationError(
      `Conflicting schema definitions: '${rawSchemaInput}' vs '${parsedUnquoted.schema}'`,
    );
  }
  return queryMasterInDb(adapter, matchedQuotedDb, parsedUnquoted.table);
}

async function lookupConstraintTargetInMatchedOrSearchOrder(
  adapter: SqliteAdapter,
  searchOrder: string[],
  matchedDb: string | undefined,
  explicitSchema: string | undefined,
  resolvedInputSchema: string | undefined,
  parsedSchema: string | undefined,
  rawUnquotedTable: string,
  baseTable: string,
): Promise<ConstraintsTarget | undefined> {
  if (explicitSchema !== undefined && matchedDb !== undefined) {
    const candidatesInMatched =
      resolvedInputSchema !== undefined &&
      parsedSchema !== undefined &&
      parsedSchema.toLowerCase() !== resolvedInputSchema.toLowerCase()
        ? [rawUnquotedTable]
        : rawUnquotedTable !== baseTable
          ? [baseTable, rawUnquotedTable]
          : [baseTable];
    const matched = await findFirstConstraintTarget(candidatesInMatched, (c) =>
      queryMasterInDb(adapter, matchedDb, c),
    );
    if (matched !== undefined) return matched;
  }

  if (resolvedInputSchema === undefined) {
    const candidateNames =
      explicitSchema !== undefined ? [rawUnquotedTable] : [baseTable];
    const pairs = candidateNames.flatMap((c) =>
      searchOrder.map((db) => ({ db, c })),
    );
    return findFirstConstraintTarget(pairs, async ({ db, c }) => {
      try {
        return await queryMasterInDb(adapter, db, c);
      } catch {
        return undefined;
      }
    });
  }
  return undefined;
}

async function resolveConstraintsTarget(
  adapter: SqliteAdapter,
  tableInput: string,
  schemaInput: string | undefined,
  resolvedInputSchema: string | undefined,
): Promise<ConstraintsTarget> {
  const entirelyQuoted = isEntirelyQuotedIdentifier(tableInput.trim());
  const parsed = parseTableReference(tableInput);
  const rawUnquotedTable = unquoteIdentifier(tableInput);
  const parsedSchema =
    !entirelyQuoted && parsed.schema !== undefined && parsed.schema !== ""
      ? parsed.schema
      : undefined;
  const explicitSchema = resolvedInputSchema ?? parsedSchema;
  const baseTable =
    entirelyQuoted || parsed.schema === "" ? rawUnquotedTable : parsed.table;

  const dbListRes = await adapter.executeReadQuery("PRAGMA database_list");
  const dbs = (dbListRes.rows ?? []).map((r) => rowString(r, "name"));
  const searchOrder = dbs.includes("temp")
    ? ["temp", ...dbs.filter((d) => d !== "temp")]
    : ["temp", ...dbs];

  if (
    resolvedInputSchema !== undefined &&
    parsedSchema !== undefined &&
    parsedSchema.toLowerCase() !== resolvedInputSchema.toLowerCase()
  ) {
    const literalTarget = await queryMasterInDb(
      adapter,
      resolvedInputSchema,
      rawUnquotedTable,
    );
    if (literalTarget !== undefined) return literalTarget;
    if (searchOrder.some((d) => d.toLowerCase() === parsedSchema.toLowerCase())) {
      throw new ValidationError(
        `Conflicting schema definitions: '${schemaInput}' vs '${parsedSchema}'`,
      );
    }
  }

  const matchedDb =
    explicitSchema !== undefined
      ? searchOrder.find((d) => d.toLowerCase() === explicitSchema.toLowerCase())
      : undefined;

  const matched = await lookupConstraintTargetInMatchedOrSearchOrder(
    adapter,
    searchOrder,
    matchedDb,
    explicitSchema,
    resolvedInputSchema,
    parsedSchema,
    rawUnquotedTable,
    baseTable,
  );
  if (matched !== undefined) return matched;

  if (entirelyQuoted) {
    const innerMatched = await tryQuotedInnerConstraintTarget(
      adapter,
      rawUnquotedTable,
      searchOrder,
      resolvedInputSchema,
      schemaInput,
    );
    if (innerMatched !== undefined) return innerMatched;
  }

  if (parsedSchema !== undefined && matchedDb === undefined) {
    throw databaseNotFoundError(
      parsedSchema,
      dottedNameSuggestion(parsedSchema, baseTable),
    );
  }
  throw new ResourceNotFoundError(`Table '${tableInput}' does not exist`, "TABLE_NOT_FOUND", {
    suggestion: "Table not found. Run sqlite_list_tables to see available tables.",
    resourceType: "table",
    resourceName: tableInput,
  });
}

async function fetchTableConstraintsPayload(
  adapter: SqliteAdapter,
  target: ConstraintsTarget,
  tableDisplay: string,
): Promise<Record<string, unknown>> {
  if (target.resourceType === "view") {
    return {
      success: true,
      table: tableDisplay,
      primaryKey: [],
      foreignKeys: [],
      uniqueIndexes: [],
      checkConstraints: [],
    };
  }

  const tableCheck = await adapter.executeReadQuery(
    `PRAGMA ${target.schemaPrefix}table_info(${target.tableStr})`,
  );
  const filteredRows = (tableCheck.rows ?? []).filter(
    (row) => rowNumber(row, "pk") > 0,
  );
  filteredRows.sort((a, b) => rowNumber(a, "pk") - rowNumber(b, "pk"));
  const primaryKey = filteredRows.map((r) => rowString(r, "name"));

  const fkResult = await adapter.executeReadQuery(
    `PRAGMA ${target.schemaPrefix}foreign_key_list(${target.tableStr})`,
  );
  const foreignKeys = groupForeignKeys(fkResult.rows ?? []);
  const uniqueIndexes = await collectUniqueIndexes(
    adapter,
    target.actualTableName,
    target.resolvedSchema,
    target.schemaPrefix,
  );
  const ddlResult = await adapter.executeReadQuery(
    `SELECT sql FROM ${target.schemaPrefix}sqlite_master WHERE type = 'table' AND name COLLATE NOCASE = ?`,
    [target.actualTableName],
  );
  const checkConstraints = parseCheckConstraints(
    rowString(ddlResult.rows?.[0], "sql"),
  );

  return {
    success: true,
    table: tableDisplay,
    primaryKey,
    foreignKeys,
    uniqueIndexes,
    checkConstraints,
  };
}

async function handleListConstraints(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input;
  try {
    // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    input = isCodeMode
      ? ListConstraintsCodeModeValidationSchema.parse(params)
      : ListConstraintsValidationSchema.parse(params);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    let resolvedInputSchema: string | undefined;
    if (input.schema !== undefined) {
      if (isCodeMode) {
        const resolved = await resolveSwappedSchemaAndTable(
          adapter,
          input.schema,
          input.table,
        );
        resolvedInputSchema = resolved.resolvedInputSchema;
        input = {
          ...input,
          table: resolved.tableInput,
          schema: resolved.schemaInput,
        };
      } else {
        resolvedInputSchema = await resolveExplicitSchema(adapter, input.schema);
      }
    }

    try {
      validateTargetIdentifier(input.table, "Table");
    } catch (err: unknown) {
      const truncatedTable =
        input.table.length > 50
          ? input.table.substring(0, 50) + "..."
          : input.table;
      const reason =
        err instanceof Error ? err.message : "must be a valid identifier";
      return formatHandlerError(
        new ValidationError(`Invalid table name '${truncatedTable}': ${reason}`),
      );
    }

    const target = await resolveConstraintsTarget(
      adapter,
      input.table,
      input.schema,
      resolvedInputSchema,
    );
    return await fetchTableConstraintsPayload(adapter, target, input.table);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createListConstraintsTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_list_constraints",
    description:
      "List all constraints for a table: primary key columns, foreign keys, unique indexes, and CHECK constraints. Provides a unified view of table integrity rules.",
    group: "schema",
    inputSchema: ListConstraintsSchema,
    outputSchema: ListConstraintsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("List Constraints"),
    handler: (params: unknown, context: RequestContext) =>
      handleListConstraints(adapter, params, context),
  };
}
