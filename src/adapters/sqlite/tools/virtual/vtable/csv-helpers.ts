/**
 * CSV Virtual Table Creation Helpers
 *
 * Extracted identifier parsing, schema/table disambiguation, and DDL
 * verification helpers for `sqlite_create_csv_table`.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  InvalidIdentifierError,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
  parseTableReference,
} from "../../../../../utils/index.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import type { CreateCsvTableInput } from "../../../schemas/virtual.js";

export interface ParsedCsvTableInputs {
  parsed: { schema: string | undefined; table: string };
  rawUnquotedTable: string;
  parsedUnquoted: { schema: string; table: string } | undefined;
  requestedSchema: string | undefined;
  isQuotedSchema: boolean;
}

export interface ResolvedCsvTarget {
  targetSchema: string | undefined;
  actualTableName: string;
  displayTable: string;
}

function isOuterQuoted(str: string): boolean {
  return (
    (str.startsWith('"') && str.endsWith('"')) ||
    (str.startsWith("'") && str.endsWith("'")) ||
    (str.startsWith("`") && str.endsWith("`")) ||
    (str.startsWith("[") && str.endsWith("]"))
  );
}

function parseCsvSchemaParam(
  schema: string | undefined,
  isCodeMode: boolean,
): { requestedSchema: string | undefined; isQuotedSchema: boolean } {
  if (schema === undefined) {
    return { requestedSchema: undefined, isQuotedSchema: false };
  }
  const rawSchema = schema.trim();
  const isQuotedSchema = isOuterQuoted(rawSchema);
  const allowLeadingDotSwap =
    isCodeMode &&
    !isQuotedSchema &&
    rawSchema.startsWith(".") &&
    rawSchema !== "." &&
    !rawSchema.endsWith(".");
  if (
    !isQuotedSchema &&
    !allowLeadingDotSwap &&
    (rawSchema.startsWith(".") || rawSchema.endsWith("."))
  ) {
    throw new InvalidIdentifierError(
      schema,
      "Schema name cannot start or end with a dot",
    );
  }
  if (!isCodeMode && !isQuotedSchema && rawSchema.includes(".")) {
    throw new InvalidIdentifierError(
      schema,
      "Schema name cannot contain unquoted dots",
    );
  }
  const requestedSchema = unquoteIdentifier(rawSchema).trim();
  if (requestedSchema === "") {
    throw new InvalidIdentifierError(
      schema,
      "Schema name must be a non-empty string",
    );
  }
  quoteSingleIdentifier(requestedSchema);
  return { requestedSchema, isQuotedSchema };
}

export function parseCsvTableInputs(
  tableName: string,
  schema: string | undefined,
  isCodeMode: boolean,
): ParsedCsvTableInputs {
  const rawName = tableName.trim();
  if (rawName === "" || rawName === "." || rawName.endsWith(".")) {
    throw new InvalidIdentifierError(
      tableName,
      "Identifier must be a non-empty string",
    );
  }

  const parsedRaw = parseTableReference(rawName);
  const parsed = {
    schema:
      parsedRaw.schema !== undefined
        ? unquoteIdentifier(parsedRaw.schema.trim())
        : undefined,
    table: unquoteIdentifier(parsedRaw.table.trim()),
  };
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
    if (/\.\s*(""|''|``|\[\])$/.test(rawName) || parsed.table.trim() === "") {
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

  const hasQuotedQualifiedFallback =
    isCodeMode &&
    isOuterQuoted(rawName) &&
    parsedRaw.schema === undefined &&
    rawUnquotedTable.includes(".");
  const parsedUnquotedRaw = hasQuotedQualifiedFallback
    ? parseTableReference(rawUnquotedTable)
    : undefined;
  const parsedUnquoted =
    parsedUnquotedRaw?.schema !== undefined
      ? {
          schema: unquoteIdentifier(parsedUnquotedRaw.schema.trim()),
          table: unquoteIdentifier(parsedUnquotedRaw.table.trim()),
        }
      : undefined;

  const { requestedSchema, isQuotedSchema } = parseCsvSchemaParam(
    schema,
    isCodeMode,
  );
  return {
    parsed,
    rawUnquotedTable,
    parsedUnquoted,
    requestedSchema,
    isQuotedSchema,
  };
}

export async function fetchCsvAttachedDbNames(
  adapter: SqliteAdapter,
): Promise<string[]> {
  const extractNames = (
    res: { rows?: Record<string, unknown>[] } | undefined,
  ): string[] =>
    res?.rows
      ? res.rows
          .map((row: Record<string, unknown>) =>
            typeof row["name"] === "string" ? row["name"] : "",
          )
          .filter(Boolean)
      : [];
  const readDbs = await adapter.executeReadQuery("PRAGMA database_list");
  let writeDbNames: string[] = [];
  try {
    const writeDbs = await adapter.executeWriteQuery("PRAGMA database_list");
    writeDbNames = extractNames(writeDbs);
  } catch {
    // Fallback if executeWriteQuery is not mocked for PRAGMA database_list
  }
  return Array.from(
    new Set(["main", "temp", ...extractNames(readDbs), ...writeDbNames]),
  );
}

function resolveCsvMissingRequestedSchema(
  currentSchema: string,
  input: CreateCsvTableInput,
  parsedInputs: ParsedCsvTableInputs,
  dbNames: readonly string[],
  isCodeMode: boolean,
): ResolvedCsvTarget {
  const hasAttachedSchema = (candidate: string | undefined): boolean =>
    candidate !== undefined &&
    candidate !== "" &&
    dbNames.some((n) => n.toLowerCase() === candidate.toLowerCase());

  const { parsed, rawUnquotedTable, isQuotedSchema } = parsedInputs;
  const swappedDb =
    isCodeMode && parsed.schema === undefined
      ? dbNames.find((n) => n.toLowerCase() === rawUnquotedTable.toLowerCase())
      : undefined;

  if (swappedDb !== undefined) {
    const swappedParsed = parseTableReference(currentSchema);
    if (
      swappedParsed.schema !== undefined &&
      swappedParsed.schema !== "" &&
      swappedParsed.schema.toLowerCase() !== swappedDb.toLowerCase() &&
      hasAttachedSchema(swappedParsed.schema)
    ) {
      throw new ValidationError(
        `Conflicting schema definitions: '${swappedDb}' vs '${swappedParsed.schema}'`,
        "VALIDATION_ERROR",
      );
    }
    const actualTableName =
      swappedParsed.schema?.toLowerCase() === swappedDb.toLowerCase()
        ? unquoteIdentifier(swappedParsed.table.trim())
        : currentSchema;
    quoteSingleIdentifier(actualTableName);
    return {
      targetSchema: swappedDb,
      actualTableName,
      displayTable: `${swappedDb}.${actualTableName}`,
    };
  }

  if (
    !isQuotedSchema &&
    (currentSchema.startsWith(".") || currentSchema.endsWith("."))
  ) {
    throw new InvalidIdentifierError(
      input.schema ?? currentSchema,
      "Schema name cannot start or end with a dot",
    );
  }
  if (!isQuotedSchema && currentSchema.includes(".")) {
    throw new InvalidIdentifierError(
      input.schema ?? currentSchema,
      "Schema name cannot contain unquoted dots",
    );
  }
  throw new ResourceNotFoundError(
    `Database schema '${currentSchema}' not found`,
    "DATABASE_NOT_FOUND",
    {
      resourceType: "database",
      resourceName: currentSchema,
      suggestion:
        "Verify the attached database schema name via PRAGMA database_list, or use 'main' or 'temp'.",
    },
  );
}

function resolveCsvMatchedRequestedSchema(
  requestedSchema: string,
  matchedDb: string,
  input: CreateCsvTableInput,
  parsedInputs: ParsedCsvTableInputs,
  hasAttachedSchema: (candidate: string | undefined) => boolean,
): ResolvedCsvTarget {
  const { parsed, rawUnquotedTable, parsedUnquoted } = parsedInputs;
  const embeddedQual =
    parsed.schema !== undefined && parsed.schema !== ""
      ? { schema: parsed.schema, table: parsed.table }
      : parsedUnquoted !== undefined &&
          parsedUnquoted.schema !== "" &&
          parsedUnquoted.table.trim() !== ""
        ? parsedUnquoted
        : undefined;
  let actualTableName = rawUnquotedTable;
  let displayTable = `${requestedSchema}.${input.tableName}`;
  if (embeddedQual !== undefined) {
    if (embeddedQual.schema.toLowerCase() === requestedSchema.toLowerCase()) {
      actualTableName = embeddedQual.table;
      displayTable = `${requestedSchema}.${embeddedQual.table}`;
    } else if (hasAttachedSchema(embeddedQual.schema)) {
      throw new ValidationError(
        `Conflicting schema definitions: '${requestedSchema}' vs '${embeddedQual.schema}'`,
        "VALIDATION_ERROR",
      );
    }
  }
  quoteSingleIdentifier(actualTableName);
  return { targetSchema: matchedDb, actualTableName, displayTable };
}

export function resolveCsvTargetSchemaAndTable(
  input: CreateCsvTableInput,
  parsedInputs: ParsedCsvTableInputs,
  dbNames: readonly string[],
  isCodeMode: boolean,
): ResolvedCsvTarget {
  const { parsed, rawUnquotedTable, parsedUnquoted, requestedSchema } =
    parsedInputs;
  const hasAttachedSchema = (candidate: string | undefined): boolean =>
    candidate !== undefined &&
    candidate !== "" &&
    dbNames.some((n) => n.toLowerCase() === candidate.toLowerCase());

  if (requestedSchema !== undefined) {
    const matchedDb = dbNames.find(
      (n) => n.toLowerCase() === requestedSchema.toLowerCase(),
    );
    if (!matchedDb) {
      return resolveCsvMissingRequestedSchema(
        requestedSchema,
        input,
        parsedInputs,
        dbNames,
        isCodeMode,
      );
    }
    return resolveCsvMatchedRequestedSchema(
      requestedSchema,
      matchedDb,
      input,
      parsedInputs,
      hasAttachedSchema,
    );
  }

  if (parsed.schema !== undefined) {
    const matchedDb =
      parsed.schema !== ""
        ? dbNames.find((n) => n.toLowerCase() === parsed.schema?.toLowerCase())
        : undefined;
    const actualTableName =
      matchedDb !== undefined ? parsed.table : rawUnquotedTable;
    quoteSingleIdentifier(actualTableName);
    return {
      targetSchema: matchedDb,
      actualTableName,
      displayTable: input.tableName,
    };
  }

  if (
    parsedUnquoted !== undefined &&
    parsedUnquoted.schema !== "" &&
    parsedUnquoted.table.trim() !== ""
  ) {
    const matchedDb = dbNames.find(
      (n) => n.toLowerCase() === parsedUnquoted.schema.toLowerCase(),
    );
    if (matchedDb !== undefined) {
      quoteSingleIdentifier(parsedUnquoted.table);
      return {
        targetSchema: matchedDb,
        actualTableName: parsedUnquoted.table,
        displayTable: `${matchedDb}.${parsedUnquoted.table}`,
      };
    }
  }

  quoteSingleIdentifier(parsed.table);
  return {
    targetSchema: undefined,
    actualTableName: parsed.table,
    displayTable: input.tableName,
  };
}

export async function createAndVerifyCsvTable(
  adapter: SqliteAdapter,
  target: ResolvedCsvTarget,
  input: CreateCsvTableInput,
): Promise<{ sql: string; columns: string[] }> {
  const safeTableName = target.targetSchema
    ? `${quoteSingleIdentifier(target.targetSchema)}.${quoteSingleIdentifier(target.actualTableName)}`
    : quoteSingleIdentifier(target.actualTableName);

  const options: string[] = [
    `filename="${input.filePath.replace(/"/g, '""')}"`,
    input.header ? "header=yes" : "header=no",
  ];
  if (input.delimiter !== ",") {
    options.push(`delimiter="${input.delimiter.replace(/"/g, '""')}"`);
  }

  const sql = `CREATE VIRTUAL TABLE ${safeTableName} USING csv(${options.join(", ")})`;
  try {
    await adapter.executeWriteQuery(sql);
  } catch (error: unknown) {
    if (
      error instanceof Error &&
      error.message.includes("vtable constructor failed")
    ) {
      throw new ValidationError(
        "Virtual table construction failed. The CSV file is likely completely empty, has duplicate column headers, or is severely malformed.",
        "VTABLE_CREATION_FAILED",
        {
          cause: error,
          suggestion:
            "Verify the CSV file is non-empty, has unique column headers (or set header: false), and uses valid CSV formatting.",
        },
      );
    }
    throw error;
  }

  const effectiveSchema = target.targetSchema ?? "main";
  const qualifiedTableName = `${quoteSingleIdentifier(effectiveSchema)}.${quoteSingleIdentifier(target.actualTableName)}`;
  try {
    const pragmaSql = `PRAGMA ${quoteSingleIdentifier(effectiveSchema)}.table_info(${quoteSingleIdentifier(target.actualTableName)})`;
    const readColResult = await adapter.executeReadQuery(pragmaSql);
    const colResult =
      readColResult?.rows !== undefined &&
      readColResult.rows.length > 0 &&
      "cid" in (readColResult.rows[0] ?? {})
        ? readColResult
        : await adapter.executeWriteQuery(pragmaSql);
    const columns = (colResult.rows ?? []).map((row) =>
      typeof row["name"] === "string" ? row["name"] : "",
    );
    await adapter.executeWriteQuery(
      `SELECT * FROM ${qualifiedTableName} LIMIT 100`,
    );
    return { sql, columns };
  } catch (error: unknown) {
    try {
      await adapter.executeWriteQuery(
        `DROP TABLE IF EXISTS ${qualifiedTableName}`,
      );
    } catch {
      /* ignore cleanup failure */
    }
    if (
      error instanceof Error &&
      (error.message.includes("SQL logic error") ||
        error.message.includes("CSV error") ||
        error.message.includes("invalid UTF8"))
    ) {
      throw new ValidationError(
        "Failed to parse CSV file: the file may be malformed or use an inconsistent number of columns.",
        "CSV_PARSE_FAILED",
        {
          cause: error,
          suggestion:
            "Ensure all rows match the header column count, quotes are balanced, and the delimiter matches the file.",
        },
      );
    }
    throw error;
  }
}
