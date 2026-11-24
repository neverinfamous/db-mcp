/**
 * Graph & Introspection Target Resolution & Alias Mapping
 *
 * Parameter alias normalization (`mapStrictAliases`) and target table
 * validation/resolution (`resolveGraphTargetTable`) for graph and analysis tools.
 */

import { isMap, isSet } from "node:util/types";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { parseTableReference, unquoteIdentifier } from "../../../../../utils/index.js";
import { rowString } from "../../../../../utils/row-accessors.js";

function isUnsetCanonical(val: unknown): boolean {
  if (val === undefined || val === null) return true;
  if (typeof val === "string") {
    return val.trim().replace(/^([`"'])(.*)\1$/, "$2").trim() === "";
  }
  if (Array.isArray(val)) return val.length === 0;
  if (isSet(val)) return val.size === 0;
  if (isMap(val)) return val.size === 0;
  if (
    typeof val === "object" &&
    Object.prototype.toString.call(val) === "[object Object]"
  ) {
    return Object.keys(val).length === 0;
  }
  return false;
}

function coerceIncludeSystemValue(rawInclude: unknown): unknown {
  if (typeof rawInclude === "boolean") return !rawInclude;
  if (
    typeof rawInclude === "number" &&
    (rawInclude === 1 || rawInclude === 0)
  ) {
    return rawInclude === 0;
  }
  if (
    typeof rawInclude === "bigint" &&
    (rawInclude === 1n || rawInclude === 0n)
  ) {
    return rawInclude === 0n;
  }
  if (typeof rawInclude === "string") {
    const lower = rawInclude
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "true" || lower === "1") return false;
    if (lower === "false" || lower === "0") return true;
  }
  return rawInclude;
}

function applyIncludeSystemAlias(obj: Record<string, unknown>): void {
  const includeKeys = [
    "includeSystemTables",
    "includeSystem",
    "include_system_tables",
    "include_system",
  ];
  let rawInclude: unknown;
  for (const k of includeKeys) {
    if (k in obj) {
      if (rawInclude === undefined) rawInclude = obj[k];
      Reflect.deleteProperty(obj, k);
    }
  }
  if (
    (obj["excludeSystemTables"] === undefined ||
      obj["excludeSystemTables"] === null) &&
    rawInclude !== undefined &&
    rawInclude !== null
  ) {
    obj["excludeSystemTables"] = coerceIncludeSystemValue(rawInclude);
  }
}

function applySchemaPrefixAlias(obj: Record<string, unknown>): void {
  const schemaKeys = ["schema", "database", "db", "alias"];
  let rawSchema: unknown;
  for (const k of schemaKeys) {
    if (k in obj) {
      if (rawSchema === undefined) rawSchema = obj[k];
      Reflect.deleteProperty(obj, k);
    }
  }
  if (typeof rawSchema !== "string") return;
  const cleanSchema = rawSchema
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim();
  if (cleanSchema === "" || cleanSchema.toLowerCase() === "main") return;
  if (typeof obj["table"] !== "string" || obj["table"].trim() === "") return;

  const trimmedTable = obj["table"].trim();
  const cleanTable = unquoteIdentifier(trimmedTable).trim();
  if (
    cleanTable.toLowerCase() === "main" &&
    cleanSchema.toLowerCase() !== "temp"
  ) {
    obj["table"] = rawSchema.trim();
  } else if (
    !trimmedTable.toLowerCase().startsWith(`${cleanSchema.toLowerCase()}.`)
  ) {
    obj["table"] = `${cleanSchema}.${trimmedTable}`;
  }
}

export function mapStrictAliases(
  params: unknown,
  aliasMap: Record<string, string>,
): unknown {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return params;
  }
  if (
    isSet(params) ||
    Object.prototype.toString.call(params) === "[object Set]" ||
    ArrayBuffer.isView(params) ||
    params instanceof ArrayBuffer
  ) {
    return params;
  }
  const obj: Record<string, unknown> = isMap(params)
    ? Object.fromEntries(
        Array.from(params.entries(), ([k, v]) => [String(k), v]),
      )
    : { ...params };

  for (const [alias, canonical] of Object.entries(aliasMap)) {
    if (!(alias in obj)) continue;
    if (
      isUnsetCanonical(obj[canonical]) &&
      obj[alias] !== null &&
      obj[alias] !== undefined
    ) {
      obj[canonical] = obj[alias];
    }
    Reflect.deleteProperty(obj, alias);
  }

  applyIncludeSystemAlias(obj);
  if (!Object.values(aliasMap).includes("schema")) {
    applySchemaPrefixAlias(obj);
  }
  return obj;
}

export type TargetTableResolution =
  | { ok: true; canonicalName: string }
  | { ok: false; response: Record<string, unknown> };

function validateGraphTargetSyntax(
  trimmed: string,
  rawUnquoted: string,
  parsed: { table: string; schema?: string },
): TargetTableResolution | null {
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
    const truncated =
      trimmed.length > 50 ? `${trimmed.substring(0, 50)}...` : trimmed;
    return {
      ok: false,
      response: {
        success: false,
        error: `Invalid table name '${truncated}'`,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      },
    };
  }

  const catalogTables = new Set([
    "sqlite_master",
    "sqlite_schema",
    "sqlite_temp_master",
    "sqlite_temp_schema",
  ]);
  if (
    catalogTables.has(rawUnquoted.toLowerCase()) ||
    (parsed.schema !== undefined &&
      ["main", "temp"].includes(parsed.schema.toLowerCase()) &&
      catalogTables.has(parsed.table.toLowerCase()))
  ) {
    return {
      ok: false,
      response: {
        success: false,
        error: `Table '${trimmed}' is excluded from results (internal SQLite catalog table). SQLite internal tables are always excluded.`,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      },
    };
  }
  return null;
}

async function queryGraphEntityRow(
  adapter: SqliteAdapter,
  rawUnquoted: string,
  parsed: { table: string; schema?: string },
): Promise<Record<string, unknown> | undefined> {
  const entitySql =
    "SELECT name, type FROM sqlite_master WHERE name=? COLLATE NOCASE ORDER BY CASE WHEN type='table' THEN 0 ELSE 1 END, CASE WHEN name=? THEN 0 ELSE 1 END";

  let entityCheck = await adapter.executeReadQuery(entitySql, [
    rawUnquoted,
    rawUnquoted,
  ]);
  if (
    (entityCheck.rows?.length ?? 0) === 0 &&
    parsed.schema?.toLowerCase() === "main"
  ) {
    entityCheck = await adapter.executeReadQuery(entitySql, [
      parsed.table,
      parsed.table,
    ]);
  }
  if (
    (entityCheck.rows?.length ?? 0) === 0 &&
    parsed.schema === undefined &&
    rawUnquoted.includes(".")
  ) {
    const innerParsed = parseTableReference(rawUnquoted);
    if (
      innerParsed.schema?.toLowerCase() === "main" &&
      innerParsed.table.trim() !== ""
    ) {
      entityCheck = await adapter.executeReadQuery(entitySql, [
        innerParsed.table,
        innerParsed.table,
      ]);
    }
  }
  return entityCheck.rows?.[0];
}

/**
 * Validate and resolve a target table name for graph tools (`dependency_graph` and `cascade_simulator`).
 */
export async function resolveGraphTargetTable(
  adapter: SqliteAdapter,
  rawTable: string,
  toolLabel: "Dependency graph" | "Cascade simulation" | "Constraint analysis",
): Promise<TargetTableResolution> {
  const trimmed = rawTable.trim();
  const rawUnquoted = unquoteIdentifier(trimmed);
  const parsed = parseTableReference(trimmed);
  const syntaxError = validateGraphTargetSyntax(trimmed, rawUnquoted, parsed);
  if (syntaxError !== null) return syntaxError;

  const firstRow = await queryGraphEntityRow(adapter, rawUnquoted, parsed);
  if (!firstRow) {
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

  const entityType = rowString(firstRow, "type");
  if (entityType !== "table") {
    return {
      ok: false,
      response: {
        success: false,
        error: `Entity '${trimmed}' is a ${entityType}. ${toolLabel} only supports tables.`,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      },
    };
  }

  return { ok: true, canonicalName: rowString(firstRow, "name") };
}
