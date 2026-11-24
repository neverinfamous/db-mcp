/**
 * ALTER TABLE Operation Builders
 *
 * Extracted from alter-table.ts to keep files under 500 lines and functions
 * concise with shallow nesting.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
} from "../../../../utils/index.js";
import { parseAddColumnDefinition } from "./column-definition-validation.js";
import {
  ValidationError,
  ResourceNotFoundError,
  ConflictError,
  suggestColumnName,
} from "../../../../utils/errors/index.js";
import {
  databaseNotFoundError,
  dottedNameSuggestion,
  isEntirelyQuotedIdentifier,
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
  validateTargetIdentifier,
} from "./system-filters.js";
import { rowString } from "../../../../utils/row-accessors.js";
import {
  formatDefaultValue,
  getTableColumnNames,
  normalizeSingleIdentifier,
  resolveAlterColumnInput,
  resolveAlterTableTarget,
  type ResolvedAlterTarget,
} from "./alter-table-helpers.js";

export interface AlterTableParsedInput {
  table: string;
  schema?: string | undefined;
  operation: "add_column" | "rename_column" | "drop_column" | "rename_table";
  column?: string | undefined;
  type?: string | undefined;
  nullable?: boolean | undefined;
  defaultValue?: unknown;
  newName?: string | undefined;
}

export interface AlterOperationResult {
  sql: string;
  message: string;
  droppedColTarget?: string;
}

export async function resolveAlterTargetWithDottedFallback(
  adapter: SqliteAdapter,
  input: AlterTableParsedInput,
  isCodeMode: boolean,
): Promise<ResolvedAlterTarget> {
  try {
    return await resolveAlterTableTarget(
      adapter,
      input.table,
      input.schema,
      input.operation,
      isCodeMode,
    );
  } catch (err: unknown) {
    const canSplitDottedTableCol =
      isCodeMode &&
      !isEntirelyQuotedIdentifier(input.table.trim()) &&
      input.table.includes(".") &&
      ((input.operation === "drop_column" && !input.column) ||
        (input.operation === "rename_column" &&
          Boolean(input.column) &&
          !input.newName) ||
        (input.operation === "add_column" &&
          Boolean(input.column) &&
          !input.type));
    if (!canSplitDottedTableCol) throw err;

    const lastDot = input.table.lastIndexOf(".");
    if (lastDot <= 0 || lastDot >= input.table.length - 1) throw err;

    const tablePrefix = input.table.slice(0, lastDot);
    const colSuffix = input.table.slice(lastDot + 1);
    let target: ResolvedAlterTarget;
    try {
      target = await resolveAlterTableTarget(
        adapter,
        tablePrefix,
        input.schema,
        input.operation,
        isCodeMode,
      );
    } catch {
      throw err;
    }

    if (input.operation === "drop_column") {
      input.column = colSuffix;
    } else if (input.operation === "rename_column") {
      input.newName = input.column;
      input.column = colSuffix;
    } else {
      input.type = input.column;
      input.column = colSuffix;
    }
    return target;
  }
}

async function formatAndValidateAddColumnDefault(
  adapter: SqliteAdapter,
  defaultValue: unknown,
): Promise<string> {
  const formattedDefault = await formatDefaultValue(defaultValue, adapter);
  if (typeof defaultValue !== "string") {
    return formattedDefault;
  }
  const normalized = defaultValue.toUpperCase().trim();
  const isSpecialDate =
    /^(CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME)$/.test(normalized);

  // SQLite prohibits adding a column with CURRENT_TIMESTAMP, CURRENT_DATE, or CURRENT_TIME
  // as well as any other non-constant expression.
  const trimmedFormattedDefault = formattedDefault.trim();
  if (
    isSpecialDate ||
    (trimmedFormattedDefault.startsWith("(") &&
      trimmedFormattedDefault.endsWith(")") &&
      !trimmedFormattedDefault.startsWith("'"))
  ) {
    throw new ValidationError(
      "Cannot add a column with a non-constant default value expression (including CURRENT_TIMESTAMP) using ALTER TABLE in SQLite.",
      "SQLITE_LIMITATION",
    );
  }
  if (
    !trimmedFormattedDefault.startsWith("(") &&
    normalized.includes("NOW") &&
    !trimmedFormattedDefault.startsWith("'")
  ) {
    throw new ValidationError(
      "Cannot add a column with a non-constant default value expression using ALTER TABLE in SQLite.",
      "SQLITE_LIMITATION",
    );
  }
  return formattedDefault;
}

export async function buildAddColumnOperation(
  adapter: SqliteAdapter,
  input: AlterTableParsedInput,
  target: ResolvedAlterTarget,
): Promise<AlterOperationResult> {
  if (!input.column) {
    throw new ValidationError("'column' is required for add_column operation");
  }
  if (!input.type) {
    throw new ValidationError("'type' is required for add_column operation");
  }

  const existingCols = await getTableColumnNames(
    adapter,
    target.schemaPrefix,
    target.actualTableName,
  );
  const colStr = resolveAlterColumnInput(
    input.column,
    target.actualTableName,
    existingCols,
    target.resolvedSchema,
  );
  if (existingCols.some((c) => c.toLowerCase() === colStr.toLowerCase())) {
    throw new ConflictError(
      `Column '${colStr}' already exists in table '${target.resolvedTableInput}'`,
      "COLUMN_EXISTS",
    );
  }

  const { definition: safeType, hasInlineNotNull, isGenerated } =
    parseAddColumnDefinition(input.type);
  if (isGenerated && input.defaultValue !== undefined) {
    throw new ValidationError(
      "Cannot specify 'defaultValue' on a generated column in SQLite.",
      "SQLITE_LIMITATION",
    );
  }

  const isNotNull = input.nullable === false || hasInlineNotNull;
  const isNullDefault =
    input.defaultValue === undefined ||
    input.defaultValue === null ||
    (typeof input.defaultValue === "string" &&
      input.defaultValue.trim().toUpperCase() === "NULL");
  if (isNotNull && isNullDefault && !isGenerated) {
    throw new ValidationError(
      "Cannot add a NOT NULL column without a non-null default value. Provide a valid 'defaultValue' or set 'nullable' to true.",
      "SQLITE_LIMITATION",
    );
  }

  const quotedCol = quoteSingleIdentifier(colStr);
  const parts = [
    `ALTER TABLE ${target.quotedTable} ADD COLUMN ${quotedCol} ${safeType}`,
  ];
  if (isNotNull && !hasInlineNotNull) parts.push("NOT NULL");
  if (input.defaultValue !== undefined) {
    const formattedDefault = await formatAndValidateAddColumnDefault(
      adapter,
      input.defaultValue,
    );
    parts.push(`DEFAULT ${formattedDefault}`);
  }
  return {
    sql: parts.join(" "),
    message: `Column '${colStr}' added to table '${target.resolvedTableInput}'`,
  };
}

export async function buildRenameColumnOperation(
  adapter: SqliteAdapter,
  input: AlterTableParsedInput,
  target: ResolvedAlterTarget,
): Promise<AlterOperationResult> {
  if (!input.column) {
    throw new ValidationError("'column' is required for rename_column operation");
  }
  if (!input.newName) {
    throw new ValidationError("'newName' is required for rename_column operation");
  }

  const colNames = await getTableColumnNames(
    adapter,
    target.schemaPrefix,
    target.actualTableName,
  );
  const renameColStr = resolveAlterColumnInput(
    input.column,
    target.actualTableName,
    colNames,
    target.resolvedSchema,
  );
  const newNameStr = resolveAlterColumnInput(
    input.newName,
    target.actualTableName,
    colNames,
    target.resolvedSchema,
  );

  const sourceCol = colNames.find(
    (c) => c.toLowerCase() === renameColStr.toLowerCase(),
  );
  if (!sourceCol) {
    throw new ResourceNotFoundError(
      `Column '${renameColStr}' does not exist in table '${target.resolvedTableInput}'`,
      "COLUMN_NOT_FOUND",
      {
        suggestion: suggestColumnName(renameColStr, colNames),
        resourceType: "column",
        resourceName: renameColStr,
      },
    );
  }

  if (
    sourceCol === newNameStr ||
    colNames.some(
      (c) =>
        c.toLowerCase() === newNameStr.toLowerCase() &&
        c.toLowerCase() !== sourceCol.toLowerCase(),
    )
  ) {
    throw new ConflictError(
      `Column '${newNameStr}' already exists in table '${target.resolvedTableInput}'`,
      "COLUMN_EXISTS",
    );
  }

  const oldCol = quoteSingleIdentifier(sourceCol);
  const newCol = quoteSingleIdentifier(newNameStr);
  return {
    sql: `ALTER TABLE ${target.quotedTable} RENAME COLUMN ${oldCol} TO ${newCol}`,
    message: `Column '${renameColStr}' renamed to '${newNameStr}' in table '${target.resolvedTableInput}'`,
  };
}

export async function buildDropColumnOperation(
  adapter: SqliteAdapter,
  input: AlterTableParsedInput,
  target: ResolvedAlterTarget,
): Promise<AlterOperationResult> {
  if (!input.column) {
    throw new ValidationError("'column' is required for drop_column operation");
  }
  const dropColNames = await getTableColumnNames(
    adapter,
    target.schemaPrefix,
    target.actualTableName,
  );
  const dropColStr = resolveAlterColumnInput(
    input.column,
    target.actualTableName,
    dropColNames,
    target.resolvedSchema,
  );

  const matchedDropCol = dropColNames.find(
    (c) => c.toLowerCase() === dropColStr.toLowerCase(),
  );
  if (!matchedDropCol) {
    throw new ResourceNotFoundError(
      `Column '${dropColStr}' does not exist in table '${target.resolvedTableInput}'`,
      "COLUMN_NOT_FOUND",
      {
        suggestion: suggestColumnName(dropColStr, dropColNames),
        resourceType: "column",
        resourceName: dropColStr,
      },
    );
  }

  if (dropColNames.length <= 1) {
    throw new ValidationError(
      "Cannot drop the only column in a table. Drop the table instead.",
      "SQLITE_LIMITATION",
    );
  }

  const dropCol = quoteSingleIdentifier(matchedDropCol);
  return {
    sql: `ALTER TABLE ${target.quotedTable} DROP COLUMN ${dropCol}`,
    message: `Column '${dropColStr}' dropped from table '${target.resolvedTableInput}'`,
    droppedColTarget: matchedDropCol,
  };
}

function resolveRenameTableNewName(
  rawNewName: string,
  resolvedSchema: string | undefined,
  searchOrder: string[],
): string {
  try {
    validateTargetIdentifier(rawNewName, "New table");
  } catch (error: unknown) {
    const truncatedNew =
      rawNewName.length > 50 ? rawNewName.substring(0, 50) + "..." : rawNewName;
    throw new ValidationError(
      `Invalid new table name '${truncatedNew}': ${error instanceof Error ? error.message : "invalid identifier"}`,
    );
  }

  let rawNewTable = rawNewName;
  const entirelyQuotedNew = isEntirelyQuotedIdentifier(rawNewTable.trim());
  const parsedNew = parseTableReference(rawNewTable);
  if (
    !entirelyQuotedNew &&
    parsedNew.schema !== undefined &&
    parsedNew.schema !== ""
  ) {
    if (parsedNew.schema.toLowerCase() === resolvedSchema?.toLowerCase()) {
      rawNewTable = parsedNew.table;
    } else if (
      searchOrder.some(
        (d) => d.toLowerCase() === parsedNew.schema?.toLowerCase(),
      )
    ) {
      throw new ValidationError(
        `Cannot rename table across schemas ('${resolvedSchema ?? "main"}' to '${parsedNew.schema}') in SQLite.`,
        "SQLITE_LIMITATION",
      );
    } else {
      throw databaseNotFoundError(
        parsedNew.schema,
        dottedNameSuggestion(parsedNew.schema, parsedNew.table),
      );
    }
  }

  const newTableNameStr = normalizeSingleIdentifier(
    rawNewTable,
    "new table name",
  );
  const quotedNewTableCheck = quoteSingleIdentifier(newTableNameStr);
  if (
    isSpatialiteSystemTable(quotedNewTableCheck) ||
    isSpatialiteSystemView(quotedNewTableCheck) ||
    newTableNameStr.toLowerCase().startsWith("sqlite_")
  ) {
    throw new ValidationError(
      `Cannot rename table to system table name '${newTableNameStr}'`,
      "SYSTEM_TABLE_PROTECTED",
    );
  }
  return newTableNameStr;
}

export async function buildRenameTableOperation(
  adapter: SqliteAdapter,
  input: AlterTableParsedInput,
  target: ResolvedAlterTarget,
): Promise<AlterOperationResult> {
  if (!input.newName) {
    throw new ValidationError("'newName' is required for rename_table operation");
  }

  const newTableNameStr = resolveRenameTableNewName(
    input.newName,
    target.resolvedSchema,
    target.searchOrder,
  );

  // Check new name doesn't exist as a table/view/index (including case-variant of current table)
  const newTableCheck = await adapter.executeReadQuery(
    `SELECT name, type FROM ${target.schemaPrefix}sqlite_master WHERE type IN ('table', 'view', 'index') AND name COLLATE NOCASE = ?`,
    [newTableNameStr],
  );
  const conflictRow = newTableCheck.rows?.find(
    (r) =>
      rowString(r, "name").toLowerCase() === newTableNameStr.toLowerCase(),
  );
  if (conflictRow !== undefined) {
    const rawConflictType = rowString(conflictRow, "type");
    const conflictType = rawConflictType !== "" ? rawConflictType : "table";
    const conflictLabel =
      conflictType.charAt(0).toUpperCase() + conflictType.slice(1);
    throw new ConflictError(
      `${conflictLabel} '${rowString(conflictRow, "name")}' already exists`,
      "TABLE_EXISTS",
      {
        suggestion: `Tables, views, and indexes share one namespace in SQLite. Choose a different newName or drop the existing ${conflictType} first.`,
      },
    );
  }

  const newTable = quoteSingleIdentifier(newTableNameStr);
  return {
    sql: `ALTER TABLE ${target.quotedTable} RENAME TO ${newTable}`,
    message: `Table '${target.resolvedTableInput}' renamed to '${newTableNameStr}'`,
  };
}
