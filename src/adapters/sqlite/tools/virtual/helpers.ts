/**
 * Virtual Table Helpers
 *
 * Shared utilities for virtual table tools.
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

const isOuterQuoted = (s: string): boolean =>
  (s.startsWith('"') && s.endsWith('"')) ||
  (s.startsWith("'") && s.endsWith("'")) ||
  (s.startsWith("`") && s.endsWith("`")) ||
  (s.startsWith("[") && s.endsWith("]"));

const findDbName = (dbNames: string[], lowerSchema: string): string | undefined =>
  dbNames.find((n) => n.toLowerCase() === lowerSchema) ??
  (lowerSchema === "main" || lowerSchema === "temp" ? lowerSchema : undefined);

const queryMasterByName = (
  adapter: SqliteAdapter,
  prefix: string,
  name: string,
): Promise<{ rows?: Record<string, unknown>[] }> =>
  adapter.executeReadQuery(
    `SELECT name, sql, type FROM ${prefix}sqlite_master WHERE type IN ('table', 'view') AND name COLLATE NOCASE = ?`,
    [name],
  );

/**
 * Resolve a virtual table reference across main, temp, and attached schemas,
 * supporting explicit schema parameters and fallback for unquoted dotted table names.
 */
export async function lookupVirtualTable(
  adapter: SqliteAdapter,
  input: { tableName: string; schema?: string | undefined },
): Promise<VirtualTableLookupResult> {
  const rawName = input.tableName.trim();
  if (rawName === "" || rawName === "." || rawName.endsWith(".")) {
    throw new InvalidIdentifierError(
      input.tableName,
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
        input.tableName,
        "Schema name must be a non-empty string",
      );
    }
    if (parsed.table.trim() === "") {
      throw new InvalidIdentifierError(
        input.tableName,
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
      input.tableName,
      "Identifier must be a non-empty string",
    );
  }
  quoteSingleIdentifier(rawUnquotedTable);
  quoteIdentifier(rawName);

  const isTargetQuoted = isOuterQuoted(rawName);
  const parsedUnquotedRaw =
    isTargetQuoted && rawUnquotedTable.includes(".")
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
    parsedUnquoted?.schema !== undefined &&
    parsedUnquoted.schema !== "" &&
    parsedUnquoted.table !== "";

  let explicitSchema: string | undefined;
  let isQuotedExplicitSchema = false;
  let hasLeadingUnquotedDotSchema = false;
  if (input.schema !== undefined) {
    const trimmedSchema = input.schema.trim();
    isQuotedExplicitSchema = isOuterQuoted(trimmedSchema);
    if (
      !isQuotedExplicitSchema &&
      (trimmedSchema === "." || trimmedSchema.endsWith("."))
    ) {
      throw new InvalidIdentifierError(
        input.schema,
        "Schema name cannot start or end with an unquoted dot",
      );
    }
    if (!isQuotedExplicitSchema && trimmedSchema.startsWith(".")) {
      hasLeadingUnquotedDotSchema = true;
    }
    explicitSchema = unquoteIdentifier(trimmedSchema).trim();
    if (explicitSchema === "") {
      throw new InvalidIdentifierError(
        input.schema,
        "Schema name must be a non-empty string",
      );
    }
    quoteSingleIdentifier(explicitSchema);
  }

  let schemaPart = explicitSchema ?? parsed.schema ?? "";
  let actualTableName =
    explicitSchema !== undefined || parsed.schema === ""
      ? rawUnquotedTable
      : parsed.table;

  const hasMatchingSchemaPrefix =
    explicitSchema !== undefined &&
    parsed.schema !== undefined &&
    parsed.schema !== "" &&
    parsed.schema.toLowerCase() === explicitSchema.toLowerCase();

  let displayTable =
    explicitSchema !== undefined
      ? hasMatchingSchemaPrefix
        ? `${explicitSchema}.${parsed.table}`
        : `${explicitSchema}.${input.tableName}`
      : input.tableName;

  const dbsResult = await adapter.executeReadQuery("PRAGMA database_list");
  const dbNames = dbsResult.rows
    ? dbsResult.rows.map((row: Record<string, unknown>) =>
        rowString(row, "name"),
      )
    : [];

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

  let sqlResult: { rows?: Record<string, unknown>[] } = { rows: [] };
  let foundSchema = "";
  let schemaNotFound = false;

  if (explicitSchema !== undefined) {
    let lowerSchema = schemaPart.toLowerCase();
    let matchedDbName = hasLeadingUnquotedDotSchema
      ? undefined
      : findDbName(dbNames, lowerSchema);
    let swappedParsedFallbackTable: string | undefined;
    // Support swapped positional (schema, tableName) when tableName is an attached database name
    if (!matchedDbName && parsed.schema === undefined) {
      const swappedDb = findDbName(dbNames, rawUnquotedTable.toLowerCase());
      if (swappedDb) {
        matchedDbName = swappedDb;
        schemaPart = swappedDb;
        lowerSchema = swappedDb.toLowerCase();
        const rawSchemaInput =
          input.schema !== undefined ? input.schema.trim() : explicitSchema;
        const swappedParsedRaw = parseTableReference(rawSchemaInput);
        const swappedParsed =
          swappedParsedRaw.schema !== undefined
            ? swappedParsedRaw
            : isQuotedExplicitSchema && explicitSchema.includes(".")
              ? parseTableReference(explicitSchema)
              : swappedParsedRaw;
        const swappedParsedSchema =
          swappedParsed.schema !== undefined
            ? unquoteIdentifier(swappedParsed.schema.trim())
            : undefined;
        actualTableName = explicitSchema;
        if (swappedParsedSchema?.toLowerCase() === lowerSchema) {
          swappedParsedFallbackTable = unquoteIdentifier(
            swappedParsed.table.trim(),
          );
          displayTable = `${swappedDb}.${swappedParsedFallbackTable}`;
        } else {
          displayTable = `${swappedDb}.${actualTableName}`;
        }
      }
    }
    if (!matchedDbName) {
      if (hasLeadingUnquotedDotSchema) {
        throw new InvalidIdentifierError(
          input.schema ?? explicitSchema,
          "Schema name cannot start or end with an unquoted dot",
        );
      }
      if (!isQuotedExplicitSchema && explicitSchema.includes(".")) {
        throw new InvalidIdentifierError(
          input.schema ?? explicitSchema,
          "Schema name cannot contain unquoted dots",
        );
      }
      if (!rawName.includes(".")) {
        for (const s of defaultSchemas) {
          const p = quoteSingleIdentifier(s) + ".";
          const checkSwapped = await queryMasterByName(adapter, p, explicitSchema);
          if (checkSwapped.rows && checkSwapped.rows.length > 0) {
            const checkOrig = await queryMasterByName(adapter, p, rawUnquotedTable);
            if (!checkOrig.rows || checkOrig.rows.length === 0) {
              schemaPart = rawUnquotedTable;
              actualTableName = explicitSchema;
              displayTable = `${rawUnquotedTable}.${explicitSchema}`;
              break;
            }
          }
        }
      }
      schemaNotFound = true;
    } else {
      const prefix = quoteSingleIdentifier(matchedDbName) + ".";
      sqlResult = await queryMasterByName(adapter, prefix, actualTableName);
      if (sqlResult.rows && sqlResult.rows.length > 0) {
        foundSchema = matchedDbName;
      } else if (
        swappedParsedFallbackTable !== undefined ||
        parsed.schema?.toLowerCase() === lowerSchema
      ) {
        const fallbackTable = swappedParsedFallbackTable ?? parsed.table;
        sqlResult = await queryMasterByName(adapter, prefix, fallbackTable);
        actualTableName = fallbackTable;
        if (sqlResult.rows && sqlResult.rows.length > 0) {
          foundSchema = matchedDbName;
        }
      } else if (
        hasQuotedQualifiedFallback &&
        parsedUnquoted?.schema?.toLowerCase() === lowerSchema
      ) {
        quoteSingleIdentifier(parsedUnquoted.table);
        quoteSingleIdentifier(parsedUnquoted.schema);
        sqlResult = await queryMasterByName(adapter, prefix, parsedUnquoted.table);
        actualTableName = parsedUnquoted.table;
        displayTable = `${matchedDbName}.${parsedUnquoted.table}`;
        if (sqlResult.rows && sqlResult.rows.length > 0) {
          foundSchema = matchedDbName;
        }
      }
    }
  } else {
    if (schemaPart) {
      const matchedDbName = findDbName(dbNames, schemaPart.toLowerCase());
      if (matchedDbName) {
        const prefix = quoteSingleIdentifier(matchedDbName) + ".";
        sqlResult = await queryMasterByName(adapter, prefix, actualTableName);
        if (sqlResult.rows && sqlResult.rows.length > 0) {
          foundSchema = matchedDbName;
        }
      }
    }

    // Fallback: if not found via schema.table split (or no schema prefix was present),
    // search defaultSchemas for the literal unquoted table name (handles dotted table names like "dot.test")
    if (!sqlResult.rows || sqlResult.rows.length === 0) {
      const fallbackTableName = schemaPart ? rawUnquotedTable : actualTableName;
      let firstNonVirtualRows: Record<string, unknown>[] | undefined;
      let firstNonVirtualSchema = "";
      for (const schema of defaultSchemas) {
        const prefix = quoteSingleIdentifier(schema) + ".";
        const candidateResult = await queryMasterByName(
          adapter,
          prefix,
          fallbackTableName,
        );
        if (candidateResult.rows && candidateResult.rows.length > 0) {
          const firstRow = candidateResult.rows[0];
          const candidateSql = firstRow ? rowString(firstRow, "sql") : "";
          const candidateIsVtable = /^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(
            stripSqlComments(candidateSql),
          );
          if (candidateIsVtable) {
            sqlResult = candidateResult;
            foundSchema = schema;
            actualTableName = fallbackTableName;
            break;
          }
          if (!firstNonVirtualRows) {
            firstNonVirtualRows = candidateResult.rows;
            firstNonVirtualSchema = schema;
          }
        }
      }
      if (
        (!sqlResult.rows || sqlResult.rows.length === 0) &&
        firstNonVirtualRows
      ) {
        sqlResult = { rows: firstNonVirtualRows };
        foundSchema = firstNonVirtualSchema;
        actualTableName = fallbackTableName;
      }
    }

    // Fallback for outer-quoted schema-qualified names (e.g. '"main.test_articles_fts"')
    if (
      (!sqlResult.rows || sqlResult.rows.length === 0) &&
      hasQuotedQualifiedFallback &&
      parsedUnquoted?.schema !== undefined
    ) {
      const matchedDbName = findDbName(
        dbNames,
        parsedUnquoted.schema.toLowerCase(),
      );
      if (matchedDbName) {
        quoteSingleIdentifier(parsedUnquoted.table);
        quoteSingleIdentifier(parsedUnquoted.schema);
        const prefix = quoteSingleIdentifier(matchedDbName) + ".";
        sqlResult = await queryMasterByName(adapter, prefix, parsedUnquoted.table);
        schemaPart = matchedDbName;
        actualTableName = parsedUnquoted.table;
        displayTable = `${matchedDbName}.${parsedUnquoted.table}`;
        if (sqlResult.rows && sqlResult.rows.length > 0) {
          foundSchema = matchedDbName;
        }
      }
    }
  }

  let schemaName = schemaPart ? schemaPart + "." : "";
  let safeSchemaPrefix = schemaPart
    ? quoteSingleIdentifier(schemaPart) + "."
    : "";

  if (foundSchema) {
    schemaPart = foundSchema;
    safeSchemaPrefix = quoteSingleIdentifier(foundSchema) + ".";
    schemaName = foundSchema + ".";
  }

  return {
    displayTable,
    schemaPart,
    safeSchemaPrefix,
    schemaName,
    actualTableName,
    foundSchema,
    schemaNotFound,
    matchedRow: sqlResult.rows?.[0],
  };
}

