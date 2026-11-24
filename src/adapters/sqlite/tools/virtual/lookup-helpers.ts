/**
 * Virtual Table Lookup Helpers
 *
 * Extracted identifier parsing and multi-schema catalog probing helpers
 * for `lookupVirtualTable`.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  InvalidIdentifierError,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
  parseTableReference,
} from "../../../../utils/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { stripSqlComments } from "../../../sqlite-helpers.js";

export interface ParsedLookupTableRef {
  parsed: { schema?: string | undefined; table: string };
  rawUnquotedTable: string;
  parsedUnquoted: { schema: string; table: string } | undefined;
  hasQuotedQualifiedFallback: boolean;
}

export interface ParsedLookupSchemaRef {
  explicitSchema: string | undefined;
  isQuotedExplicitSchema: boolean;
  hasLeadingUnquotedDotSchema: boolean;
}

const isOuterQuoted = (s: string): boolean =>
  (s.startsWith('"') && s.endsWith('"')) ||
  (s.startsWith("'") && s.endsWith("'")) ||
  (s.startsWith("`") && s.endsWith("`")) ||
  (s.startsWith("[") && s.endsWith("]"));

export const findDbName = (
  dbNames: string[],
  lowerSchema: string,
): string | undefined =>
  dbNames.find((n) => n.toLowerCase() === lowerSchema) ??
  (lowerSchema === "main" || lowerSchema === "temp" ? lowerSchema : undefined);

export const queryMasterByName = (
  adapter: SqliteAdapter,
  prefix: string,
  name: string,
): Promise<{ rows?: Record<string, unknown>[] }> =>
  adapter.executeReadQuery(
    `SELECT name, sql, type FROM ${prefix}sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
    [name],
  );

export function parseVirtualLookupTableRef(
  tableName: string,
  isCodeMode: boolean,
): ParsedLookupTableRef {
  const rawName = tableName.trim();
  if (rawName === "" || rawName === "." || rawName.endsWith(".")) {
    throw new InvalidIdentifierError(
      tableName,
      "Identifier must be a non-empty string",
    );
  }

  const parsedRaw = parseTableReference(rawName);
  const parsed =
    parsedRaw.schema !== undefined
      ? {
          schema: unquoteIdentifier(parsedRaw.schema.trim()),
          table: unquoteIdentifier(parsedRaw.table.trim()),
        }
      : parsedRaw;
  if (parsed.schema !== undefined) {
    if (
      /^(""|''|``|\[\])\s*\./.test(rawName) ||
      (parsedRaw.schema !== "" && parsed.schema.trim() === "")
    ) {
      throw new InvalidIdentifierError(
        tableName,
        "Schema name must be a non-empty string",
      );
    }
    if (parsed.table.trim() === "") {
      throw new InvalidIdentifierError(
        tableName,
        "Table name must be a non-empty string",
      );
    }
    quoteSingleIdentifier(parsed.table);
    if (parsed.schema !== "") {
      quoteSingleIdentifier(parsed.schema);
    }
  }

  const rawUnquotedTable = unquoteIdentifier(rawName);
  if (rawUnquotedTable.trim() === "") {
    throw new InvalidIdentifierError(
      tableName,
      "Identifier must be a non-empty string",
    );
  }
  quoteSingleIdentifier(rawUnquotedTable);
  quoteIdentifier(rawName);

  const parsedUnquotedRaw =
    isCodeMode && isOuterQuoted(rawName) && rawUnquotedTable.includes(".")
      ? parseTableReference(rawUnquotedTable)
      : undefined;
  const parsedUnquoted =
    parsedUnquotedRaw?.schema !== undefined
      ? {
          schema: unquoteIdentifier(parsedUnquotedRaw.schema.trim()),
          table: unquoteIdentifier(parsedUnquotedRaw.table.trim()),
        }
      : undefined;
  const hasQuotedQualifiedFallback =
    isCodeMode &&
    parsedUnquoted?.schema !== undefined &&
    parsedUnquoted.schema !== "" &&
    parsedUnquoted.table !== "";

  return {
    parsed,
    rawUnquotedTable,
    parsedUnquoted,
    hasQuotedQualifiedFallback,
  };
}

export function parseVirtualLookupSchemaRef(
  schema: string | undefined,
  isCodeMode: boolean,
): ParsedLookupSchemaRef {
  if (schema === undefined) {
    return {
      explicitSchema: undefined,
      isQuotedExplicitSchema: false,
      hasLeadingUnquotedDotSchema: false,
    };
  }
  const trimmedSchema = schema.trim();
  const isQuotedExplicitSchema = isOuterQuoted(trimmedSchema);
  if (
    !isQuotedExplicitSchema &&
    (trimmedSchema === "." || trimmedSchema.endsWith("."))
  ) {
    throw new InvalidIdentifierError(
      schema,
      "Schema name cannot start or end with an unquoted dot",
    );
  }
  let hasLeadingUnquotedDotSchema = false;
  if (!isQuotedExplicitSchema && trimmedSchema.startsWith(".")) {
    if (!isCodeMode) {
      throw new InvalidIdentifierError(
        schema,
        "Schema name cannot start or end with an unquoted dot",
      );
    }
    hasLeadingUnquotedDotSchema = true;
  }
  if (!isCodeMode && !isQuotedExplicitSchema && trimmedSchema.includes(".")) {
    throw new InvalidIdentifierError(
      schema,
      "Schema name cannot contain unquoted dots",
    );
  }
  const explicitSchema = unquoteIdentifier(trimmedSchema).trim();
  if (explicitSchema === "") {
    throw new InvalidIdentifierError(
      schema,
      "Schema name must be a non-empty string",
    );
  }
  quoteSingleIdentifier(explicitSchema);
  return {
    explicitSchema,
    isQuotedExplicitSchema,
    hasLeadingUnquotedDotSchema,
  };
}

export async function findSwappedExplicitVirtualTable(
  adapter: SqliteAdapter,
  defaultSchemas: readonly string[],
  explicitSchema: string,
  rawUnquotedTable: string,
): Promise<boolean> {
  return defaultSchemas.reduce<Promise<boolean>>(async (accPromise, s) => {
    const matched = await accPromise;
    if (matched) return true;
    const p = quoteSingleIdentifier(s) + ".";
    const checkSwapped = await queryMasterByName(adapter, p, explicitSchema);
    if (!checkSwapped.rows || checkSwapped.rows.length === 0) {
      return false;
    }
    const checkOrig = await queryMasterByName(adapter, p, rawUnquotedTable);
    return !checkOrig.rows || checkOrig.rows.length === 0;
  }, Promise.resolve(false));
}

export async function searchDefaultSchemasForVirtualTable(
  adapter: SqliteAdapter,
  defaultSchemas: readonly string[],
  fallbackTableName: string,
): Promise<{
  sqlResult: { rows?: Record<string, unknown>[] };
  foundSchema: string;
  matchedTableName?: string;
}> {
  interface FallbackAcc {
    foundVtable?: { rows: Record<string, unknown>[]; schema: string };
    firstNonVirtual?: { rows: Record<string, unknown>[]; schema: string };
  }
  const acc = await defaultSchemas.reduce<Promise<FallbackAcc>>(
    async (accPromise, schema) => {
      const state = await accPromise;
      if (state.foundVtable !== undefined) return state;
      const prefix = quoteSingleIdentifier(schema) + ".";
      const candidateResult = await queryMasterByName(
        adapter,
        prefix,
        fallbackTableName,
      );
      if (!candidateResult.rows || candidateResult.rows.length === 0) {
        return state;
      }
      const firstRow = candidateResult.rows[0];
      const candidateSql = firstRow ? rowString(firstRow, "sql") : "";
      const candidateIsVtable = /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(
        stripSqlComments(candidateSql),
      );
      if (candidateIsVtable) {
        return {
          ...state,
          foundVtable: { rows: candidateResult.rows, schema },
        };
      }
      if (state.firstNonVirtual === undefined) {
        return {
          ...state,
          firstNonVirtual: { rows: candidateResult.rows, schema },
        };
      }
      return state;
    },
    Promise.resolve({}),
  );

  if (acc.foundVtable !== undefined) {
    return {
      sqlResult: { rows: acc.foundVtable.rows },
      foundSchema: acc.foundVtable.schema,
      matchedTableName: fallbackTableName,
    };
  }
  if (acc.firstNonVirtual !== undefined) {
    return {
      sqlResult: { rows: acc.firstNonVirtual.rows },
      foundSchema: acc.firstNonVirtual.schema,
      matchedTableName: fallbackTableName,
    };
  }
  return { sqlResult: { rows: [] }, foundSchema: "" };
}
