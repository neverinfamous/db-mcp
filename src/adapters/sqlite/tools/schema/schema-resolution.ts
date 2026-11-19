import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import { validateTableExists } from "../column-validation.js";
import {
  isEntirelyQuotedIdentifier,
  validateTargetIdentifier,
} from "./system-filters.js";

export interface ReadAdapter {
  executeReadQuery: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows?: Record<string, unknown>[] }>;
}

export async function getDatabaseSchemas(adapter: ReadAdapter): Promise<string[]> {
  const dbsResult = await adapter.executeReadQuery("pragma database_list");
  const schemas = (dbsResult.rows ?? []).map((row) =>
    typeof row["name"] === "string" ? row["name"] : "",
  ).filter((s) => s !== "");
  if (!schemas.some((s) => s.toLowerCase() === "temp")) {
    schemas.push("temp");
  }
  return schemas;
}

export async function resolveScopedTableRef(
  adapter: SqliteAdapter,
  rawTableInput: string,
  explicitSchema?: string | null,
  isCodeMode = true,
): Promise<{ schema: string; table: string; tableRefToValidate: string }> {
  const trimmedTableInput = rawTableInput.trim();
  const parsedTable = parseTableReference(trimmedTableInput);
  const rawUnquoted = unquoteIdentifier(trimmedTableInput);
  const entirelyQuoted = isEntirelyQuotedIdentifier(trimmedTableInput);

  if (explicitSchema !== undefined && explicitSchema !== null) {
    const literalQualifiedRef = `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(rawUnquoted)}`;

    if (!entirelyQuoted && parsedTable.schema !== undefined && parsedTable.schema !== "") {
      if (parsedTable.schema.toLowerCase() !== explicitSchema.toLowerCase()) {
        try {
          const literalResolved = await validateTableExists(adapter, literalQualifiedRef, isCodeMode);
          if (literalResolved.schema.toLowerCase() === explicitSchema.toLowerCase()) {
            return { schema: literalResolved.schema, table: literalResolved.table, tableRefToValidate: literalQualifiedRef };
          }
        } catch (err: unknown) {
          if (!(err instanceof ResourceNotFoundError)) throw err;
        }
        const schemas = await getDatabaseSchemas(adapter);
        if (schemas.some((s) => s.toLowerCase() === parsedTable.schema?.toLowerCase())) {
          throw new ValidationError(
            `Schema mismatch: table schema '${parsedTable.schema}' does not match schema '${explicitSchema}'`,
          );
        }
      } else {
        const schemaQualifiedRef = `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(parsedTable.table)}`;
        try {
          const resolved = await validateTableExists(adapter, schemaQualifiedRef, isCodeMode);
          if (resolved.schema.toLowerCase() === explicitSchema.toLowerCase()) {
            return { schema: resolved.schema, table: resolved.table, tableRefToValidate: rawTableInput };
          }
        } catch (err: unknown) {
          if (!(err instanceof ResourceNotFoundError)) throw err;
        }
      }
    }

    try {
      const resolved = await validateTableExists(adapter, literalQualifiedRef, isCodeMode);
      if (resolved.schema.toLowerCase() === explicitSchema.toLowerCase()) {
        return { schema: resolved.schema, table: resolved.table, tableRefToValidate: literalQualifiedRef };
      }
    } catch (err: unknown) {
      if (!(err instanceof ResourceNotFoundError)) throw err;
    }

    if (entirelyQuoted) {
      const parsedUnquoted = parseTableReference(rawUnquoted);
      if (
        parsedUnquoted.schema !== undefined &&
        parsedUnquoted.schema !== "" &&
        parsedUnquoted.table.trim() !== ""
      ) {
        if (parsedUnquoted.schema.toLowerCase() === explicitSchema.toLowerCase()) {
          const schemaQualifiedRef = `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(parsedUnquoted.table)}`;
          try {
            const resolved = await validateTableExists(adapter, schemaQualifiedRef, isCodeMode);
            if (resolved.schema.toLowerCase() === explicitSchema.toLowerCase()) {
              return { schema: resolved.schema, table: resolved.table, tableRefToValidate: schemaQualifiedRef };
            }
          } catch (err: unknown) {
            if (!(err instanceof ResourceNotFoundError)) throw err;
          }
        } else {
          const schemas = await getDatabaseSchemas(adapter);
          if (schemas.some((s) => s.toLowerCase() === parsedUnquoted.schema?.toLowerCase())) {
            throw new ValidationError(
              `Schema mismatch: table schema '${parsedUnquoted.schema}' does not match schema '${explicitSchema}'`,
            );
          }
        }
      }
    }

    throw new ResourceNotFoundError(`Table '${rawTableInput}' does not exist`, "TABLE_NOT_FOUND", {
      suggestion: "Table not found. Run sqlite_list_tables to see available tables.",
      resourceType: "table",
      resourceName: rawTableInput,
    });
  }

  try {
    const resolved = await validateTableExists(adapter, rawTableInput, isCodeMode);
    return { schema: resolved.schema, table: resolved.table, tableRefToValidate: rawTableInput };
  } catch (err: unknown) {
    if (!(err instanceof ResourceNotFoundError)) throw err;
    if (
      !entirelyQuoted &&
      parsedTable.schema !== undefined &&
      parsedTable.schema !== ""
    ) {
      const schemas = await getDatabaseSchemas(adapter);
      if (
        !schemas.some(
          (s) => s.toLowerCase() === parsedTable.schema?.toLowerCase(),
        )
      ) {
        throw databaseNotFoundError(
          parsedTable.schema,
          dottedNameSuggestion(parsedTable.schema, parsedTable.table),
        );
      }
      throw err;
    }
    if (!entirelyQuoted) throw err;
    const parsedUnquoted = parseTableReference(rawUnquoted);
    if (
      parsedUnquoted.schema !== undefined &&
      parsedUnquoted.schema !== "" &&
      parsedUnquoted.table.trim() !== ""
    ) {
      const schemas = await getDatabaseSchemas(adapter);
      const matchedSchema = schemas.find(
        (s) => s.toLowerCase() === parsedUnquoted.schema?.toLowerCase(),
      );
      if (matchedSchema !== undefined) {
        const schemaQualifiedRef = `${quoteSingleIdentifier(matchedSchema)}.${quoteSingleIdentifier(parsedUnquoted.table)}`;
        const resolved = await validateTableExists(adapter, schemaQualifiedRef, isCodeMode);
        if (resolved.schema.toLowerCase() === matchedSchema.toLowerCase()) {
          return {
            schema: resolved.schema,
            table: resolved.table,
            tableRefToValidate: schemaQualifiedRef,
          };
        }
      }
    }
    throw err;
  }
}

