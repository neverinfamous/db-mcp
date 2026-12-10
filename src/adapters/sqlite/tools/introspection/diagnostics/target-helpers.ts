/**
 * Introspection Diagnostics Target & Index DDL Helpers
 *
 * Target table validation/resolution, virtual/shadow table detection,
 * and index DDL classification (unique, partial, column collations)
 * for `sqlite_index_audit`.
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import { isSpatialiteSystemTable } from "../../schema/tables.js";
import { extractVirtualTableModule } from "../../virtual/helpers.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { rowString, rowStringOrNull } from "../../../../../utils/row-accessors.js";
import {
  IDENT_RE,
  stripLeadingComments,
  maskSqlLiterals,
  readIdentAt,
  skipParensAt,
} from "./helpers.js";

export function isUniqueIndexSql(sqlDef: string | null): boolean {
  if (sqlDef === null || sqlDef === "") return true;
  return /^CREATE\s+UNIQUE\s+INDEX\b/i.test(stripSqlComments(sqlDef).trim());
}

export function isPartialIndexSql(sqlDef: string | null): boolean {
  if (sqlDef === null || sqlDef === "") return false;
  return /\)\s*WHERE\s+\S/i.test(maskSqlLiterals(sqlDef, true));
}

export function extractIndexColumnCollations(
  sqlDef: string | null,
  columnCount: number,
): string[] {
  const result = new Array<string>(columnCount).fill("binary");
  if (sqlDef === null || sqlDef === "" || columnCount === 0) return result;
  const masked = maskSqlLiterals(sqlDef, false);
  const maskedFull = maskSqlLiterals(sqlDef, true);
  const openIdx = maskedFull.indexOf("(");
  if (openIdx === -1) return result;
  const closeIdx = skipParensAt(masked, openIdx);
  const inner = masked.slice(openIdx + 1, Math.max(openIdx + 1, closeIdx - 1));
  const innerFull = maskedFull.slice(
    openIdx + 1,
    Math.max(openIdx + 1, closeIdx - 1),
  );
  const parts: { raw: string; masked: string }[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const m = IDENT_RE.exec(inner.slice(i));
    if (m !== null && m[4] === undefined) {
      i += m[0].length - 1;
      continue;
    }
    if (inner[i] === "(") depth++;
    else if (inner[i] === ")" && depth > 0) depth--;
    else if (inner[i] === "," && depth === 0) {
      parts.push({
        raw: inner.slice(start, i),
        masked: innerFull.slice(start, i),
      });
      start = i + 1;
    }
  }
  parts.push({ raw: inner.slice(start), masked: innerFull.slice(start) });
  for (let k = 0; k < Math.min(columnCount, parts.length); k++) {
    const part = parts[k];
    if (part === undefined) continue;
    const collKeywordMatch = /\bCOLLATE\s+/i.exec(part.masked);
    if (collKeywordMatch !== null) {
      const afterCollate = part.raw.slice(
        collKeywordMatch.index + collKeywordMatch[0].length,
      );
      const collIdent = readIdentAt(afterCollate, 0);
      if (collIdent !== null && collIdent.value.trim() !== "") {
        result[k] = collIdent.value.trim().toLowerCase();
      }
    }
  }
  return result;
}

function addVirtualTableShadows(
  virtualTables: Set<string>,
  shadowTables: Set<string>,
  name: string,
  cleanedSql: string,
): void {
  const lowerName = name.toLowerCase();
  virtualTables.add(name);
  virtualTables.add(lowerName);
  const moduleName = extractVirtualTableModule(cleanedSql).toLowerCase();
  if (moduleName.startsWith("fts")) {
    for (const s of [
      "_data",
      "_idx",
      "_content",
      "_docsize",
      "_config",
      "_segments",
      "_segdir",
      "_stat",
    ]) {
      shadowTables.add(`${name}${s}`);
      shadowTables.add(`${lowerName}${s}`);
    }
    return;
  }
  if (
    moduleName === "rtree" ||
    moduleName === "rtree_i32" ||
    moduleName === "geopoly"
  ) {
    for (const s of ["_node", "_parent", "_rowid"]) {
      shadowTables.add(`${name}${s}`);
      shadowTables.add(`${lowerName}${s}`);
    }
  }
}

/**
 * Identify virtual tables and FTS/R-Tree shadow tables in a schema.
 */
