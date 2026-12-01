/**
 * Shared value coercers and `pragma_table_list` lookup helpers for Native SQLite
 * window table/column validation.
 */

import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";

export const ROWID_ALIASES = new Set(["rowid", "_rowid_", "oid"]);

function isSetLike(val: unknown): val is Set<unknown> {
  return (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  );
}

/**
 * Coerce string-typed numbers to actual numbers.
 * Returns the original string for non-numeric strings so Zod validation fails.
 */
export const coerceNumber = (val: unknown): unknown => {
  let target = val;
  if (isSetLike(target)) {
    const arr = Array.from(target);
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
 */
export const coerceEnumValues =
  (allowed: readonly string[]) =>
  (val: unknown): unknown =>
    typeof val === "string"
      ? allowed.includes(val.toLowerCase()) ? val.toLowerCase() : val
      : val;

function normalizeSchemaSystemTable(name: string): string {
  const lower = name.toLowerCase();
  if (lower === "sqlite_master") return "sqlite_schema";
  if (lower === "sqlite_temp_master") return "sqlite_temp_schema";
  return name;
}

function selectPreferredPragmaTableRow(
  rows: Record<string, unknown>[],
  unquoted: string,
): { schema?: string; table: string } | null {
  let resolvedRow = rows[0];
  if (rows.length > 1) {
    const tempRow = rows.find(
      (r) => typeof r["schema"] === "string" && r["schema"].toLowerCase() === "temp",
    );
    const mainRow = rows.find(
      (r) => typeof r["schema"] === "string" && r["schema"].toLowerCase() === "main",
    );
    resolvedRow = tempRow ?? mainRow ?? rows[0];
  }
  if (typeof resolvedRow !== "object" || resolvedRow === null) {
    return null;
  }
  const rawSchema = "schema" in resolvedRow ? resolvedRow["schema"] : undefined;
  const rawName = "name" in resolvedRow ? resolvedRow["name"] : undefined;
  const schemaName =
    typeof rawSchema === "string" && rawSchema.length > 0
      ? rawSchema
      : undefined;
  const tableName =
    typeof rawName === "string" && rawName.length > 0 ? rawName : unquoted;
  return schemaName !== undefined
    ? { schema: schemaName, table: tableName }
    : { table: tableName };
}

/** Resolve table/schema via SQLite `pragma_table_list` catalog. */
export async function resolveWindowTableViaPragmaList(
  adapter: NativeSqliteAdapter,
  unquoted: string,
  candidateTable: string,
  mappedTable: string,
  explicitSchema: string | undefined,
  allowSwappedSchema: boolean,
): Promise<{ schema?: string; table: string } | null> {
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
      listCheck = await adapter.executeReadQuery(
        `SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?)`,
        [unquoted],
      );
    }

    if (!listCheck.rows || listCheck.rows.length === 0) {
      const innerParsed = parseTableReference(candidateTable);
      if (
        innerParsed.schema !== undefined &&
        innerParsed.schema.trim() !== "" &&
        innerParsed.table.trim() !== "" &&
        !/^\.+$/.test(innerParsed.table.trim()) &&
        (!explicitSchema ||
          innerParsed.schema.toLowerCase() === explicitSchema.toLowerCase())
      ) {
        const innerCheck = await adapter.executeReadQuery(
          `SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)`,
          [normalizeSchemaSystemTable(innerParsed.table), innerParsed.schema],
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
      const swappedCheck = await adapter.executeReadQuery(
        `SELECT schema, name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(name) = LOWER(?) AND LOWER(schema) = LOWER(?)`,
        [normalizeSchemaSystemTable(explicitSchema), candidateTable],
      );
      if (swappedCheck.rows && swappedCheck.rows.length > 0) {
        listCheck = swappedCheck;
      }
    }

    if (listCheck.rows !== undefined && listCheck.rows.length > 0) {
      return selectPreferredPragmaTableRow(listCheck.rows, unquoted);
    }
  } catch {
    // pragma_table_list may not exist on older SQLite versions
  }
  return null;
}

/**
 * Validate table exists in database (format + existence check).
 */
export async function validateWindowTableExists(
  adapter: NativeSqliteAdapter,
  table: string,
  allowSwappedSchema = false,
): Promise<{ schema?: string; table: string }> {
  const unquoted = unquoteIdentifier(table);
  const parsed = parseTableReference(table);
  const explicitSchema =
    parsed.schema !== undefined && parsed.schema !== ""
      ? parsed.schema
      : undefined;
  const candidateTable = parsed.schema === "" ? unquoted : parsed.table;
  const mappedTable = normalizeSchemaSystemTable(candidateTable);

  const pragmaMatch = await resolveWindowTableViaPragmaList(
    adapter,
    unquoted,
    candidateTable,
    mappedTable,
    explicitSchema,
    allowSwappedSchema,
  );
  if (pragmaMatch !== null) {
    return pragmaMatch;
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
    // Schema may not exist
  }
  if (result?.rows && result.rows.length > 0) {
    return schema ? { schema, table: tableName } : { table: tableName };
  }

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
