/**
 * Drop Table Resolution & Cleanup Helpers
 *
 * Extracted from tables-drop.ts to keep files under 500 lines and functions
 * concise with shallow nesting.
 */

import { logger } from "../../../../utils/logger/index.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
} from "../../../../utils/index.js";
import {
  ValidationError,
  suggestTableName,
} from "../../../../utils/errors/index.js";
import {
  resolveExplicitSchema,
  getDatabaseSchemas,
  databaseNotFoundError,
  isEntirelyQuotedIdentifier,
  resolveSwappedSchemaTableInput,
} from "./system-filters.js";

export interface DropTableInputShape {
  table: string;
  schema?: string | undefined;
  ifExists: boolean;
}

export async function checkDropObjectTypeInSchema(
  adapter: SqliteAdapter,
  schemaName: string,
  tblName: string,
): Promise<"table" | "view" | null> {
  const master =
    schemaName.toLowerCase() === "temp"
      ? "sqlite_temp_master"
      : schemaName.toLowerCase() === "main"
        ? "sqlite_master"
        : `${quoteSingleIdentifier(schemaName)}.sqlite_master`;
  try {
    const res = await adapter.executeQuery(
      `SELECT type FROM ${master} WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE`,
      [tblName],
    );
    const firstType = res.rows?.[0]?.["type"];
    if (firstType === "table" || firstType === "view") {
      return firstType;
    }
    return null;
  } catch {
    return null;
  }
}

async function findFirstMatchingSchemaObject(
  adapter: SqliteAdapter,
  searchOrder: readonly string[],
  tableName: string,
): Promise<{ schema: string; type: "table" | "view" } | undefined> {
  return searchOrder.reduce<
    Promise<{ schema: string; type: "table" | "view" } | undefined>
  >(async (accPromise, s) => {
    const existing = await accPromise;
    if (existing !== undefined) return existing;
    const foundType = await checkDropObjectTypeInSchema(adapter, s, tableName);
    return foundType !== null ? { schema: s, type: foundType } : undefined;
  }, Promise.resolve(undefined));
}

async function resolveDropWithMatchingParsedSchema(
  adapter: SqliteAdapter,
  explicitSchema: string,
  parsedTable: string,
  rawUnquotedTable: string,
): Promise<{
  parsed: { schema?: string; table: string };
  objectType: "table" | "view" | null;
}> {
  const typeInSchema = await checkDropObjectTypeInSchema(
    adapter,
    explicitSchema,
    parsedTable,
  );
  if (typeInSchema !== null) {
    return {
      parsed: { schema: explicitSchema, table: parsedTable },
      objectType: typeInSchema,
    };
  }
  const literalType = await checkDropObjectTypeInSchema(
    adapter,
    explicitSchema,
    rawUnquotedTable,
  );
  return {
    parsed: {
      schema: explicitSchema,
      table: literalType !== null ? rawUnquotedTable : parsedTable,
    },
    objectType: literalType,
  };
}

async function resolveDropQuotedInnerSchema(
  adapter: SqliteAdapter,
  tableInput: string,
  rawUnquotedTable: string,
  explicitSchema: string,
  schemaArg: string,
  parsed: { schema?: string; table: string },
  objectType: "table" | "view" | null,
): Promise<{
  parsed: { schema?: string; table: string };
  objectType: "table" | "view" | null;
}> {
  if (objectType !== null || !isEntirelyQuotedIdentifier(tableInput.trim())) {
    return { parsed, objectType };
  }
  const innerParsed = parseTableReference(rawUnquotedTable);
  if (
    innerParsed.schema === undefined ||
    innerParsed.schema.trim() === "" ||
    innerParsed.table.trim() === ""
  ) {
    return { parsed, objectType };
  }
  if (innerParsed.schema.toLowerCase() === explicitSchema.toLowerCase()) {
    return {
      parsed: { schema: explicitSchema, table: innerParsed.table },
      objectType: await checkDropObjectTypeInSchema(
        adapter,
        explicitSchema,
        innerParsed.table,
      ),
    };
  }
  const schemas = await getDatabaseSchemas(adapter);
  if (schemas.some((s) => s.toLowerCase() === innerParsed.schema?.toLowerCase())) {
    throw new ValidationError(
      `Conflicting schema definitions: '${schemaArg}' vs '${innerParsed.schema}'`,
    );
  }
  return { parsed, objectType };
}

