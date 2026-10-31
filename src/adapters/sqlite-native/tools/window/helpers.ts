import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import {
  parseTableReference,
  quoteIdentifier,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { quoteTableColumn } from "../../../sqlite/tools/core/convenience.js";
import { extractBareColumnName } from "../../../sqlite/tools/stats/helpers.js";

const ROWID_ALIASES = new Set(["rowid", "_rowid_", "oid"]);
const VALID_ORDER_MODIFIERS =
  /^(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))$/;

/**
 * Coerce string-typed numbers to actual numbers.
 * Returns the original string for non-numeric strings so Zod validation fails.
 */
export const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") return undefined;
    if (/^0[xbo]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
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

    if ((!listCheck.rows || listCheck.rows.length === 0) && explicitSchema) {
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
): Promise<string> {
  const tableCheck = await validateWindowTableExists(adapter, table);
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

/**
 * Validate that column names referenced in an ORDER BY clause exist in the table.
 * Handles multi-column ordering (comma-separated) and directional keywords (ASC/DESC/NULLS FIRST/LAST).
 */
export async function validateOrderByColumns(
  adapter: NativeSqliteAdapter,
  table: string,
  orderBy: string,
): Promise<string> {
  const masked = orderBy.replace(/"[^"]*"|`[^`]*`|\[[^\]]*\]/g, "col");
  if (
    masked.trim().startsWith(",") ||
    masked.trim().endsWith(",") ||
    /,\s*,/.test(masked)
  ) {
    throw new ValidationError(
      `Invalid ORDER BY expression: '${orderBy}' contains empty column segments.`,
      "NATIVE_WINDOW_INVALID_ORDERBY",
    );
  }

  const parts = orderBy.match(/(?:[^,`"[]|"[^"]*"|`[^`]*`|\[[^\]]*\])+/g) ?? [];
  let validColumnCount = 0;
  const sanitizedParts: string[] = [];
  for (const part of parts) {
    const tokens = part.trim().match(/(?:"[^"]*"|`[^`]*`|\[[^\]]*\]|\S)+/g) ?? [];
    const firstToken = tokens[0];
    if (!firstToken) continue;
    validColumnCount++;

    // Peel trailing ORDER BY modifier tokens (ASC, DESC, NULLS, FIRST, LAST)
    let modStartIdx = tokens.length;
    while (modStartIdx > 1) {
      const candidateMod = tokens[modStartIdx - 1]?.toUpperCase() ?? "";
      if (["ASC", "DESC", "NULLS", "FIRST", "LAST"].includes(candidateMod)) {
        modStartIdx--;
      } else {
        break;
      }
    }

    let colCandidate = firstToken;
    let restTokens = tokens.slice(1).map((t) => t.toUpperCase());

    if (modStartIdx > 1) {
      const multiWordCandidate = tokens.slice(0, modStartIdx).join(" ");
      const unquotedMulti = multiWordCandidate.replace(/^["`[]|["`\]]$/g, "");
      if (/[;()+*/]/.test(unquotedMulti)) {
        throw new ValidationError(
          `Invalid ORDER BY expression: '${unquotedMulti}' contains disallowed characters. Only column names with optional ASC/DESC/NULLS FIRST/LAST are permitted.`,
          "NATIVE_WINDOW_INVALID_ORDERBY",
        );
      }
      try {
        await validateColumnInTable(adapter, table, multiWordCandidate);
        colCandidate = multiWordCandidate;
        restTokens = tokens.slice(modStartIdx).map((t) => t.toUpperCase());
      } catch {
        // Not a multi-word column in table; fall back to standard single-token column + modifier validation
      }
    }

    const colName = colCandidate.replace(/^["`[]|["`\]]$/g, "");
    // Reject expression-like tokens instead of skipping them (CWE-89 remediation)
    if (/[;()+*/]/.test(colName)) {
      throw new ValidationError(
        `Invalid ORDER BY expression: '${colName}' contains disallowed characters. Only column names with optional ASC/DESC/NULLS FIRST/LAST are permitted.`,
        "NATIVE_WINDOW_INVALID_ORDERBY",
      );
    }

    // Validate additional tokens (must form a valid SQLite ORDER BY modifier sequence)
    if (restTokens.length > 0) {
      for (const token of restTokens) {
        if (!["ASC", "DESC", "NULLS", "FIRST", "LAST"].includes(token)) {
          throw new ValidationError(
            `Invalid ORDER BY expression: unrecognized token '${token}'. Only ASC, DESC, NULLS FIRST, and NULLS LAST are permitted after the column name.`,
            "NATIVE_WINDOW_INVALID_ORDERBY",
          );
        }
      }
      if (!VALID_ORDER_MODIFIERS.test(restTokens.join(" "))) {
        throw new ValidationError(
          `Invalid ORDER BY modifier sequence '${restTokens.join(" ")}'. Expected optional ASC/DESC followed by optional NULLS FIRST/LAST.`,
          "NATIVE_WINDOW_INVALID_ORDERBY",
        );
      }
    }

    const resolvedCol = await validateColumnInTable(adapter, table, colCandidate);
    const quotedCol = quoteSingleIdentifier(resolvedCol);
    sanitizedParts.push(
      restTokens.length > 0 ? `${quotedCol} ${restTokens.join(" ")}` : quotedCol,
    );
  }

  if (validColumnCount === 0) {
    throw new ValidationError(
      "ORDER BY clause must contain at least one valid column",
      "INVALID_INPUT",
    );
  }

  return sanitizedParts.join(", ");
}

/**
 * Validate that column names referenced in a PARTITION BY clause exist in the table.
 */
export async function validatePartitionByColumns(
  adapter: NativeSqliteAdapter,
  table: string,
  partitionBy: string,
): Promise<string> {
  const masked = partitionBy.replace(/"[^"]*"|`[^`]*`|\[[^\]]*\]/g, "col");
  if (
    masked.trim().startsWith(",") ||
    masked.trim().endsWith(",") ||
    /,\s*,/.test(masked)
  ) {
    throw new ValidationError(
      `Invalid PARTITION BY expression: '${partitionBy}' contains empty column segments.`,
      "NATIVE_WINDOW_INVALID_PARTITIONBY",
    );
  }

  const columns = (partitionBy.match(/(?:[^,`"[]|"[^"]*"|`[^`]*`|\[[^\]]*\])+/g) ?? [])
    .map((c) => c.trim())
    .filter(Boolean);

  if (columns.length === 0) {
    throw new ValidationError(
      "PARTITION BY clause must contain at least one valid column",
      "INVALID_INPUT",
    );
  }

  const sanitizedCols: string[] = [];
  for (const col of columns) {
    const colName = col.replace(/^["`[]|["`\]]$/g, "");

    // Reject expression-like tokens (CWE-89 remediation parity with validateOrderByColumns)
    if (/[;()+*/]/.test(colName)) {
      throw new ValidationError(
        `Invalid PARTITION BY expression: '${colName}' contains disallowed characters. Only column names are permitted.`,
        "NATIVE_WINDOW_INVALID_PARTITIONBY",
      );
    }

    const resolvedCol = await validateColumnInTable(adapter, table, col);
    sanitizedCols.push(quoteSingleIdentifier(resolvedCol));
  }

  return sanitizedCols.join(", ");
}

/**
 * Helper to format column selection and omit long content columns by default
 */
export async function resolveSelectColumns(
  adapter: NativeSqliteAdapter,
  table: string,
  selectColumns: string[] | undefined,
  rankCol?: string,
  options?: { includeProjectedColumns?: boolean },
): Promise<{ columnList: string; hint?: string; projectedColumns?: string[] }> {
  const tableCheck = await validateWindowTableExists(adapter, table);
  const resolvedTable = tableCheck.table;
  const resolvedSchema = tableCheck.schema ?? null;

  if (selectColumns && selectColumns.length > 0) {
    const sanitizedCols: string[] = [];
    const projectedCols: string[] = [];
    const seenCols = new Set<string>();
    const addProjectedCol = (colName: string): void => {
      const lower = colName.toLowerCase();
      if (!seenCols.has(lower)) {
        seenCols.add(lower);
        projectedCols.push(colName);
      }
    };
    let hasWildcard = false;
    for (const c of selectColumns) {
      const trimmed = c.trim();
      const isWildcard =
        trimmed === "*" ||
        (!/["'`\]]\s*$/.test(trimmed) &&
          extractBareColumnName(
            trimmed,
            resolvedTable,
            resolvedSchema ?? undefined,
          ) === "*");
      if (isWildcard) {
        if (!hasWildcard) {
          hasWildcard = true;
          sanitizedCols.push("*");
        }
        continue;
      }
      const resolvedCol = await validateColumnInTable(adapter, table, trimmed);
      const lowerCol = resolvedCol.toLowerCase();
      if (seenCols.has(lowerCol)) continue;
      addProjectedCol(resolvedCol);
      if (ROWID_ALIASES.has(lowerCol)) {
        sanitizedCols.push(
          `${quoteSingleIdentifier(resolvedCol)} AS ${quoteSingleIdentifier(resolvedCol)}`,
        );
      } else {
        sanitizedCols.push(quoteSingleIdentifier(resolvedCol));
      }
    }
    if (options?.includeProjectedColumns && hasWildcard) {
      let wcInfo: { rows?: Record<string, unknown>[] } | undefined;
      try {
        wcInfo = await adapter.executeReadQuery(
          `SELECT name FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
          [resolvedTable, resolvedSchema],
        );
      } catch {
        // Ignore
      }
      if (!wcInfo?.rows || wcInfo.rows.length === 0) {
        try {
          wcInfo = await adapter.executeReadQuery(
            `SELECT name FROM pragma_table_xinfo(?) WHERE hidden != 1`,
            [resolvedTable],
          );
        } catch {
          // Ignore
        }
      }
      for (const r of wcInfo?.rows ?? []) {
        const name = rowString(r, "name");
        if (name !== "") addProjectedCol(name);
      }
    }
    return {
      columnList: sanitizedCols.join(", "),
      ...(options?.includeProjectedColumns && projectedCols.length > 0
        ? { projectedColumns: projectedCols }
        : {}),
    };
  }

  let tableInfo: { rows?: Record<string, unknown>[] } | undefined;
  try {
    tableInfo = await adapter.executeReadQuery(
      `SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
      [resolvedTable, resolvedSchema],
    );
  } catch {
    // Schema may not exist (e.g., table with literal dot)
  }
  if (!tableInfo?.rows || tableInfo.rows.length === 0) {
    try {
      tableInfo = await adapter.executeReadQuery(
        `SELECT * FROM pragma_table_xinfo(?) WHERE hidden != 1`,
        [resolvedTable],
      );
    } catch {
      // Ignore
    }
  }

  const TEXT_TYPES = new Set([
    "text",
    "blob",
    "clob",
    "varchar",
    "nvarchar",
    "char",
    "json",
    "jsonb",
  ]);
  const LONG_CONTENT_PATTERNS = [
    "description",
    "body",
    "bio",
    "content",
    "notes",
    "summary",
    "comment",
    "details",
    "html",
    "markdown",
    "text",
    "message",
    "payload",
    "raw",
    "data",
    "log",
    "blob",
    "doc",
    "json",
    "jsonb",
    "metadata",
    "embedding",
    "vector",
  ];

  const excluded: string[] = [];
  const included: string[] = [];

  const unquotedRankCol = rankCol ? unquoteIdentifier(rankCol).toLowerCase() : undefined;
  const normalizedRankCol = rankCol
    ? unquoteIdentifier(quoteTableColumn(rankCol, resolvedTable)).toLowerCase()
    : undefined;

  for (const c of tableInfo?.rows ?? []) {
    const colName = rowString(c, "name");
    const colType = rowString(c, "type").toLowerCase();
    const nameLower = colName.toLowerCase();

    const isText = [...TEXT_TYPES].some(
      (t) => colType === t || colType.startsWith(t),
    );
    const isRankCol =
      (unquotedRankCol !== undefined && nameLower === unquotedRankCol) ||
      (normalizedRankCol !== undefined && nameLower === normalizedRankCol);
    const isLongContent =
      LONG_CONTENT_PATTERNS.some(
        (p) =>
          nameLower === p ||
          nameLower.endsWith(`_${p}`) ||
          nameLower.startsWith(`${p}_`),
      ) ||
      colType === "blob" ||
      colType === "clob";

    if (isText && !isRankCol && isLongContent) {
      excluded.push(colName);
    } else {
      included.push(colName);
    }
  }

  if (included.length > 10) {
    throw new ValidationError(
      `Table '${table}' has too many columns (${included.length} remaining after text filtering). You must explicitly provide 'selectColumns' to prevent context window bloat.`,
      "INVALID_INPUT",
    );
  }

  if (excluded.length > 0) {
    if (included.length === 0) {
      throw new ValidationError(
        `All columns in table '${table}' were filtered out as long-content text/blob. You must explicitly provide 'selectColumns' to retrieve data.`,
        "INVALID_INPUT",
      );
    }
    return {
      columnList: included.map((c) => quoteSingleIdentifier(c)).join(", "),
      hint: `Excluded ${excluded.length} long-content column(s) (${excluded.join(", ")}) to reduce payload. Use selectColumns to override.`,
      ...(options?.includeProjectedColumns && included.length > 0
        ? { projectedColumns: included }
        : {}),
    };
  }

  return {
    columnList: "*",
    ...(options?.includeProjectedColumns && included.length > 0
      ? { projectedColumns: included }
      : {}),
  };
}

/**
 * Sanitize a PARTITION BY expression by validating each column reference.
 * Only allows comma-separated column names (no expressions).
 */
export function sanitizePartitionBy(
  partitionBy: string,
  resolvedTableName?: string,
): string {
  const columns = (partitionBy.match(/(?:[^,`"[]|"[^"]*"|`[^`]*`|\[[^\]]*\])+/g) ?? [])
    .map((c) => c.trim())
    .filter(Boolean);

  const sanitized: string[] = [];
  for (const col of columns) {
    if (resolvedTableName !== undefined) {
      sanitized.push(quoteTableColumn(col, resolvedTableName));
      continue;
    }
    const isQuoted = /^["`[].*["`\]]$/.test(col);
    if (isQuoted) {
      sanitized.push(quoteSingleIdentifier(unquoteIdentifier(col)));
    } else {
      const colName = col.replace(/^["`[]|["`\]]$/g, "");
      if (colName.includes(".")) {
        const segments = colName.split(".");
        for (const segment of segments) {
          quoteIdentifier(segment.replace(/^["`[]|["`\]]$/g, ""));
        }
        sanitized.push(segments.map((s) => quoteIdentifier(s.replace(/^["`[]|["`\]]$/g, ""))).join("."));
      } else {
        quoteIdentifier(colName);
        sanitized.push(quoteIdentifier(colName));
      }
    }
  }
  return sanitized.join(", ");
}

/**
 * Sanitize an ORDER BY expression by validating each column reference.
 * Preserves ASC/DESC and NULLS FIRST/LAST direction keywords.
 */
export function sanitizeOrderByExpr(
  orderBy: string,
  resolvedTableName?: string,
): string {
  const parts = orderBy.match(/(?:[^,`"[]|"[^"]*"|`[^`]*`|\[[^\]]*\])+/g) ?? [];
  const sanitized: string[] = [];
  for (const part of parts) {
    const tokens = part.trim().match(/(?:"[^"]*"|`[^`]*`|\[[^\]]*\]|\S)+/g) ?? [];
    const colToken = tokens[0];
    if (!colToken) continue;

    let sanitizedColName: string;
    if (resolvedTableName !== undefined) {
      sanitizedColName = quoteTableColumn(colToken, resolvedTableName);
    } else if (/^["`[].*["`\]]$/.test(colToken)) {
      sanitizedColName = quoteSingleIdentifier(unquoteIdentifier(colToken));
    } else {
      const colName = colToken.replace(/^["`[]|["`\]]$/g, "");
      if (colName.includes(".")) {
        const segments = colName.split(".");
        for (const segment of segments) {
          quoteIdentifier(segment.replace(/^["`[]|["`\]]$/g, ""));
        }
        sanitizedColName = segments.map((s) => quoteIdentifier(s.replace(/^["`[]|["`\]]$/g, ""))).join(".");
      } else {
        quoteIdentifier(colName);
        sanitizedColName = quoteIdentifier(colName);
      }
    }

    const keywords: string[] = [];
    for (let i = 1; i < tokens.length; i++) {
      const token = tokens[i]?.toUpperCase();
      if (token && ["ASC", "DESC", "NULLS", "FIRST", "LAST"].includes(token)) {
        keywords.push(token);
      }
    }

    if (keywords.length > 0) {
      sanitized.push(`${sanitizedColName} ${keywords.join(" ")}`);
    } else {
      sanitized.push(sanitizedColName);
    }
  }
  return sanitized.join(", ");
}

/**
 * Validate that a default value is a safe SQL literal (numeric or quoted string).
 * Rejects expressions, function calls, subqueries, and injection payloads.
 */
export function validateDefaultValue(value: string): void {
  // Allow numeric literals (integers and decimals, optionally negative)
  if (/^-?\d+(\.\d+)?$/.test(value)) return;

  // Allow single-quoted string literals (supports '' for escaped quotes)
  if (/^'(?:[^']|'')*'$/.test(value)) return;

  // Allow NULL, TRUE, FALSE keywords
  if (/^(NULL|TRUE|FALSE)$/i.test(value)) return;

  throw new ValidationError(
    `Invalid default value: '${value}'. Only numeric literals, single-quoted strings, or NULL/TRUE/FALSE are permitted.`,
    "NATIVE_WINDOW_INVALID_DEFAULT",
  );
}


/**
 * Numeric column types for validation.
 */
export const NUMERIC_TYPES = new Set([
  "integer",
  "int",
  "int2",
  "int4",
  "int8",
  "real",
  "float",
  "double",
  "numeric",
  "num",
  "decimal",
  "number",
  "smallint",
  "bigint",
  "tinyint",
  "mediumint",
  "boolean",
  "bool",
]);

/**
 * Check if a column type string matches a known numeric type.
 */
export function isNumericType(typeStr: string): boolean {
  const lower = typeStr.trim().toLowerCase();
  if (lower === "" || lower === "any") return true;
  const normalized = lower.replace(/^unsigned\s+/, "");
  if (normalized.startsWith("big int")) return true;
  return [...NUMERIC_TYPES].some(
    (nt) =>
      normalized === nt ||
      normalized.startsWith(`${nt}(`) ||
      normalized.startsWith(`${nt} `),
  );
}

/**
 * Validate that a column is a numeric type.
 */
export async function validateNumericColumn(
  adapter: NativeSqliteAdapter,
  tableNameRef: string,
  columnName: string,
): Promise<void> {
  const tableCheck = await validateWindowTableExists(adapter, tableNameRef);
  let resolvedColName: string | undefined;
  try {
    resolvedColName = await validateColumnInTable(
      adapter,
      tableNameRef,
      columnName,
    );
  } catch {
    resolvedColName = undefined;
  }

  let tableInfo: { rows?: Record<string, unknown>[] } | undefined;
  try {
    tableInfo = await adapter.executeReadQuery(
      `SELECT name, type FROM pragma_table_xinfo(?, ?)`,
      [tableCheck.table, tableCheck.schema ?? null],
    );
  } catch {
    // Schema may not exist (e.g., table with literal dot)
  }
  if (!tableInfo?.rows || tableInfo.rows.length === 0) {
    try {
      tableInfo = await adapter.executeReadQuery(
        `SELECT name, type FROM pragma_table_xinfo(?)`,
        [tableCheck.table],
      );
    } catch {
      // Ignore
    }
  }
  const columnMap = new Map(
    (tableInfo?.rows ?? []).map((c) => [
      rowString(c, "name").toLowerCase(),
      rowString(c, "type").toLowerCase(),
    ]),
  );
  if (columnMap.size === 0) {
    try {
      const desc = await adapter.describeTable(tableNameRef);
      for (const c of desc.columns ?? []) {
        columnMap.set(c.name.toLowerCase(), (c.type ?? "").toLowerCase());
      }
    } catch {
      // Ignore
    }
  }
  const colParsed = parseTableReference(columnName);
  const unquotedCol = unquoteIdentifier(columnName).toLowerCase();
  const prefix = `${tableCheck.table.toLowerCase()}.`;
  const parsedCol =
    unquotedCol.startsWith(prefix) && unquotedCol.length > prefix.length
      ? unquoteIdentifier(unquotedCol.slice(prefix.length))
      : colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
        ? colParsed.table.toLowerCase()
        : unquotedCol;
  const colType =
    (resolvedColName !== undefined
      ? columnMap.get(resolvedColName.toLowerCase())
      : undefined) ??
    columnMap.get(columnName.toLowerCase()) ??
    columnMap.get(unquotedCol) ??
    columnMap.get(parsedCol) ??
    "";

  if (!isNumericType(colType)) {
    throw new ValidationError(
      `Column '${columnName}' in table '${tableNameRef}' is not numeric (type: ${colType || "unknown"}). This operation requires a numeric column.`,
      "VALIDATION_ERROR",
      {
        suggestion:
          "Use numeric columns (INTEGER, REAL, FLOAT, etc.) for statistical analysis.",
        details: {
          resourceType: "column",
          resourceName: columnName,
          table: tableNameRef,
        },
      },
    );
  }
}

export function pickSafeWindowAlias(
  baseAlias: string,
  projectedColumns?: string[],
): string {
  const usedLower = new Set(
    (projectedColumns ?? []).map((c) => c.toLowerCase()),
  );
  let candidate = baseAlias;
  let suffix = 2;
  while (usedLower.has(candidate.toLowerCase())) {
    candidate = `${baseAlias}${String(suffix++)}`;
  }
  return candidate;
}
