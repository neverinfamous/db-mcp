/**
 * ALTER TABLE Target Resolution Helpers
 *
 * Extracted from alter-table-helpers.ts to keep files under 500 lines and
 * functions concise with shallow nesting.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  collectShadowTablesInSchema,
  databaseNotFoundError,
  dottedNameSuggestion,
  isEntirelyQuotedIdentifier,
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
  resolveExplicitSchema,
  validateTargetIdentifier,
} from "./system-filters.js";
import { resolveSwappedSchemaAndTable } from "./constraints-helpers.js";
import { rowString } from "../../../../utils/row-accessors.js";

export interface ResolvedAlterTarget {
  actualTableName: string;
  resolvedTableInput: string;
  resolvedSchema: string | undefined;
  schemaPrefix: string;
  quotedTable: string;
  searchOrder: string[];
}

interface LookupMatch {
  resolvedSchema: string;
  schemaPrefix: string;
  actualTableName: string;
  resourceType: string;
  tableSql: string;
}

interface LookupContext {
  adapter: SqliteAdapter;
  rawTableInput: string;
  rawSchemaInput: string | undefined;
  resolvedInputSchema: string | undefined;
  parsedSchema: string | undefined;
  explicitSchema: string | undefined;
  rawUnquotedTable: string;
  baseTableName: string;
  entirelyQuoted: boolean;
  searchOrder: string[];
}

async function runSequentialLookup<T>(
  items: readonly T[],
  probe: (item: T) => Promise<LookupMatch | undefined>,
): Promise<LookupMatch | undefined> {
  return items.reduce<Promise<LookupMatch | undefined>>(
    async (accPromise, item) => {
      const existing = await accPromise;
      if (existing !== undefined) return existing;
      return probe(item);
    },
    Promise.resolve(undefined),
  );
}

async function lookupTableInDb(
  adapter: SqliteAdapter,
  db: string,
  candidate: string,
): Promise<LookupMatch | undefined> {
  const res = await adapter.executeReadQuery(
    `SELECT name, type, sql FROM ${quoteSingleIdentifier(db)}.sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
    [candidate],
  );
  const row = res.rows?.[0];
  if (!row) return undefined;
  return {
    resolvedSchema: db,
    schemaPrefix: `${quoteSingleIdentifier(db)}.`,
    actualTableName: rowString(row, "name"),
    resourceType: rowString(row, "type"),
    tableSql: rowString(row, "sql"),
  };
}

async function resolveInputSchemaContext(
  adapter: SqliteAdapter,
  rawTableInput: string,
  rawSchemaInput: string | undefined,
  isCodeMode: boolean,
): Promise<{
  resolvedInputSchema: string | undefined;
  rawTableInput: string;
  rawSchemaInput: string | undefined;
}> {
  if (rawSchemaInput === undefined) {
    return { resolvedInputSchema: undefined, rawTableInput, rawSchemaInput };
  }
  if (!isCodeMode) {
    const resolvedInputSchema = await resolveExplicitSchema(adapter, rawSchemaInput);
    return { resolvedInputSchema, rawTableInput, rawSchemaInput };
  }
  const resolved = await resolveSwappedSchemaAndTable(
    adapter,
    rawSchemaInput,
    rawTableInput,
  );
  return {
    resolvedInputSchema: resolved.resolvedInputSchema,
    rawTableInput: resolved.tableInput,
    rawSchemaInput: resolved.schemaInput,
  };
}

async function tryQuotedInnerSchemaLookup(
  ctx: LookupContext,
): Promise<{ match: LookupMatch | undefined; candidateTable: string }> {
  const parsedUnquoted = parseTableReference(ctx.rawUnquotedTable);
  if (
    parsedUnquoted.schema === undefined ||
    parsedUnquoted.schema === "" ||
    parsedUnquoted.table.trim() === ""
  ) {
    return { match: undefined, candidateTable: ctx.baseTableName };
  }

  const matchedQuotedDb = ctx.searchOrder.find(
    (d) => d.toLowerCase() === parsedUnquoted.schema?.toLowerCase(),
  );
  if (matchedQuotedDb === undefined) {
    return { match: undefined, candidateTable: ctx.baseTableName };
  }

  if (
    ctx.resolvedInputSchema !== undefined &&
    matchedQuotedDb.toLowerCase() !== ctx.resolvedInputSchema.toLowerCase()
  ) {
    throw new ValidationError(
      `Conflicting schema definitions: '${ctx.rawSchemaInput}' vs '${parsedUnquoted.schema}'`,
    );
  }
  const match = await lookupTableInDb(
    ctx.adapter,
    matchedQuotedDb,
    parsedUnquoted.table,
  );
  return { match, candidateTable: parsedUnquoted.table };
}

async function findAlterTargetMatch(
  ctx: LookupContext,
  matchedDb: string | undefined,
): Promise<{ match: LookupMatch | undefined; effectiveCandidateTable: string }> {
  if (
    ctx.resolvedInputSchema !== undefined &&
    ctx.parsedSchema !== undefined &&
    ctx.parsedSchema.toLowerCase() !== ctx.resolvedInputSchema.toLowerCase()
  ) {
    const literalMatch = await lookupTableInDb(
      ctx.adapter,
      ctx.resolvedInputSchema,
      ctx.rawUnquotedTable,
    );
    if (literalMatch !== undefined) {
      return { match: literalMatch, effectiveCandidateTable: ctx.baseTableName };
    }
    if (
      ctx.searchOrder.some(
        (d) => d.toLowerCase() === ctx.parsedSchema?.toLowerCase(),
      )
    ) {
      throw new ValidationError(
        `Conflicting schema definitions: '${ctx.rawSchemaInput}' vs '${ctx.parsedSchema}'`,
      );
    }
  }

  if (ctx.explicitSchema !== undefined && matchedDb !== undefined) {
    const candidatesInMatched =
      ctx.resolvedInputSchema !== undefined &&
      ctx.parsedSchema !== undefined &&
      ctx.parsedSchema.toLowerCase() !== ctx.resolvedInputSchema.toLowerCase()
        ? [ctx.rawUnquotedTable]
        : ctx.rawUnquotedTable !== ctx.baseTableName
          ? [ctx.baseTableName, ctx.rawUnquotedTable]
          : [ctx.baseTableName];
    const match = await runSequentialLookup(candidatesInMatched, (candidate) =>
      lookupTableInDb(ctx.adapter, matchedDb, candidate),
    );
    if (match !== undefined) {
      return { match, effectiveCandidateTable: ctx.baseTableName };
    }
  }

  if (ctx.resolvedInputSchema === undefined) {
    const candidateNames =
      ctx.explicitSchema !== undefined
        ? [ctx.rawUnquotedTable]
        : [ctx.baseTableName];
    const pairs = candidateNames.flatMap((candidate) =>
      ctx.searchOrder.map((db) => ({ db, candidate })),
    );
    const match = await runSequentialLookup(pairs, async ({ db, candidate }) => {
      try {
        return await lookupTableInDb(ctx.adapter, db, candidate);
      } catch {
        return undefined;
      }
    });
    if (match !== undefined) {
      return { match, effectiveCandidateTable: ctx.baseTableName };
    }
  }

  if (ctx.entirelyQuoted) {
    const quotedLookup = await tryQuotedInnerSchemaLookup(ctx);
    return {
      match: quotedLookup.match,
      effectiveCandidateTable: quotedLookup.candidateTable,
    };
  }

  return { match: undefined, effectiveCandidateTable: ctx.baseTableName };
}

async function assertAlterTargetAllowed(
  adapter: SqliteAdapter,
  rawTableInput: string,
  operation: string,
  match: LookupMatch,
): Promise<void> {
  if (match.resourceType === "view") {
    throw new ValidationError(
      "ALTER TABLE operations are not supported on views in SQLite. Drop and recreate the view instead.",
      "SQLITE_LIMITATION",
    );
  }

  let isVirtual = /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(match.tableSql);
  let isShadow = false;
  try {
    const tlRes = await adapter.executeReadQuery(
      "SELECT type FROM pragma_table_list WHERE LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)",
      [match.actualTableName, match.resolvedSchema],
    );
    const tlType = rowString(tlRes.rows?.[0], "type").toLowerCase();
    if (tlType === "virtual") isVirtual = true;
    if (tlType === "shadow") isShadow = true;
  } catch {
    // Fallback if pragma_table_list is unavailable
  }

  if (!isShadow) {
    const shadowTables = await collectShadowTablesInSchema(
      adapter,
      match.resolvedSchema,
    );
    if (shadowTables.has(match.actualTableName.toLowerCase())) {
      isShadow = true;
    }
  }

  if (isShadow) {
    throw new ValidationError(
      `Cannot alter virtual table shadow table '${rawTableInput}' in SQLite.`,
      "SQLITE_LIMITATION",
    );
  }
  if (isVirtual && operation !== "rename_table") {
    throw new ValidationError(
      `ALTER TABLE ${operation} is not supported on virtual table '${rawTableInput}' in SQLite.`,
      "SQLITE_LIMITATION",
    );
  }
}

function validateAlterTableInputName(rawTableInput: string): void {
  try {
    validateTargetIdentifier(rawTableInput, "Table");
  } catch (error: unknown) {
    const truncatedTable =
      rawTableInput.length > 50
        ? rawTableInput.substring(0, 50) + "..."
        : rawTableInput;
    throw new ValidationError(
      `Invalid table name '${truncatedTable}': ${error instanceof Error ? error.message : "invalid identifier"}`,
    );
  }
}

function assertAlterTargetMatchedAndUnprotected(
  rawTableInput: string,
  parsedSchema: string | undefined,
  matchedDb: string | undefined,
  baseTableName: string,
  effectiveCandidateTable: string,
  match: LookupMatch | undefined,
): LookupMatch {
  // [INVARIANT] Report unattached schema prefixes as DATABASE_NOT_FOUND before
  // checking SYSTEM_TABLE_PROTECTED (e.g. `ghost_db.spatial_ref_sys`).
  if (match === undefined && parsedSchema !== undefined && matchedDb === undefined) {
    throw databaseNotFoundError(
      parsedSchema,
      dottedNameSuggestion(parsedSchema, baseTableName),
    );
  }

  const targetCheckName =
    match !== undefined ? match.actualTableName : effectiveCandidateTable;
  const quotedCheckName = quoteSingleIdentifier(targetCheckName);
  if (
    isSpatialiteSystemTable(quotedCheckName) ||
    isSpatialiteSystemView(quotedCheckName) ||
    targetCheckName.toLowerCase().startsWith("sqlite_")
  ) {
    throw new ValidationError(
      `Cannot alter system table '${rawTableInput}'`,
      "SYSTEM_TABLE_PROTECTED",
    );
  }

  if (match === undefined) {
    throw new ResourceNotFoundError(
      `Table or view '${rawTableInput}' does not exist`,
      "TABLE_NOT_FOUND",
      {
        suggestion:
          "Table or view not found. Run sqlite_list_tables or sqlite_list_views to see available resources.",
        resourceType: "table",
        resourceName: rawTableInput,
      },
    );
  }
  return match;
}

export async function resolveAlterTableTarget(
  adapter: SqliteAdapter,
  initialTableInput: string,
  initialSchemaInput: string | undefined,
  operation: string,
  isCodeMode = false,
): Promise<ResolvedAlterTarget> {
  const { resolvedInputSchema, rawTableInput, rawSchemaInput } =
    await resolveInputSchemaContext(
      adapter,
      initialTableInput,
      initialSchemaInput,
      isCodeMode,
    );
  validateAlterTableInputName(rawTableInput);

  const entirelyQuoted = isEntirelyQuotedIdentifier(rawTableInput.trim());
  const parsed = parseTableReference(rawTableInput);
  const rawUnquotedTable = unquoteIdentifier(rawTableInput);
  const parsedSchema =
    !entirelyQuoted && parsed.schema !== undefined && parsed.schema !== ""
      ? parsed.schema
      : undefined;
  const explicitSchema = resolvedInputSchema ?? parsedSchema;
  const baseTableName =
    entirelyQuoted || parsed.schema === "" ? rawUnquotedTable : parsed.table;

  const dbListRes = await adapter.executeReadQuery("PRAGMA database_list");
  const dbs = (dbListRes.rows ?? []).map((r) => rowString(r, "name"));
  const searchOrder = dbs.includes("temp")
    ? ["temp", ...dbs.filter((d) => d !== "temp")]
    : ["temp", ...dbs];
  const matchedDb =
    explicitSchema !== undefined
      ? searchOrder.find((d) => d.toLowerCase() === explicitSchema.toLowerCase())
      : undefined;

  const { match, effectiveCandidateTable } = await findAlterTargetMatch(
    {
      adapter,
      rawTableInput,
      rawSchemaInput,
      resolvedInputSchema,
      parsedSchema,
      explicitSchema,
      rawUnquotedTable,
      baseTableName,
      entirelyQuoted,
      searchOrder,
    },
    matchedDb,
  );

  const resolvedMatch = assertAlterTargetMatchedAndUnprotected(
    rawTableInput,
    parsedSchema,
    matchedDb,
    baseTableName,
    effectiveCandidateTable,
    match,
  );

  await assertAlterTargetAllowed(adapter, rawTableInput, operation, resolvedMatch);

  const quotedTable = `"${resolvedMatch.resolvedSchema.replace(/"/g, '""')}"."${resolvedMatch.actualTableName.replace(/"/g, '""')}"`;

  return {
    actualTableName: resolvedMatch.actualTableName,
    resolvedTableInput: rawTableInput,
    resolvedSchema: resolvedMatch.resolvedSchema,
    schemaPrefix: resolvedMatch.schemaPrefix,
    quotedTable,
    searchOrder,
  };
}