async function resolveDropWithExplicitSchema(
  adapter: SqliteAdapter,
  input: DropTableInputShape,
  initialParsed: { schema?: string; table: string },
  initialRawUnquoted: string,
  isCodeMode: boolean,
): Promise<{
  input: DropTableInputShape;
  parsed: { schema?: string; table: string };
  objectType: "table" | "view" | null;
}> {
  let parsed = initialParsed;
  let rawUnquotedTable = initialRawUnquoted;
  let schemaArg: string;
  if (isCodeMode) {
    ({ input, schemaArg, parsed, rawUnquotedTable } =
      await resolveSwappedSchemaTableInput(
        adapter,
        input,
        parsed,
        rawUnquotedTable,
        async (s, t) => (await checkDropObjectTypeInSchema(adapter, s, t)) !== null,
      ));
  } else {
    schemaArg = input.schema ?? "";
  }

  const explicitSchema = await resolveExplicitSchema(adapter, schemaArg);
  if (parsed.schema !== undefined) {
    if (parsed.schema.toLowerCase() !== explicitSchema.toLowerCase()) {
      const literalType = await checkDropObjectTypeInSchema(
        adapter,
        explicitSchema,
        rawUnquotedTable,
      );
      if (literalType === null) {
        const schemas = await getDatabaseSchemas(adapter);
        if (schemas.some((s) => s.toLowerCase() === parsed.schema?.toLowerCase())) {
          throw new ValidationError(
            `Conflicting schema definitions: '${schemaArg}' vs '${parsed.schema}'`,
          );
        }
      }
      return {
        input,
        parsed: { schema: explicitSchema, table: rawUnquotedTable },
        objectType: literalType,
      };
    }

    const matched = await resolveDropWithMatchingParsedSchema(
      adapter,
      explicitSchema,
      parsed.table,
      rawUnquotedTable,
    );
    return { input, ...matched };
  }

  parsed = { schema: explicitSchema, table: parsed.table };
  const initialType = await checkDropObjectTypeInSchema(
    adapter,
    explicitSchema,
    parsed.table,
  );
  const finalTarget = await resolveDropQuotedInnerSchema(
    adapter,
    input.table,
    rawUnquotedTable,
    explicitSchema,
    schemaArg,
    parsed,
    initialType,
  );
  return { input, ...finalTarget };
}

async function resolveDropQuotedInnerWithoutSchema(
  adapter: SqliteAdapter,
  tableInput: string,
  initialParsed: { schema?: string; table: string },
  rawUnquotedTable: string,
  schemas: string[],
): Promise<{
  parsed: { schema?: string; table: string };
  objectType: "table" | "view" | null;
}> {
  if (!isEntirelyQuotedIdentifier(tableInput.trim())) {
    return { parsed: initialParsed, objectType: null };
  }
  const innerParsed = parseTableReference(rawUnquotedTable);
  if (
    innerParsed.schema === undefined ||
    innerParsed.schema.trim() === "" ||
    innerParsed.table.trim() === ""
  ) {
    return { parsed: initialParsed, objectType: null };
  }
  const matchedInnerSchema = schemas.find(
    (s) => s.toLowerCase() === innerParsed.schema?.toLowerCase(),
  );
  if (matchedInnerSchema === undefined) {
    return { parsed: initialParsed, objectType: null };
  }
  const innerType = await checkDropObjectTypeInSchema(
    adapter,
    matchedInnerSchema,
    innerParsed.table,
  );
  return {
    parsed: { schema: matchedInnerSchema, table: innerParsed.table },
    objectType: innerType,
  };
}