export async function loadIndexTableMetadata(
  adapter: ReadAdapter,
  targetSchema: string,
  actualTableName: string,
  rawTableInput: string,
  indexSchema: string | undefined,
): Promise<{ tableColumnsLower: Set<string>; fullIndexPrefix: string }> {
  const tableColumnsLower = new Set<string>();
  try {
    const escapedTable = actualTableName.replace(/"/g, '""');
    const colInfo = await adapter.executeReadQuery(
      `PRAGMA ${quoteSingleIdentifier(targetSchema)}.table_xinfo("${escapedTable}")`,
    );
    for (const row of colInfo.rows ?? []) {
      const colName = typeof row["name"] === "string" ? row["name"] : "";
      if (colName !== "") {
        tableColumnsLower.add(colName.toLowerCase());
      }
    }
  } catch {
    // Fallback if table_xinfo is unavailable
  }

  const parsedTableInput = parseTableReference(rawTableInput);
  let qualifyMainSchema =
    parsedTableInput.schema?.toLowerCase() === "main" ||
    indexSchema?.toLowerCase() === "main";
  if (!qualifyMainSchema && targetSchema.toLowerCase() === "main") {
    try {
      const tempShadow = await adapter.executeReadQuery(
        "SELECT 1 FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE",
        [actualTableName],
      );
      if ((tempShadow.rows?.length ?? 0) > 0) {
        qualifyMainSchema = true;
      }
    } catch {
      // ignore
    }
  }

  const fullIndexPrefix =
    targetSchema.toLowerCase() !== "main" || qualifyMainSchema
      ? `${quoteSingleIdentifier(targetSchema)}.`
      : "";

  return { tableColumnsLower, fullIndexPrefix };
}

export async function resolveExplicitSchema(
  adapter: ReadAdapter,
  rawSchemaInput: string,
): Promise<string> {
  try {
    validateTargetIdentifier(rawSchemaInput, "Schema");
  } catch (err: unknown) {
    const errorMsg =
      err instanceof Error
        ? err.message
        : `Invalid schema name '${rawSchemaInput}': must be a non-empty string without null bytes`;
    throw new ValidationError(errorMsg);
  }
  const rawSchema = unquoteIdentifier(rawSchemaInput.trim()).trim();
  const schemas = await getDatabaseSchemas(adapter);
  const matched = schemas.find(
    (s) => s.toLowerCase() === rawSchema.toLowerCase(),
  );
  if (matched === undefined) {
    throw databaseNotFoundError(rawSchema);
  }
  return matched;
}

/**
 * Canonical "unknown schema / database alias" error shared by all schema tools.
 * Every tool reports an unattached schema as `DATABASE_NOT_FOUND`.
 */
export function databaseNotFoundError(
  rawSchema: string,
  suggestion = "Database alias not found. Check if the database was attached or if the alias is correct (run sqlite_pragma_database_list).",
): ResourceNotFoundError {
  return new ResourceNotFoundError(
    `Database '${rawSchema}' not found`,
    "DATABASE_NOT_FOUND",
    {
      suggestion,
      resourceType: "database",
      resourceName: rawSchema,
    },
  );
}

/**
 * Suggestion used when an UNQUOTED `prefix.name` target names a schema that is
 * not attached. Literal dotted identifiers must be quoted explicitly.
 */
export function dottedNameSuggestion(
  prefix: string,
  name: string,
  objectType = "table",
): string {
  const literal = `${prefix}.${name}`.replace(/"/g, '""');
  const article = /^[aeiou]/i.test(objectType) ? "an" : "a";
  return `'${prefix}' is not an attached database (see sqlite_pragma_database_list). To create ${article} ${objectType} whose name literally contains a dot, quote it: '"${literal}"'.`;
}

export function parseAndValidateTableRef(rawTable: string): {
  parsed: { schema?: string; table: string };
  rawUnquotedTable: string;
} {
  const trimmedInputTable = rawTable.trim();
  const entirelyQuoted = isEntirelyQuotedIdentifier(trimmedInputTable);
  const rawUnquotedTable = unquoteIdentifier(trimmedInputTable);
  if (rawUnquotedTable.trim() === "") {
    throw new Error("Identifier cannot be empty or whitespace");
  }
  quoteSingleIdentifier(rawUnquotedTable);
  quoteIdentifier(trimmedInputTable);

  let parsed = parseTableReference(trimmedInputTable);
  if (!entirelyQuoted) {
    if (parsed.schema !== undefined) {
      parsed = {
        schema: unquoteIdentifier(parsed.schema.trim()),
        table: unquoteIdentifier(parsed.table.trim()),
      };
    } else {
      parsed = {
        table: unquoteIdentifier(parsed.table.trim()),
      };
    }
  }
  if (parsed.schema?.trim() === "") {
    if (
      parsed.schema === "" &&
      trimmedInputTable.startsWith(".") &&
      rawUnquotedTable.slice(1).trim() !== "" &&
      (entirelyQuoted ||
        (!/^[.\s]+$/.test(rawUnquotedTable) &&
          !rawUnquotedTable.endsWith(".") &&
          !rawUnquotedTable.includes("..")))
    ) {
      parsed = { table: rawUnquotedTable };
    } else {
      throw new Error("Schema or table name cannot be empty");
    }
  } else if (
    parsed.schema !== undefined &&
    !entirelyQuoted &&
    /^[.\s]+$/.test(parsed.schema)
  ) {
    throw new Error("Schema or table name cannot be empty");
  }
  const dotIdx =
    parsed.schema !== undefined ? trimmedInputTable.indexOf(".") : -1;
  const tablePartQuoted =
    dotIdx >= 0 &&
    isEntirelyQuotedIdentifier(trimmedInputTable.slice(dotIdx + 1).trim());
  if (
    parsed.table.trim() === "" ||
    (!entirelyQuoted &&
      !tablePartQuoted &&
      (/^[.\s]+$/.test(parsed.table) ||
        (parsed.schema !== undefined && parsed.table.startsWith(".")) ||
        parsed.table.endsWith(".") ||
        parsed.table.includes("..")))
  ) {
    throw new Error("Table name cannot be empty or whitespace");
  }
  return { parsed, rawUnquotedTable };
}

export async function resolveSwappedSchemaTableInput<
  T extends { table: string; schema?: string | undefined },
>(
  adapter: ReadAdapter,
  input: T,
  parsed: { schema?: string; table: string },
  rawUnquotedTable: string,
  checkExists: (schemaName: string, tblName: string) => Promise<boolean>,
): Promise<{
  input: T;
  schemaArg: string;
  parsed: { schema?: string; table: string };
  rawUnquotedTable: string;
}> {
  const schemaArg = input.schema ?? "";
  try {
    const schemas = await getDatabaseSchemas(adapter);
    const rawSchemaInput = unquoteIdentifier(schemaArg.trim()).trim();
    const isSchemaValid = schemas.some(
      (s) => s.toLowerCase() === rawSchemaInput.toLowerCase(),
    );
    if (!isSchemaValid && parsed.schema === undefined && rawSchemaInput !== "") {
      const tableAsSchema = schemas.find(
        (s) => s.toLowerCase() === rawUnquotedTable.trim().toLowerCase(),
      );
      if (
        tableAsSchema !== undefined &&
        ((await checkExists(tableAsSchema, rawSchemaInput)) ||
          (!(await checkExists("main", rawUnquotedTable)) &&
            !(await checkExists("temp", rawUnquotedTable))))
      ) {
        const swappedValidated = parseAndValidateTableRef(schemaArg);
        return {
          input: { ...input, table: schemaArg, schema: tableAsSchema },
          schemaArg: tableAsSchema,
          parsed: swappedValidated.parsed,
          rawUnquotedTable: swappedValidated.rawUnquotedTable,
        };
      }
      if (tableAsSchema === undefined) {
        const schemaIsKnownTable =
          (await checkExists("main", rawSchemaInput)) ||
          (await checkExists("temp", rawSchemaInput));
        const tableIsKnownTable =
          (await checkExists("main", rawUnquotedTable)) ||
          (await checkExists("temp", rawUnquotedTable));
        if (schemaIsKnownTable && !tableIsKnownTable) {
          const swappedValidated = parseAndValidateTableRef(schemaArg);
          const swappedSchema = input.table;
          return {
            input: { ...input, table: schemaArg, schema: swappedSchema },
            schemaArg: swappedSchema,
            parsed: swappedValidated.parsed,
            rawUnquotedTable: swappedValidated.rawUnquotedTable,
          };
        }
      }
    }
  } catch {
    // Fall through to resolveExplicitSchema validation
  }
  return { input, schemaArg, parsed, rawUnquotedTable };
}

export async function validateExistingIndexTarget(
  adapter: ReadAdapter,
  targetSchema: string,
  actualTableName: string,
  tableColumnsLower: Set<string>,
  formattedColumns: { sql: string; exprSql: string; columnName?: string }[],
  condition: string,
): Promise<void> {
  if (tableColumnsLower.size > 0) {
    for (const item of formattedColumns) {
      if (
        item.columnName !== undefined &&
        !tableColumnsLower.has(item.columnName.toLowerCase())
      ) {
        throw new ResourceNotFoundError(
          `Column '${item.columnName}' not found in table '${actualTableName}'`,
          "COLUMN_NOT_FOUND",
          {
            suggestion:
              "Column not found. Use sqlite_describe_table to see available columns.",
            resourceType: "column",
            resourceName: item.columnName,
          },
        );
      }
    }
  }
  if (
    condition !== "" ||
    formattedColumns.some(
      (c) => c.columnName === undefined || /\bCOLLATE\b/i.test(c.sql),
    )
  ) {
    const colSqlList = formattedColumns.map((c) => c.sql).join(", ");
    const probeSql = `EXPLAIN CREATE INDEX ${quoteSingleIdentifier(targetSchema)}."__mcp_idx_probe__" ON ${quoteSingleIdentifier(actualTableName)} (${colSqlList})${condition}`;
    await adapter.executeReadQuery(probeSql);
  }
}
