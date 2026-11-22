import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";

export const ROWID_ALIASES = new Set(["rowid", "_rowid_", "oid"]);

/**
 * Coerce string-typed numbers to actual numbers.
 * Returns the original string for non-numeric strings so Zod validation fails.
 */
export const coerceNumber = (val: unknown): unknown => {
  let target = val;
  if (
    target instanceof Set ||
    Object.prototype.toString.call(target) === "[object Set]"
  ) {
    const arr = Array.from(target as Iterable<unknown>);
    if (arr.length === 1) target = arr[0];
  } else if (Array.isArray(target) && target.length === 1) {
    target = target[0];
  }
  if (target === null) return undefined;
  if (typeof target === "bigint") {
    if (
      target >= BigInt(Number.MIN_SAFE_INTEGER) &&
      target <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(target);
    }
    return target;
  }
  if (typeof target === "number") {
    return Object.is(target, -0) ? 0 : target;
  }
  if (typeof target === "string") {
    const trimmed = target
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") return undefined;
    if (/^0[xbo]/i.test(trimmed)) return target;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : target;
  }
  return target;
};

/**
 * Create a coercer for optional enum params.
 * Returns the original value for any value NOT in the allowed set,
 * ensuring Zod validation fails correctly and produces a structured error
 * instead of silently falling back to defaults.
 */
export const coerceEnumValues =
  (allowed: readonly string[]) =>
  (val: unknown): unknown =>
    typeof val === "string"
      ? allowed.includes(val.toLowerCase()) ? val.toLowerCase() : val
      : val;

/**
 * Validate table exists in database (format + existence check)
 */