async function resolveDropWithoutExplicitSchema(
  adapter: SqliteAdapter,
  tableInput: string,
  initialParsed: { schema?: string; table: string },
  rawUnquotedTable: string,
): Promise<{
  parsed: { schema?: string; table: string };
  objectType: "table" | "view" | null;
}> {
  let schemas = ["main", "temp"];
  try {
    schemas = await getDatabaseSchemas(adapter);
  } catch {
    // Fallback to main and temp
  }
  const searchOrder = [
    "temp",
    "main",
    ...schemas.filter(
      (s) => s.toLowerCase() !== "temp" && s.toLowerCase() !== "main",
    ),
  ];

  if (initialParsed.schema !== undefined) {
    const dottedPrefix = initialParsed.schema;
    const matchedSchema = schemas.find(
      (s) => s.toLowerCase() === dottedPrefix.toLowerCase(),
    );
    const qualifiedType =
      matchedSchema !== undefined
        ? await checkDropObjectTypeInSchema(adapter, matchedSchema, initialParsed.table)
        : null;
    if (matchedSchema !== undefined && qualifiedType !== null) {
      return {
        parsed: { schema: matchedSchema, table: initialParsed.table },
        objectType: qualifiedType,
      };
    }

    const literalMatch = await findFirstMatchingSchemaObject(
      adapter,
      searchOrder,
      rawUnquotedTable,
    );
    if (literalMatch !== undefined) {
      return {
        parsed: { schema: literalMatch.schema, table: rawUnquotedTable },
        objectType: literalMatch.type,
      };
    }
    if (matchedSchema === undefined) {
      throw databaseNotFoundError(dottedPrefix);
    }
    return { parsed: initialParsed, objectType: null };
  }

  // [INVARIANT] Unqualified target checks temp first (SQLite namespace order),
  // stopping at any matching table OR view so a temp view never falls through
  // to destructively drop a shadowed main table of the same name.
  const directMatch = await findFirstMatchingSchemaObject(
    adapter,
    searchOrder,
    initialParsed.table,
  );
  if (directMatch !== undefined) {
    return {
      parsed: { schema: directMatch.schema, table: initialParsed.table },
      objectType: directMatch.type,
    };
  }

  return resolveDropQuotedInnerWithoutSchema(
    adapter,
    tableInput,
    initialParsed,
    rawUnquotedTable,
    schemas,
  );
}

export async function resolveDropTableTarget(
  adapter: SqliteAdapter,
  input: DropTableInputShape,
  parsed: { schema?: string; table: string },
  rawUnquotedTable: string,
  isCodeMode: boolean,
): Promise<{
  input: DropTableInputShape;
  parsed: { schema?: string; table: string };
  objectType: "table" | "view" | null;
}> {
  if (input.schema !== undefined) {
    return resolveDropWithExplicitSchema(
      adapter,
      input,
      parsed,
      rawUnquotedTable,
      isCodeMode,
    );
  }
  const res = await resolveDropWithoutExplicitSchema(
    adapter,
    input.table,
    parsed,
    rawUnquotedTable,
  );
  return { input, ...res };
}

