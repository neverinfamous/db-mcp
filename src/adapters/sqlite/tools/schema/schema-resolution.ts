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
import {
  isEntirelyQuotedIdentifier,
  validateTargetIdentifier,
} from "./system-filters.js";

export { resolveScopedTableRef } from "./schema-resolution-helpers.js";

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

function readSqlDelimitedSegmentEnd(
  sql: string,
  start: number,
  openCh: string,
): number {
  const closeCh = openCh === "[" ? "]" : openCh;
  let i = start + 1;
  while (i < sql.length) {
    if (sql[i] === closeCh) {
      if (closeCh !== "]" && sql[i + 1] === closeCh) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return sql.length;
}

function peekNextSqlTokenChar(sql: string, start: number): string {
  let i = start;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < sql.length && sql[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      const close = sql.indexOf("*/", i + 2);
      i = close === -1 ? sql.length : close + 2;
      continue;
    }
    return ch ?? "";
  }
  return "";
}

function isIdentStartChar(ch: string): boolean {
  return (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_";
}

function isIdentContChar(ch: string): boolean {
  return isIdentStartChar(ch) || (ch >= "0" && ch <= "9");
}

function formatDoubleQuotedProbeToken(
  sqlFragment: string,
  start: number,
  end: number,
  prevWordUpper: string,
): string {
  if (end <= start + 1 || sqlFragment[end - 1] !== '"') {
    return sqlFragment.slice(start, end);
  }
  const nextChar = peekNextSqlTokenChar(sqlFragment, end);
  if (nextChar === "(" || prevWordUpper === "COLLATE") {
    return sqlFragment.slice(start, end);
  }
  const unescaped = sqlFragment.slice(start + 1, end - 1).replace(/""/g, '"');
  return `\`${unescaped.replace(/`/g, "``")}\``;
}

/**
 * Rewrite double-quoted SQL identifier references to backtick-quoted identifiers
 * for EXPLAIN probes so SQLite backends with DQS_DDL enabled (e.g. sql.js WASM)
 * cannot silently treat nonexistent double-quoted columns as string literals.
 */
function rewriteDoubleQuotedIdentsToBackticks(sqlFragment: string): string {
  if (!sqlFragment.includes('"')) return sqlFragment;
  let out = "";
  let prevWordUpper = "";
  let prevCharWasDot = false;
  let i = 0;

  while (i < sqlFragment.length) {
    const ch = sqlFragment[i] ?? "";
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      out += ch;
      i++;
      continue;
    }
    if (ch === "'" || ch === "`" || ch === "[") {
      const end = readSqlDelimitedSegmentEnd(sqlFragment, i, ch);
      out += sqlFragment.slice(i, end);
      prevWordUpper = "";
      prevCharWasDot = false;
      i = end;
      continue;
    }
    if (ch === "-" && sqlFragment[i + 1] === "-") {
      let end = i + 2;
      while (end < sqlFragment.length && sqlFragment[end] !== "\n") end++;
      out += sqlFragment.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "/" && sqlFragment[i + 1] === "*") {
      const close = sqlFragment.indexOf("*/", i + 2);
      const end = close === -1 ? sqlFragment.length : close + 2;
      out += sqlFragment.slice(i, end);
      i = end;
      continue;
    }
    if (ch === '"') {
      const end = readSqlDelimitedSegmentEnd(sqlFragment, i, '"');
      out += formatDoubleQuotedProbeToken(sqlFragment, i, end, prevWordUpper);
      prevWordUpper = "";
      prevCharWasDot = false;
      i = end;
      continue;
    }
    if (isIdentStartChar(ch)) {
      let end = i + 1;
      while (end < sqlFragment.length && isIdentContChar(sqlFragment[end] ?? "")) end++;
      const word = sqlFragment.slice(i, end);
      out += word;
      prevWordUpper = prevCharWasDot ? "" : word.toUpperCase();
      prevCharWasDot = false;
      i = end;
      continue;
    }
    out += ch;
    prevCharWasDot = ch === ".";
    prevWordUpper = "";
    i++;
  }
  return out;
}

/**
 * Validate target columns, expressions, and partial-index WHERE conditions before
 * creating (or idempotently checking) an index. Rejects missing columns and
 * prevents SQLite DQS_DDL backends (sql.js WASM) from treating double-quoted
 * nonexistent column names as string literals.
 */
export async function validateIndexTarget(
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
    tableColumnsLower.size === 0 ||
    condition !== "" ||
    formattedColumns.some(
      (c) => c.columnName === undefined || /\bCOLLATE\b/i.test(c.sql),
    )
  ) {
    const colSqlList = rewriteDoubleQuotedIdentsToBackticks(
      formattedColumns.map((c) => c.sql).join(", "),
    );
    const strictCondition =
      condition !== "" ? rewriteDoubleQuotedIdentsToBackticks(condition) : "";
    const probeSql = `EXPLAIN CREATE INDEX ${quoteSingleIdentifier(targetSchema)}."__mcp_idx_probe__" ON ${quoteSingleIdentifier(actualTableName)} (${colSqlList})${strictCondition}`;
    await adapter.executeReadQuery(probeSql);
  }
}

export const validateExistingIndexTarget = validateIndexTarget;