export async function collectVirtualAndShadowTables(
  adapter: SqliteAdapter,
  schemaPrefix = "",
): Promise<{ virtualTables: Set<string>; shadowTables: Set<string> }> {
  const virtualTables = new Set<string>();
  const shadowTables = new Set<string>();
  try {
    const sqlResult = await adapter.executeReadQuery(
      `SELECT name, sql FROM ${schemaPrefix}sqlite_master WHERE type = 'table'`,
    );
    for (const row of sqlResult.rows ?? []) {
      const sql = rowStringOrNull(row, "sql");
      const cleanedSql = sql !== null ? stripSqlComments(sql).trimStart() : null;
      if (
        cleanedSql !== null &&
        /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(cleanedSql)
      ) {
        addVirtualTableShadows(
          virtualTables,
          shadowTables,
          rowString(row, "name"),
          cleanedSql,
        );
      }
    }
  } catch {
    // Best-effort virtual/shadow table scan; return collected tables so far
  }
  return { virtualTables, shadowTables };
}

export type IndexAuditTargetResolution =
  | { ok: true; targetTable: string; schemaParam: string; schemaPrefix: string }
  | { ok: false; response: Record<string, unknown> };

function makeValidationError(
  error: string,
  suggestion?: string,
): IndexAuditTargetResolution {
  return {
    ok: false,
    response: {
      success: false,
      error,
      code: "VALIDATION_ERROR",
      category: "validation",
      ...(suggestion !== undefined ? { suggestion } : {}),
      recoverable: false,
    },
  };
}

function finalizeTargetRow(
  row: Record<string, unknown>,
  rawInput: string,
  schemaParam: string,
  schemaPrefix: string,
): IndexAuditTargetResolution {
  const entityType = rowString(row, "type");
  const canonicalName = rowString(row, "name");
  const sql = rowStringOrNull(row, "sql");
  if (entityType === "view") {
    return makeValidationError(
      `Cannot audit indexes on '${rawInput}': '${canonicalName}' is a view, not a table. Views cannot have indexes.`,
      "Views do not have indexes. Provide a table name instead.",
    );
  }
  if (
    sql !== null &&
    /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(stripLeadingComments(sql))
  ) {
    return makeValidationError(
      `Cannot audit indexes on '${rawInput}': '${canonicalName}' is a virtual table. Standard B-tree index auditing does not apply to virtual tables.`,
      "Virtual tables manage their own internal storage. Provide a standard B-tree table name instead.",
    );
  }
  return { ok: true, targetTable: canonicalName, schemaParam, schemaPrefix };
}

function makeTableNotFoundError(trimmed: string): IndexAuditTargetResolution {
  const tableNameStr =
    trimmed.length > 100 ? `${trimmed.substring(0, 97)}...` : trimmed;
  return {
    ok: false,
    response: {
      success: false,
      error: `Table '${tableNameStr}' does not exist`,
      code: "TABLE_NOT_FOUND",
      category: "resource",
      suggestion:
        "Table not found. Run sqlite_list_tables to see available tables.",
      recoverable: false,
    },
  };
}

async function loadAttachedSchemasMap(
  adapter: SqliteAdapter,
): Promise<Map<string, string>> {
  const attachedSchemas = new Map<string, string>([
    ["main", "main"],
    ["temp", "temp"],
  ]);
  try {
    const dbList = await adapter.executeReadQuery(`PRAGMA database_list`);
    for (const dbRow of dbList.rows ?? []) {
      const dbName = rowString(dbRow, "name");
      if (dbName !== "") attachedSchemas.set(dbName.toLowerCase(), dbName);
    }
  } catch {
    // Fallback to default main/temp attached-schema map when PRAGMA database_list is unavailable
  }
  return attachedSchemas;
}

