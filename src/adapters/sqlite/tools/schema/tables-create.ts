/**
 * Create Table Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { idempotent } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  CreateTableSchema,
  CreateTableValidationSchema,
  CreateTableCodeModeValidationSchema,
  CreateTableOutputSchema,
} from "../../schemas/schema.js";
import {
  isSpatialiteSystemTable,
  resolveExplicitSchema,
  getDatabaseSchemas,
  databaseNotFoundError,
  dottedNameSuggestion,
  parseAndValidateTableRef,
} from "./system-filters.js";
import {
  buildColumnDefinitions,
  buildTableConstraints,
  type CreateTableInput,
} from "./tables-create-helpers.js";

async function resolveCreateTableExplicitSchema(
  adapter: SqliteAdapter,
  initialInput: CreateTableInput,
  isCodeMode: boolean,
): Promise<{ input: CreateTableInput; explicitSchema: string | undefined }> {
  const initialSchema = initialInput.schema;
  if (initialSchema === undefined) {
    return { input: initialInput, explicitSchema: undefined };
  }
  let input = initialInput;
  let explicitSchema: string;
  try {
    explicitSchema = await resolveExplicitSchema(adapter, initialSchema);
  } catch (err: unknown) {
    const rawSchemaTrimmed = unquoteIdentifier(initialSchema.trim()).trim();
    if (
      !isCodeMode ||
      (!(err instanceof ResourceNotFoundError) &&
        !(err instanceof ValidationError && rawSchemaTrimmed !== "")) ||
      parseTableReference(input.table).schema !== undefined
    ) {
      throw err;
    }
    try {
      const swappedSchema = await resolveExplicitSchema(adapter, input.table);
      explicitSchema = swappedSchema;
      input = { ...input, schema: swappedSchema, table: initialSchema };
    } catch {
      throw err;
    }
  }
  if (input.temporary && explicitSchema.toLowerCase() !== "temp") {
    throw new ValidationError(
      `Conflicting schema definitions: cannot specify temporary: true with schema '${input.schema ?? initialSchema}'`,
    );
  }
  return { input, explicitSchema };
}

async function resolveUnattachedCreateTableSchema(
  adapter: SqliteAdapter,
  parsed: { schema?: string; table: string },
  rawUnquotedTable: string,
): Promise<{ schema?: string; table: string }> {
  const parsedSchema = parsed.schema ?? "";
  let knownSchemas: string[];
  try {
    knownSchemas = await getDatabaseSchemas(adapter);
  } catch {
    knownSchemas = ["main", "temp"];
  }
  const matchedDb = knownSchemas.find(
    (n) => n.toLowerCase() === parsedSchema.toLowerCase(),
  );
  if (matchedDb !== undefined) {
    return { schema: matchedDb, table: parsed.table };
  }
  try {
    const mainCheck = await adapter.executeQuery(
      "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE",
      [rawUnquotedTable],
    );
    if ((mainCheck.rows?.length ?? 0) > 0) {
      return { table: rawUnquotedTable };
    }
  } catch {
    // ignore
  }
  throw databaseNotFoundError(
    parsedSchema,
    dottedNameSuggestion(parsedSchema, parsed.table),
  );
}

async function resolveCreateTableParsedTarget(
  adapter: SqliteAdapter,
  input: CreateTableInput,
  explicitSchema: string | undefined,
  initialParsed: { schema?: string; table: string },
  rawUnquotedTable: string,
): Promise<{ parsed: { schema?: string; table: string }; safeTable: string }> {
  let parsed = initialParsed;
  if (explicitSchema !== undefined) {
    if (
      parsed.schema !== undefined &&
      parsed.schema.toLowerCase() !== explicitSchema.toLowerCase()
    ) {
      const schemas = await getDatabaseSchemas(adapter);
      if (schemas.some((s) => s.toLowerCase() === parsed.schema?.toLowerCase())) {
        throw new ValidationError(
          `Conflicting schema definitions: '${input.schema}' vs '${parsed.schema}'`,
        );
      }
      parsed = { schema: explicitSchema, table: rawUnquotedTable };
    } else {
      parsed = { schema: explicitSchema, table: parsed.table };
    }
  } else if (input.temporary) {
    if (parsed.schema !== undefined && parsed.schema.toLowerCase() !== "temp") {
      const schemas = await getDatabaseSchemas(adapter);
      if (schemas.some((s) => s.toLowerCase() === parsed.schema?.toLowerCase())) {
        throw new ValidationError(
          `Conflicting schema definitions: cannot specify temporary: true with schema '${parsed.schema}'`,
        );
      }
      parsed = { schema: "temp", table: rawUnquotedTable };
    } else {
      parsed = { schema: "temp", table: parsed.table };
    }
  } else if (parsed.schema && parsed.schema.toLowerCase() !== "main") {
    parsed = await resolveUnattachedCreateTableSchema(adapter, parsed, rawUnquotedTable);
  }

  if (
    parsed.table.toLowerCase().startsWith("sqlite_") ||
    unquoteIdentifier(parseTableReference(parsed.table).table)
      .trim()
      .toLowerCase()
      .startsWith("sqlite_")
  ) {
    throw new ValidationError(
      `Invalid table name '${input.table}': Table names starting with 'sqlite_' are reserved for internal use`,
    );
  }

  const safeTable = parsed.schema
    ? `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.table)}`
    : quoteSingleIdentifier(parsed.table);
  return { parsed, safeTable };
}

async function checkCreateTableExistingConflict(
  adapter: SqliteAdapter,
  parsed: { schema?: string; table: string },
  ifNotExists: boolean,
): Promise<boolean> {
  const targetSchemaLower = parsed.schema?.toLowerCase() ?? "main";
  const targetMaster =
    targetSchemaLower === "temp"
      ? "sqlite_temp_master"
      : targetSchemaLower === "main"
        ? "sqlite_master"
        : `${quoteSingleIdentifier(parsed.schema ?? "main")}.sqlite_master`;
  try {
    const existsResult = await adapter.executeQuery(
      `SELECT type FROM ${targetMaster} WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE`,
      [parsed.table],
    );
    const existingType = existsResult.rows?.[0]?.["type"];
    if (existingType === "view") {
      throw new ResourceNotFoundError(
        `view "${parsed.table}" already exists`,
        "VIEW_ALREADY_EXISTS",
        {
          suggestion:
            "View already exists. Use replace: true or drop the existing view first.",
          resourceType: "view",
          resourceName: parsed.table,
        },
      );
    }
    return existingType === "table" && ifNotExists;
  } catch (err: unknown) {
    if (err instanceof ResourceNotFoundError) throw err;
    return false;
  }
}

async function buildCreateTableDdl(
  adapter: SqliteAdapter,
  input: CreateTableInput,
  parsed: { schema?: string; table: string },
  safeTable: string,
): Promise<string> {
  const { columnDefs, seenColNamesLower, hasColumnPrimaryKey } =
    await buildColumnDefinitions(adapter, input);
  let tableConstraints: string[];
  try {
    tableConstraints = await buildTableConstraints(
      adapter,
      input,
      parsed,
      seenColNamesLower,
      hasColumnPrimaryKey,
    );
  } catch (error: unknown) {
    throw error instanceof ValidationError || error instanceof ResourceNotFoundError
      ? error
      : new ValidationError(error instanceof Error ? error.message : String(error));
  }

  const allDefs = [...columnDefs, ...tableConstraints];
  const ifNotExists = input.ifNotExists ? "IF NOT EXISTS " : "";
  const tableOptions: string[] = [];
  if (input.withoutRowid) tableOptions.push("WITHOUT ROWID");
  if (input.strict) tableOptions.push("STRICT");
  const optionsSuffix = tableOptions.length > 0 ? ` ${tableOptions.join(", ")}` : "";
  return `CREATE TABLE ${ifNotExists}${safeTable} (\n  ${allDefs.join(",\n  ")}\n)${optionsSuffix}`;
}

async function handleCreateTable(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: CreateTableInput;
  try {
    // [INVARIANT] Gate Code Mode container/alias/swapping heuristics behind
    // context.isCodeMode === true so direct MCP calls validate literally.
    input = isCodeMode
      ? CreateTableCodeModeValidationSchema.parse(params)
      : CreateTableValidationSchema.parse(params);
  } catch (error: unknown) {
    return { ...formatHandlerError(error), sql: "" };
  }

  let parsed: { schema?: string; table: string };
  let safeTable: string;
  let tableExisted: boolean;
  try {
    const schemaResolved = await resolveCreateTableExplicitSchema(adapter, input, isCodeMode);
    input = schemaResolved.input;

    let initialParsed: { schema?: string; table: string };
    let rawUnquotedTable: string;
    try {
      ({ parsed: initialParsed, rawUnquotedTable } = parseAndValidateTableRef(input.table));
    } catch (err: unknown) {
      const truncatedTable =
        input.table.length > 50 ? input.table.substring(0, 50) + "..." : input.table;
      throw new ValidationError(
        `Invalid table name '${truncatedTable}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    ({ parsed, safeTable } = await resolveCreateTableParsedTarget(
      adapter,
      input,
      schemaResolved.explicitSchema,
      initialParsed,
      rawUnquotedTable,
    ));

    if (isSpatialiteSystemTable(parsed.table)) {
      throw new ValidationError(
        `Cannot create system table '${input.table}'`,
        "SYSTEM_TABLE_PROTECTED",
      );
    }

    tableExisted = await checkCreateTableExistingConflict(
      adapter,
      parsed,
      input.ifNotExists,
    );
  } catch (err: unknown) {
    return { ...formatHandlerError(err), sql: "" };
  }

  let sql = "";
  try {
    sql = await buildCreateTableDdl(adapter, input, parsed, safeTable);
    await adapter.executeQuery(sql);
    return {
      success: true,
      message: tableExisted
        ? `Table '${input.table}' already exists (no changes made)`
        : `Table '${input.table}' created successfully`,
      sql,
    };
  } catch (error: unknown) {
    return { ...formatHandlerError(error), sql };
  }
}

/**
 * Create a new table
 */
export function createCreateTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_create_table",
    description:
      "Create a new table in the database with specified columns and constraints. Idempotent if ifNotExists is set to true.",
    group: "schema",
    inputSchema: CreateTableSchema,
    outputSchema: CreateTableOutputSchema,
    requiredScopes: ["write"],
    annotations: idempotent("Create Table"),
    handler: (params: unknown, context: RequestContext) =>
      handleCreateTable(adapter, params, context),
  };
}