export async function validateWindowTableExists(
  adapter: NativeSqliteAdapter,
  table: string,
  allowSwappedSchema = true,
): Promise<{ schema?: string; table: string }> {
  const unquoted = unquoteIdentifier(table);
  const parsed = parseTableReference(table);
  const explicitSchema =
    parsed.schema !== undefined && parsed.schema !== "" ? parsed.schema : undefined;
  const candidateTable =
    parsed.schema === "" ? unquoted : parsed.table;

  let mappedTable = candidateTable;
  if (candidateTable.toLowerCase() === "sqlite_master") mappedTable = "sqlite_schema";
  if (candidateTable.toLowerCase() === "sqlite_temp_master") mappedTable = "sqlite_temp_schema";

  // Check pragma_table_list first (handles schema qualification, temp/main precedence, and tables with dots)
  try {
    let listCheck = explicitSchema
      ? await adapter.executeReadQuery(
          `SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)`,
          [mappedTable, explicitSchema],
        )
      : await adapter.executeReadQuery(
          `SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND (LOWER(name) = LOWER(?) OR LOWER(name) = LOWER(?))`,
          [mappedTable, unquoted],
        );

    if ((!listCheck.rows || listCheck.rows.length === 0) && explicitSchema) {
      // Fallback: table name itself contains literal dots (e.g. "dot.test")
      listCheck = await adapter.executeReadQuery(
        `SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?)`,
        [unquoted],
      );
    }

    if (!listCheck.rows || listCheck.rows.length === 0) {
      // Fallback for outer-quoted schema-qualified references (e.g. '"main.test_products"')
      const innerParsed = parseTableReference(candidateTable);
      if (
        innerParsed.schema !== undefined &&
        innerParsed.schema.trim() !== "" &&
        innerParsed.table.trim() !== "" &&
        !/^\.+$/.test(innerParsed.table.trim()) &&
        (!explicitSchema ||
          innerParsed.schema.toLowerCase() === explicitSchema.toLowerCase())
      ) {
        let innerMappedTable = innerParsed.table;
        if (innerMappedTable.toLowerCase() === "sqlite_master")
          innerMappedTable = "sqlite_schema";
        if (innerMappedTable.toLowerCase() === "sqlite_temp_master")
          innerMappedTable = "sqlite_temp_schema";
        const innerCheck = await adapter.executeReadQuery(
          `SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)`,
          [innerMappedTable, innerParsed.schema],
        );
        if (innerCheck.rows && innerCheck.rows.length > 0) {
          listCheck = innerCheck;
        }
      }
    }

    if (
      allowSwappedSchema &&
      (!listCheck.rows || listCheck.rows.length === 0) &&
      explicitSchema
    ) {
      // Fallback for swapped (table, schema) references (e.g. '"test_products"."main"' or '"aux_tbl"."aux_db"')
      let swappedMappedTable = explicitSchema;
      if (swappedMappedTable.toLowerCase() === "sqlite_master")
        swappedMappedTable = "sqlite_schema";
      if (swappedMappedTable.toLowerCase() === "sqlite_temp_master")
        swappedMappedTable = "sqlite_temp_schema";
      const swappedCheck = await adapter.executeReadQuery(
        `SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)`,
        [swappedMappedTable, candidateTable],
      );
      if (swappedCheck.rows && swappedCheck.rows.length > 0) {
        listCheck = swappedCheck;
      }
    }

    if (listCheck.rows !== undefined && listCheck.rows.length > 0) {
      let resolvedRow = listCheck.rows[0];
      if (listCheck.rows.length > 1) {
        const tempRow = listCheck.rows.find(
          (r) => typeof r["schema"] === "string" && r["schema"].toLowerCase() === "temp",
        );
        const mainRow = listCheck.rows.find(
          (r) => typeof r["schema"] === "string" && r["schema"].toLowerCase() === "main",
        );
        resolvedRow = tempRow ?? mainRow ?? listCheck.rows[0];
      }
      if (typeof resolvedRow === "object" && resolvedRow !== null) {
        const rawSchema = "schema" in resolvedRow ? resolvedRow["schema"] : undefined;
        const rawName = "name" in resolvedRow ? resolvedRow["name"] : undefined;
        const schemaName = typeof rawSchema === "string" && rawSchema.length > 0 ? rawSchema : undefined;
        const tableName = typeof rawName === "string" && rawName.length > 0 ? rawName : unquoted;
        return schemaName !== undefined ? { schema: schemaName, table: tableName } : { table: tableName };
      }
    }
  } catch {
    // pragma_table_list may not exist on older SQLite versions
  }

  const { schema, table: tableName } = parsed;
  quoteSingleIdentifier(tableName);
  if (schema) quoteSingleIdentifier(schema);

  let result: { rows?: unknown[] } | undefined;
  try {
    result = await adapter.executeReadQuery(
      `SELECT 1 FROM pragma_table_xinfo(?, ?) LIMIT 1`,
      [tableName, schema ?? null],
    );
  } catch {
    // Schema may not exist (e.g., table with literal dot parsed as schema.table)
  }
  if (result?.rows && result.rows.length > 0) {
    return schema ? { schema, table: tableName } : { table: tableName };
  }

  // Fallback: check if table contains literal dots or unquoted lookup in pragma_table_xinfo
  try {
    result = await adapter.executeReadQuery(
      `SELECT 1 FROM pragma_table_xinfo(?) LIMIT 1`,
      [unquoted],
    );
    if (result?.rows && result.rows.length > 0) {
      return { table: unquoted };
    }
  } catch {
    // Ignore error
  }

  // Fallback: check sqlite_master (only check bare tableName when schema is un-scoped or 'main')
  const checkMaster =
    explicitSchema !== undefined && explicitSchema.toLowerCase() !== "main"
      ? await adapter.executeReadQuery(
          `SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND LOWER(name) = LOWER(?) LIMIT 1`,
          [unquoted],
        )
      : await adapter.executeReadQuery(
          `SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND (LOWER(name) = LOWER(?) OR LOWER(name) = LOWER(?)) LIMIT 1`,
          [tableName, unquoted],
        );
  const firstRow = checkMaster.rows?.[0];
  if (firstRow) {
    return { table: String(firstRow["name"]) };
  }

  throw new ResourceNotFoundError(
    `Table '${table}' does not exist`,
    "TABLE_NOT_FOUND",
    {
      suggestion:
        "Table not found. Run sqlite_list_tables to see available tables.",
      resourceType: "table",
      resourceName: table,
    },
  );
}

/**
 * Validate column exists in table (supports literal dotted columns, table-qualified columns, and rowid aliases)
 */