async function resolveExplicitSchemaTarget(
  adapter: SqliteAdapter,
  trimmed: string,
  rawUnquoted: string,
  effectiveSchema: string | undefined,
  effectiveTable: string,
  explicitSchema: string,
): Promise<IndexAuditTargetResolution> {
  const explicitPrefix =
    explicitSchema.toLowerCase() === "main"
      ? "main."
      : `${quoteSingleIdentifier(explicitSchema)}.`;
  const literalCheck = await adapter.executeReadQuery(
    `SELECT type, name, sql FROM ${explicitPrefix}sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
    [rawUnquoted],
  );
  if ((literalCheck.rows?.length ?? 0) > 0 && literalCheck.rows?.[0]) {
    return finalizeTargetRow(
      literalCheck.rows[0],
      trimmed,
      explicitSchema,
      explicitPrefix,
    );
  }

  if (
    effectiveSchema !== undefined &&
    !trimmed.startsWith(".") &&
    effectiveTable.trim() !== ""
  ) {
    if (effectiveSchema.toLowerCase() === explicitSchema.toLowerCase()) {
      const qualCheck = await adapter.executeReadQuery(
        `SELECT type, name, sql FROM ${explicitPrefix}sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
        [effectiveTable],
      );
      if ((qualCheck.rows?.length ?? 0) > 0 && qualCheck.rows?.[0]) {
        return finalizeTargetRow(
          qualCheck.rows[0],
          trimmed,
          explicitSchema,
          explicitPrefix,
        );
      }
    } else {
      const attachedSchemas = await loadAttachedSchemasMap(adapter);
      if (attachedSchemas.has(effectiveSchema.toLowerCase())) {
        return makeValidationError(
          `Schema mismatch: table schema '${effectiveSchema}' does not match schema '${explicitSchema}'`,
        );
      }
    }
  }

  return makeTableNotFoundError(trimmed);
}

