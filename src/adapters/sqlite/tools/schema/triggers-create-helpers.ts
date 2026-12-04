/**
 * Create Trigger Helpers
 *
 * Extracted from triggers-create.ts to keep files under 500 lines and functions
 * concise with shallow nesting.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import { quoteIdentifier, quoteSingleIdentifier, parseTableReference } from "../../../../utils/index.js";
import {
  collectShadowTablesInSchema,
  isEntirelyQuotedIdentifier,
  isSpatialiteSystemTable,
  isSpatialiteSystemTrigger,
  validateTargetIdentifier,
  resolveScopedTableRef,
} from "./system-filters.js";
import { ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import { validateColumnsExist } from "../column-validation.js";
import {
  splitTopLevelCommaColumns,
  type CreateTriggerInput,
} from "../../schemas/schema.js";
import { rowString } from "../../../../utils/row-accessors.js";
import {
  resolveTriggerNameAndSchema,
  validateTriggerTargetType,
} from "./triggers-helpers.js";

export async function resolveAndValidateTriggerName(
  adapter: SqliteAdapter,
  input: CreateTriggerInput,
  explicitSchema: string | undefined,
): Promise<{
  actualTriggerName: string;
  triggerSchema: string | undefined;
}> {
  try {
    validateTargetIdentifier(input.name, "Trigger");
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    const truncatedName = input.name.length > 50 ? input.name.substring(0, 50) + "..." : input.name;
    throw new ValidationError(`Invalid trigger name '${truncatedName}': ${msg}`);
  }

  const resolvedTrigger = await resolveTriggerNameAndSchema(
    adapter,
    input.name,
    input.temporary ? undefined : explicitSchema,
    input.ifNotExists,
  );
  const { actualTriggerName, rawUnquotedTrigger, unquotedTriggeredCandidate } = resolvedTrigger;
  let { triggerSchema } = resolvedTrigger;

  if (input.temporary && triggerSchema !== undefined) {
    if (triggerSchema.toLowerCase() === "temp") {
      triggerSchema = undefined;
    } else {
      throw new ValidationError(
        `Temporary triggers cannot have a schema qualifier (remove '${triggerSchema}.' from name).`,
        "VALIDATION_ERROR",
      );
    }
  }

  if (
    isSpatialiteSystemTrigger(actualTriggerName) ||
    isSpatialiteSystemTrigger(rawUnquotedTrigger) ||
    (unquotedTriggeredCandidate !== undefined &&
      isSpatialiteSystemTrigger(unquotedTriggeredCandidate))
  ) {
    throw new ValidationError(
      `Cannot create trigger with system prefix: '${input.name}'`,
      "SYSTEM_TRIGGER_PROTECTED",
    );
  }

  if (
    actualTriggerName.toLowerCase().startsWith("sqlite_") ||
    rawUnquotedTrigger.toLowerCase().startsWith("sqlite_") ||
    unquotedTriggeredCandidate?.toLowerCase().startsWith("sqlite_") === true
  ) {
    throw new ValidationError(
      "Names starting with 'sqlite_' are reserved for internal SQLite use. Choose a different name.",
      "RESERVED_NAME",
    );
  }

  return { actualTriggerName, triggerSchema };
}

async function resolveTriggerTargetScopedRef(
  adapter: SqliteAdapter,
  tableInput: string,
  explicitTargetSchema: string | undefined,
  isCodeMode: boolean,
): Promise<{ schema: string; table: string; tableRefToValidate: string }> {
  try {
    return await resolveScopedTableRef(adapter, tableInput, explicitTargetSchema, isCodeMode);
  } catch (error: unknown) {
    if (
      explicitTargetSchema !== undefined &&
      error instanceof ResourceNotFoundError &&
      error.code === "TABLE_NOT_FOUND"
    ) {
      try {
        const elsewhere = await resolveScopedTableRef(adapter, tableInput, undefined, isCodeMode);
        if (elsewhere.schema.toLowerCase() !== explicitTargetSchema.toLowerCase()) {
          throw new ValidationError(
            `Schema mismatch: trigger schema '${explicitTargetSchema}' does not match table schema '${elsewhere.schema}' (table '${tableInput}' only exists in '${elsewhere.schema}')`,
            "VALIDATION_ERROR",
            {
              suggestion: `Qualify the trigger name with '${elsewhere.schema}.' or omit the schema prefix; a trigger must live in the same schema as its table.`,
            },
          );
        }
      } catch (innerErr: unknown) {
        if (innerErr instanceof ValidationError) throw innerErr;
      }
    }
    throw error;
  }
}

function buildTriggerQuotedTarget(
  trimmedTableInput: string,
  parsedTable: { schema?: string; table: string },
  resolvedSchema: string,
  actualTableName: string,
  initialQuotedTable: string,
  isTemporary: boolean,
  explicitSchema: string | undefined,
): { quotedTable: string; schemaPrefix: string | null } {
  const entirelyQuotedTable = isEntirelyQuotedIdentifier(trimmedTableInput);
  const schemaPrefix: string | null =
    parsedTable.schema !== undefined &&
    parsedTable.schema !== "" &&
    parsedTable.schema.toLowerCase() === resolvedSchema.toLowerCase()
      ? parsedTable.schema
      : entirelyQuotedTable && actualTableName !== parsedTable.table && resolvedSchema !== ""
        ? resolvedSchema
        : null;
  let quotedTable = initialQuotedTable;
  if (actualTableName !== parsedTable.table) {
    quotedTable =
      schemaPrefix !== null
        ? `${quoteSingleIdentifier(schemaPrefix)}.${quoteSingleIdentifier(actualTableName)}`
        : quoteSingleIdentifier(actualTableName);
  } else if (
    isTemporary &&
    schemaPrefix === null &&
    explicitSchema !== undefined &&
    explicitSchema.toLowerCase() !== "temp"
  ) {
    quotedTable = `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(actualTableName)}`;
  }
  return { quotedTable, schemaPrefix };
}

function quoteInitialTriggerTable(rawTable: string): string {
  try {
    validateTargetIdentifier(rawTable, "Table");
    return quoteIdentifier(rawTable.trim());
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    const truncated = rawTable.length > 50 ? rawTable.substring(0, 50) + "..." : rawTable;
    throw new ValidationError(`Invalid table name '${truncated}': ${msg}`);
  }
}

async function assertTriggerTargetAllowed(
  adapter: SqliteAdapter,
  rawTable: string,
  actualTableName: string,
  resolvedSchema: string,
): Promise<void> {
  if (actualTableName.toLowerCase().startsWith("sqlite_") || isSpatialiteSystemTable(actualTableName)) {
    throw new ValidationError(
      `Cannot create trigger on system table '${rawTable}'`,
      "SYSTEM_TABLE_PROTECTED",
    );
  }
  const targetTableSchema = resolvedSchema !== "" ? resolvedSchema : "main";
  const shadowTablesLower = await collectShadowTablesInSchema(adapter, targetTableSchema);
  if (shadowTablesLower.has(actualTableName.toLowerCase())) {
    throw new ValidationError(
      `Cannot create trigger on virtual-table shadow table '${rawTable}'`,
      "SHADOW_TABLE_PROTECTED",
      {
        suggestion:
          "This is an internal shadow table owned by a virtual table (e.g., FTS5 '_data'/'_idx'/'_config'/'_docsize' or R-Tree '_node'/'_parent'/'_rowid'). Create triggers on regular base tables or views instead.",
      },
    );
  }
}

export async function resolveCreateTriggerTargetTable(
  adapter: SqliteAdapter,
  input: CreateTriggerInput,
  triggerSchema: string | undefined,
  explicitSchema: string | undefined,
  isCodeMode: boolean,
): Promise<{
  actualTableName: string;
  resolvedTableSchema: string;
  tableRefToValidate: string;
  quotedTable: string;
  schemaPrefix: string | null;
  targetType: string;
  isWithoutRowid: boolean;
}> {
  const trimmedTableInput = input.table.trim();
  const initialQuotedTable = quoteInitialTriggerTable(input.table);
  const parsedTable = parseTableReference(trimmedTableInput);
  const targetSchemaCandidate = triggerSchema ?? explicitSchema;
  const explicitTargetSchema =
    targetSchemaCandidate !== undefined && targetSchemaCandidate.toLowerCase() !== "temp"
      ? targetSchemaCandidate
      : undefined;

  const resolvedTable = await resolveTriggerTargetScopedRef(
    adapter,
    input.table,
    explicitTargetSchema,
    isCodeMode,
  );

  if (
    !input.temporary &&
    triggerSchema !== undefined &&
    triggerSchema.toLowerCase() !== "temp" &&
    resolvedTable.schema.toLowerCase() !== triggerSchema.toLowerCase()
  ) {
    throw new ValidationError(
      `Schema mismatch: trigger schema '${triggerSchema}' does not match table schema '${resolvedTable.schema}'`,
    );
  }

  const actualTableName = resolvedTable.table;
  await assertTriggerTargetAllowed(adapter, input.table, actualTableName, resolvedTable.schema);

  const { quotedTable, schemaPrefix } = buildTriggerQuotedTarget(
    trimmedTableInput,
    parsedTable,
    resolvedTable.schema,
    actualTableName,
    initialQuotedTable,
    input.temporary,
    explicitSchema,
  );

  const { targetType, isWithoutRowid } = await validateTriggerTargetType(
    adapter,
    actualTableName,
    resolvedTable.schema || schemaPrefix,
    input.timing,
  );

  return {
    actualTableName,
    resolvedTableSchema: resolvedTable.schema,
    tableRefToValidate: resolvedTable.tableRefToValidate,
    quotedTable,
    schemaPrefix,
    targetType,
    isWithoutRowid,
  };
}

export async function resolveCreateTriggerUpdateColumns(
  adapter: SqliteAdapter,
  input: CreateTriggerInput,
  tableRefToValidate: string,
  isCodeMode: boolean,
): Promise<string[]> {
  if (!input.columns || input.columns.length === 0) return [];
  if (input.event !== "UPDATE") {
    throw new ValidationError("'columns' can only be specified for UPDATE triggers", "VALIDATION_ERROR");
  }

  let validated: string[];
  try {
    validated = await validateColumnsExist(adapter, tableRefToValidate, input.columns);
  } catch (colErr: unknown) {
    if (
      isCodeMode &&
      colErr instanceof ResourceNotFoundError &&
      input.columns.some((c) => c.includes(","))
    ) {
      const splitCols = input.columns
        .flatMap((c) => (c.includes(",") ? splitTopLevelCommaColumns(c.trim()) : [c]))
        .filter((c) => c !== "");
      validated = await validateColumnsExist(adapter, tableRefToValidate, splitCols);
    } else {
      throw colErr;
    }
  }
  const seen = new Set<string>();
  return validated.filter((col) => {
    const key = col.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function checkExistingTriggerConflict(
  adapter: SqliteAdapter,
  input: CreateTriggerInput,
  triggerSchema: string | undefined,
  schemaPrefix: string | null,
  resolvedTableSchema: string,
  actualTriggerName: string,
  actualTableName: string,
): Promise<boolean> {
  if (!input.ifNotExists) return false;
  const triggerTargetSchema = input.temporary
    ? "temp"
    : (triggerSchema ?? schemaPrefix ?? (resolvedTableSchema || "main"));
  let triggerExisted = false;
  let existingTable: string | undefined;
  try {
    const checkQuery =
      triggerTargetSchema.toLowerCase() === "temp"
        ? `SELECT tbl_name FROM sqlite_temp_master WHERE type='trigger' AND name=? COLLATE NOCASE`
        : `SELECT tbl_name FROM ${quoteSingleIdentifier(triggerTargetSchema)}.sqlite_master WHERE type='trigger' AND name=? COLLATE NOCASE`;
    const existsResult = await adapter.executeReadQuery(checkQuery, [actualTriggerName]);
    if (existsResult.rows !== undefined && existsResult.rows.length > 0 && existsResult.rows[0]) {
      triggerExisted = true;
      existingTable = rowString(existsResult.rows[0], "tbl_name");
    }
  } catch {
    // If existence check query fails, continue to executeQuery
  }

  if (
    triggerExisted &&
    existingTable !== undefined &&
    existingTable.toLowerCase() !== actualTableName.toLowerCase()
  ) {
    throw new ValidationError(
      `Trigger '${actualTriggerName}' already exists on table '${existingTable}' (cannot create on '${actualTableName}')`,
      "TRIGGER_EXISTS_ON_DIFFERENT_TABLE",
    );
  }
  return triggerExisted;
}

export function buildCreateTriggerSql(
  input: CreateTriggerInput,
  triggerSchema: string | undefined,
  resolvedTableSchema: string,
  actualTriggerName: string,
  resolvedColumns: string[],
  quotedTable: string,
  normalizedWhenClause: string | undefined,
  body: string,
  lastSignificantChar: string,
): string {
  const parts: string[] = ["CREATE"];
  if (input.temporary) parts.push("TEMP");
  parts.push("TRIGGER");
  if (input.ifNotExists) parts.push("IF NOT EXISTS");

  const effectiveTriggerSchema =
    !input.temporary &&
    triggerSchema === undefined &&
    resolvedTableSchema !== "" &&
    resolvedTableSchema.toLowerCase() !== "main" &&
    resolvedTableSchema.toLowerCase() !== "temp"
      ? resolvedTableSchema
      : triggerSchema;

  const quotedName =
    effectiveTriggerSchema === undefined
      ? quoteSingleIdentifier(actualTriggerName)
      : `${quoteSingleIdentifier(effectiveTriggerSchema)}.${quoteSingleIdentifier(actualTriggerName)}`;
  parts.push(quotedName, input.timing);

  if (resolvedColumns.length > 0) {
    const quotedCols = resolvedColumns.map((col) => quoteSingleIdentifier(col));
    parts.push(`${input.event} OF ${quotedCols.join(", ")}`);
  } else {
    parts.push(input.event);
  }

  parts.push("ON", quotedTable);
  if (input.forEachRow) parts.push("FOR EACH ROW");
  if (normalizedWhenClause !== undefined) parts.push(`WHEN ${normalizedWhenClause}`);

  parts.push("BEGIN");
  const needsSemicolon = body.length > 0 && lastSignificantChar !== ";";
  parts.push(needsSemicolon ? `${body}\n;` : body);
  parts.push("END");

  return parts.join("\n");
}