export async function validateColumnInTable(
  adapter: NativeSqliteAdapter,
  table: string,
  column: string,
  allowSwappedSchema = true,
): Promise<string> {
  const tableCheck = await validateWindowTableExists(
    adapter,
    table,
    allowSwappedSchema,
  );
  const resolvedTable = tableCheck.table;
  const resolvedSchema = tableCheck.schema ?? null;

  const unquotedCol = unquoteIdentifier(column);
  if (unquotedCol.trim() === "") {
    quoteSingleIdentifier("");
  }
  quoteSingleIdentifier(unquotedCol);

  const colParsed = parseTableReference(column);
  if (colParsed.schema !== undefined && colParsed.table === "") {
    quoteSingleIdentifier("");
  }
  const prefix = `${resolvedTable.toLowerCase()}.`;
  const schemaTablePrefix = resolvedSchema
    ? `${resolvedSchema.toLowerCase()}.${prefix}`
    : "";
  const hasSchemaTablePrefix =
    schemaTablePrefix !== "" &&
    unquotedCol.toLowerCase().startsWith(schemaTablePrefix) &&
    unquotedCol.length > schemaTablePrefix.length;
  const hasTablePrefix =
    !hasSchemaTablePrefix &&
    unquotedCol.toLowerCase().startsWith(prefix) &&
    unquotedCol.length > prefix.length;

  let isThreePartSchemaTableQualified = hasSchemaTablePrefix;
  let threePartBareCol = hasSchemaTablePrefix
    ? unquoteIdentifier(unquotedCol.slice(schemaTablePrefix.length))
    : "";
  if (
    !isThreePartSchemaTableQualified &&
    colParsed.schema !== undefined &&
    colParsed.schema !== "" &&
    (!resolvedSchema ||
      colParsed.schema.toLowerCase() === resolvedSchema.toLowerCase())
  ) {
    const innerUnquoted = unquoteIdentifier(colParsed.table);
    if (
      innerUnquoted.toLowerCase().startsWith(prefix) &&
      innerUnquoted.length > prefix.length
    ) {
      isThreePartSchemaTableQualified = true;
      threePartBareCol = unquoteIdentifier(innerUnquoted.slice(prefix.length));
    } else {
      const innerParsed = parseTableReference(colParsed.table);
      if (
        innerParsed.schema !== undefined &&
        innerParsed.schema !== "" &&
        innerParsed.schema.toLowerCase() === resolvedTable.toLowerCase() &&
        innerParsed.table !== ""
      ) {
        isThreePartSchemaTableQualified = true;
        threePartBareCol = unquoteIdentifier(innerParsed.table);
      }
    }
  }

  const isTableQualified =
    hasTablePrefix ||
    (colParsed.schema !== undefined &&
      colParsed.schema !== "" &&
      colParsed.schema.toLowerCase() === resolvedTable.toLowerCase()) ||
    isThreePartSchemaTableQualified;
  const bareCol = isThreePartSchemaTableQualified
    ? threePartBareCol
    : hasTablePrefix
      ? unquoteIdentifier(unquotedCol.slice(prefix.length))
      : isTableQualified
        ? colParsed.table
        : unquotedCol;

  let tableInfo: { rows?: Record<string, unknown>[] } | undefined;
  try {
    tableInfo = await adapter.executeReadQuery(
      `SELECT name FROM pragma_table_xinfo(?, ?) WHERE LOWER(name) = LOWER(?) OR LOWER(name) = LOWER(?)`,
      [resolvedTable, resolvedSchema, unquotedCol, bareCol],
    );
  } catch {
    // Fallback to pragma_table_info if pragma_table_xinfo is unavailable
  }
  if (!tableInfo?.rows || tableInfo.rows.length === 0) {
    try {
      tableInfo = await adapter.executeReadQuery(
        `SELECT name FROM pragma_table_info(?, ?) WHERE LOWER(name) = LOWER(?) OR LOWER(name) = LOWER(?)`,
        [resolvedTable, resolvedSchema, unquotedCol, bareCol],
      );
    } catch {
      // Ignore
    }
  }
  if (tableInfo?.rows && tableInfo.rows.length > 0) {
    const exactMatch = tableInfo.rows.find(
      (r) => rowString(r, "name").toLowerCase() === unquotedCol.toLowerCase(),
    );
    const bareMatch = tableInfo.rows.find(
      (r) => rowString(r, "name").toLowerCase() === bareCol.toLowerCase(),
    );
    if (colParsed.schema === undefined || colParsed.schema === "") {
      if (exactMatch) return rowString(exactMatch, "name");
      if (bareMatch) return rowString(bareMatch, "name");
    } else {
      if (bareMatch) return rowString(bareMatch, "name");
      if (exactMatch) return rowString(exactMatch, "name");
    }
    const firstName = rowString(tableInfo.rows[0] ?? {}, "name");
    return firstName !== "" ? firstName : bareCol;
  }

  // Support implicit SQLite rowid aliases (rowid, _rowid_, oid) on rowid tables
  if (ROWID_ALIASES.has(bareCol.toLowerCase())) {
    const safeTable = resolvedSchema
      ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(resolvedTable)}`
      : quoteSingleIdentifier(resolvedTable);
    try {
      await adapter.executeReadQuery(
        `SELECT ${bareCol.toLowerCase()} FROM ${safeTable} LIMIT 0`,
      );
      return bareCol;
    } catch {
      // WITHOUT ROWID table or invalid
    }
  }

  const reportedCol =
    isTableQualified && !isThreePartSchemaTableQualified ? bareCol : unquotedCol;
  throw new ResourceNotFoundError(
    `Column '${reportedCol}' not found in table '${table}'`,
    "COLUMN_NOT_FOUND",
    {
      suggestion:
        "Column not found. Use sqlite_describe_table to see available columns.",
      resourceType: "column",
      resourceName: reportedCol,
    },
  );
}