export async function buildDropTableMissingSuggestion(
  adapter: SqliteAdapter,
  parsed: { schema?: string; table: string },
  baseTableName: string,
): Promise<string | undefined> {
  const candidateNames: string[] = [];
  if (
    parsed.schema === undefined ||
    parsed.schema === "" ||
    parsed.schema.toLowerCase() === "main"
  ) {
    const allTables = await adapter.listTables();
    for (const t of allTables) {
      if (t.type === "table") candidateNames.push(t.name);
    }
  }
  if (parsed.schema?.toLowerCase() !== "main") {
    const targetSchema =
      parsed.schema !== undefined && parsed.schema !== "" ? parsed.schema : "temp";
    try {
      const masterTbl =
        targetSchema.toLowerCase() === "temp"
          ? "sqlite_temp_master"
          : `${quoteSingleIdentifier(targetSchema)}.sqlite_master`;
      const schemaRows = await adapter.executeReadQuery(
        `SELECT name FROM ${masterTbl} WHERE type = 'table'`,
      );
      for (const row of schemaRows.rows ?? []) {
        if (typeof row["name"] === "string") candidateNames.push(row["name"]);
      }
    } catch {
      // ignore
    }
  }
  return suggestTableName(baseTableName, candidateNames);
}

export async function cleanupOrphanedFtsTriggers(
  adapter: SqliteAdapter,
  parsed: { schema?: string; table: string },
  baseTableName: string,
  displayTable: string,
): Promise<void> {
  const triggerNames = [
    `${baseTableName}_ai`,
    `${baseTableName}_ad`,
    `${baseTableName}_au`,
  ];

  try {
    const triggerMaster =
      parsed.schema?.toLowerCase() === "temp"
        ? "sqlite_temp_master"
        : parsed.schema && parsed.schema.toLowerCase() !== "main"
          ? `${quoteSingleIdentifier(parsed.schema)}.sqlite_master`
          : "sqlite_master";
    const triggerQuery = `SELECT name, sql FROM ${triggerMaster} WHERE type='trigger' AND (name = ? COLLATE NOCASE OR name = ? COLLATE NOCASE OR name = ? COLLATE NOCASE)`;
    const triggersResult = await adapter.executeQuery(triggerQuery, [...triggerNames]);

    const singleQuoted = quoteSingleIdentifier(baseTableName);
    const backticked = `\`${baseTableName.replace(/`/g, "``")}\``;
    const bracketed = `[${baseTableName.replace(/]/g, "]]")}]`;
    const sqlLiteral = `'${baseTableName.replace(/'/g, "''")}'`;
    const escapedBase = baseTableName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const dmlTargetRegex = new RegExp(
      `\\b(?:INTO|FROM|UPDATE)\\s+(?:(?:[a-zA-Z0-9_]+|"[^"]*"|\`[^\`]*\`|\\[[^\\]]*\\])\\s*\\.\\s*)?${escapedBase}\\b`,
      "i",
    );

    const dropsToRun: string[] = [];
    for (const row of triggersResult.rows ?? []) {
      const rawSql = row["sql"];
      const sql = typeof rawSql === "string" ? rawSql : "";
      const triggerName = row["name"];
      if (typeof triggerName !== "string") continue;

      const bodySql = /\bBEGIN\b([\s\S]*)$/i.exec(sql)?.[1] ?? "";
      const bodyUpper = bodySql.toUpperCase();
      if (
        bodyUpper.includes(singleQuoted.toUpperCase()) ||
        bodyUpper.includes(backticked.toUpperCase()) ||
        bodyUpper.includes(bracketed.toUpperCase()) ||
        bodyUpper.includes(sqlLiteral.toUpperCase()) ||
        dmlTargetRegex.test(bodySql)
      ) {
        dropsToRun.push(
          parsed.schema
            ? `DROP TRIGGER IF EXISTS ${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(triggerName)}`
            : `DROP TRIGGER IF EXISTS ${quoteSingleIdentifier(triggerName)}`,
        );
      }
    }

    await dropsToRun.reduce<Promise<void>>(async (prev, dropSql) => {
      await prev;
      await adapter.executeQuery(dropSql);
    }, Promise.resolve());
  } catch (err) {
    logger.warning(`Failed to clean up FTS triggers for ${displayTable}`, {
      code: "FTS_CLEANUP_FAILED",
      error: err instanceof Error ? err : new Error(String(err)),
    });
  }
}