async function resolveImplicitSchemaTarget(
  adapter: SqliteAdapter,
  trimmed: string,
  rawUnquoted: string,
  parsedSchema: string | undefined,
  effectiveSchema: string | undefined,
  effectiveTable: string,
): Promise<IndexAuditTargetResolution> {
  const mainLiteralCheck = await adapter.executeReadQuery(
    `SELECT type, name, sql FROM main.sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
    [rawUnquoted],
  );
  if ((mainLiteralCheck.rows?.length ?? 0) > 0 && mainLiteralCheck.rows?.[0]) {
    return finalizeTargetRow(mainLiteralCheck.rows[0], trimmed, "main", "main.");
  }

  if (parsedSchema === undefined || trimmed.startsWith(".")) {
    try {
      const tempCheck = await adapter.executeReadQuery(
        `SELECT type, name, sql FROM "temp".sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
        [rawUnquoted],
      );
      if ((tempCheck.rows?.length ?? 0) > 0 && tempCheck.rows?.[0]) {
        return finalizeTargetRow(
          tempCheck.rows[0],
          trimmed,
          "temp",
          '"temp".',
        );
      }
    } catch {
      // Fallback to unresolved target when temp schema lookup fails
    }
  }

  if (
    effectiveSchema !== undefined &&
    !trimmed.startsWith(".") &&
    effectiveTable.trim() !== ""
  ) {
    const attachedSchemas = await loadAttachedSchemasMap(adapter);
    const canonicalSchema = attachedSchemas.get(effectiveSchema.toLowerCase());
    if (canonicalSchema !== undefined) {
      const prefix =
        canonicalSchema.toLowerCase() === "main"
          ? "main."
          : `${quoteSingleIdentifier(canonicalSchema)}.`;
      const schemaCheck = await adapter.executeReadQuery(
        `SELECT type, name, sql FROM ${prefix}sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
        [effectiveTable],
      );
      if ((schemaCheck.rows?.length ?? 0) > 0 && schemaCheck.rows?.[0]) {
        return finalizeTargetRow(
          schemaCheck.rows[0],
          trimmed,
          canonicalSchema,
          prefix,
        );
      }
    }
  }

  return makeTableNotFoundError(trimmed);
}

function validateAuditTargetSyntax(
  trimmed: string,
  truncated: string,
  rawUnquoted: string,
  parsed: { table: string; schema?: string },
  effectiveSchema: string | undefined,
  effectiveTable: string,
): IndexAuditTargetResolution | null {
  const hasEmptySchemaPrefix =
    parsed.schema?.trim() === "" && !trimmed.startsWith(".");
  if (
    trimmed.includes("\x00") ||
    rawUnquoted.trim() === "" ||
    rawUnquoted.length > 255 ||
    /^\.+$/.test(rawUnquoted.trim()) ||
    parsed.table.trim() === "" ||
    /^\.+$/.test(parsed.table.trim()) ||
    hasEmptySchemaPrefix
  ) {
    return makeValidationError(`Invalid table name '${truncated}'`);
  }

  const catalogTables = new Set([
    "sqlite_master",
    "sqlite_schema",
    "sqlite_temp_master",
    "sqlite_temp_schema",
  ]);
  if (
    catalogTables.has(rawUnquoted.toLowerCase()) ||
    (effectiveSchema !== undefined &&
      ["main", "temp"].includes(effectiveSchema.toLowerCase()) &&
      catalogTables.has(effectiveTable.toLowerCase()))
  ) {
    return makeValidationError(
      `Cannot audit indexes on internal SQLite catalog table '${rawUnquoted}'.`,
    );
  }
  return null;
}

export async function resolveIndexAuditTargetTable(
  adapter: SqliteAdapter,
  rawTable: string,
  explicitSchema?: string,
): Promise<IndexAuditTargetResolution> {
  const trimmed = rawTable.trim();
  if (trimmed === "") {
    return makeValidationError("table: Invalid input: cannot be empty string");
  }
  const truncated =
    trimmed.length > 50 ? `${trimmed.substring(0, 50)}...` : trimmed;
  const rawUnquoted = unquoteIdentifier(trimmed);
  let parsed: { table: string; schema?: string };
  try {
    parsed = parseTableReference(trimmed);
  } catch {
    return makeValidationError(`Invalid table name '${truncated}'`);
  }

  let innerParsed: { table: string; schema?: string } | undefined;
  if (
    parsed.schema === undefined &&
    rawUnquoted.includes(".") &&
    !rawUnquoted.startsWith(".")
  ) {
    try {
      innerParsed = parseTableReference(rawUnquoted);
    } catch {
      // Malformed nested table reference; keep outer parse result
    }
  }
  const effectiveSchema = parsed.schema ?? innerParsed?.schema;
  const effectiveTable =
    parsed.schema !== undefined
      ? parsed.table
      : (innerParsed?.table ?? parsed.table);

  const syntaxErr = validateAuditTargetSyntax(
    trimmed,
    truncated,
    rawUnquoted,
    parsed,
    effectiveSchema,
    effectiveTable,
  );
  if (syntaxErr !== null) return syntaxErr;

  if (explicitSchema !== undefined) {
    return resolveExplicitSchemaTarget(
      adapter,
      trimmed,
      rawUnquoted,
      effectiveSchema,
      effectiveTable,
      explicitSchema,
    );
  }

  return resolveImplicitSchemaTarget(
    adapter,
    trimmed,
    rawUnquoted,
    parsed.schema,
    effectiveSchema,
    effectiveTable,
  );
}

export function isExcludedSystemOrShadowTable(
  tableName: string,
  excludeSystem: boolean,
  virtualTables: Set<string>,
  shadowTables: Set<string>,
): boolean {
  const lower = tableName.toLowerCase();
  if (lower.startsWith("sqlite_") || lower.startsWith("_mcp_")) return true;
  if (virtualTables.has(lower) || shadowTables.has(lower)) return true;
  return excludeSystem && isSpatialiteSystemTable(tableName);
}