/**
 * Extract the module name from a comment-stripped CREATE VIRTUAL TABLE statement.
 * Handles quoted/bracketed table names, embedded USING keywords inside identifiers,
 * and special identifier characters (e.g., $, Unicode).
 */
export function extractVirtualTableModule(cleanedSql: string): string {
  let inString = false;
  let stringChar = "";
  let inBrackets = false;

  const tokens: { text: string; start: number }[] = [];
  let currentToken = "";

  for (let i = 0; i < cleanedSql.length; i++) {
    const c = cleanedSql[i] ?? "";
    if (!inString && !inBrackets) {
      if (c === "'" || c === '"' || c === "`") {
        if (currentToken.length > 0) {
          tokens.push({ text: currentToken, start: i - currentToken.length });
          currentToken = "";
        }
        inString = true;
        stringChar = c;
        currentToken += c;
      } else if (c === "[") {
        if (currentToken.length > 0) {
          tokens.push({ text: currentToken, start: i - currentToken.length });
          currentToken = "";
        }
        inBrackets = true;
        currentToken += c;
      } else if (/\s/.test(c)) {
        if (currentToken.length > 0) {
          tokens.push({ text: currentToken, start: i - currentToken.length });
          currentToken = "";
        }
      } else if (c === "(" || c === ")" || c === "," || c === "." || c === ";") {
        if (currentToken.length > 0) {
          tokens.push({ text: currentToken, start: i - currentToken.length });
          currentToken = "";
        }
        tokens.push({ text: c, start: i });
      } else {
        currentToken += c;
      }
    } else if (inString) {
      currentToken += c;
      if (c === stringChar) {
        if (i + 1 < cleanedSql.length && cleanedSql[i + 1] === stringChar) {
          currentToken += stringChar;
          i++; // Skip escaped quote
        } else {
          inString = false;
          tokens.push({
            text: currentToken,
            start: i - currentToken.length + 1,
          });
          currentToken = "";
        }
      }
    } else if (inBrackets) {
      currentToken += c;
      if (c === "]") {
        inBrackets = false;
        tokens.push({
          text: currentToken,
          start: i - currentToken.length + 1,
        });
        currentToken = "";
      }
    }
  }
  if (currentToken.length > 0) {
    tokens.push({
      text: currentToken,
      start: cleanedSql.length - currentToken.length,
    });
  }

  // Find the USING token. We look for the LAST 'USING' before the first '('
  // In CREATE VIRTUAL TABLE, arguments come after '('
  let usingIdx = -1;
  const parenIdx = tokens.findIndex((t) => t.text === "(");
  const limit = parenIdx !== -1 ? parenIdx : tokens.length;

  for (let i = 0; i < limit; i++) {
    if (tokens[i]?.text.toUpperCase() === "USING") {
      usingIdx = i;
    }
  }

  if (usingIdx !== -1 && usingIdx + 1 < tokens.length) {
    const rawModule = tokens[usingIdx + 1]?.text ?? "";
    if (rawModule !== "" && rawModule !== "(" && rawModule !== ";") {
      return unquoteIdentifier(rawModule);
    }
  }

  return "unknown";
}
