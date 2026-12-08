/**
 * Helper Utilities for Database Storage Statistics (dbstat)
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
  parseTableReference,
} from "../../../../utils/index.js";
import type { DbStatInput } from "../../schemas/virtual.js";
import {
  isSpatialiteSystemTable,
  isSpatialiteSystemIndex,
} from "../core/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { validateAdminSchemaIdentifier } from "../admin/helpers.js";
import {
  isOuterQuoted,
  normalizeDbName,
  runDbStatCatalogQuery,
  resolveDbStatWithExplicitSchema,
  resolveDbStatWithoutExplicitSchema,
  finalizeDbStatTableName,
  type DbStatMutableTargetState,
} from "./dbstat-target-helpers.js";

export { normalizeDbName, runDbStatCatalogQuery };

export function validateDbStatInputs(
  input: DbStatInput,
  isCodeMode = false,
): string | undefined {
  if (input.table !== undefined) {
    const trimmedTarget = input.table.trim();
    const isTargetQuoted = isOuterQuoted(trimmedTarget);
    if (
      (!isTargetQuoted && /^\.+$/.test(trimmedTarget)) ||
      unquoteIdentifier(trimmedTarget).trim() === "" ||
      /^(""|''|``|\[\]|\s*["'`[][\s]*["'`\]])\./.test(trimmedTarget)
    ) {
      quoteSingleIdentifier("");
    }
    const rawUnquoted = unquoteIdentifier(input.table);
    quoteSingleIdentifier(rawUnquoted);
    const parsed = parseTableReference(input.table);
    if (parsed.schema !== undefined) {
      if (
        (!isTargetQuoted && /^\.+$/.test(parsed.table.trim())) ||
        parsed.table.trim() === "" ||
        (parsed.schema !== "" && parsed.schema.trim() === "")
      ) {
        quoteSingleIdentifier("");
      }
      quoteSingleIdentifier(parsed.table);
      if (parsed.schema !== "" || /^(""|''|``|\[\])\./.test(input.table.trim())) {
        quoteSingleIdentifier(parsed.schema);
      }
    }
  }
  if (input.schema !== undefined) {
    return isCodeMode && "table" in input && typeof input.table === "string"
      ? unquoteIdentifier(input.schema).trim()
      : validateAdminSchemaIdentifier(input.schema);
  }
  return undefined;
}

export interface ResolvedDbStatTarget {
  dbName: string;
  dbNameEscaped: string;
  tableName: string | undefined;
  effectiveTableInput: string | undefined;
  displayTable: string;
}

export function isDbStatSystemCatalogTable(
  tableName: string,
  dbName: string,
): boolean {
  const tableLower = tableName.toLowerCase();
  const dbLower = dbName.toLowerCase();
  if (
    tableLower === "sqlite_temp_master" ||
    tableLower === "sqlite_temp_schema"
  ) {
    return dbLower === "temp";
  }
  return tableLower === "sqlite_master" || tableLower === "sqlite_schema";
}

export async function checkDbStatTargetExists(
  adapter: SqliteAdapter,
  dbName: string,
  tableName: string,
  useReadQuery: boolean,
): Promise<{ exists: boolean; objType: string }> {
  if (isDbStatSystemCatalogTable(tableName, dbName)) {
    return { exists: true, objType: "table" };
  }
  const schemaPrefix =
    dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
  const sql = `SELECT name, type FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${tableName.replace(/'/g, "''")}' COLLATE NOCASE`;
  try {
    const check = useReadQuery
      ? await adapter.executeReadQuery(sql)
      : await runDbStatCatalogQuery(adapter, sql);
    const firstRow = check?.rows?.[0];
    if (firstRow) {
      return {
        exists: true,
        objType: rowString(firstRow, "type", "table"),
      };
    }
  } catch {
    // Table or schema lookup failed; report missing
  }
  return { exists: false, objType: "table" };
}

export async function resolveDbStatTarget(
  adapter: SqliteAdapter,
  input: DbStatInput,
  initialNormalizedSchema: string | undefined,
  isCodeMode = false,
): Promise<ResolvedDbStatTarget> {
  const state: DbStatMutableTargetState = {
    normalizedSchema: initialNormalizedSchema,
    hasExplicitSchema: initialNormalizedSchema !== undefined,
    dbName:
      initialNormalizedSchema !== undefined
        ? normalizeDbName(initialNormalizedSchema)
        : "main",
    tableName: input.table,
    effectiveTableInput: input.table,
    trimmedTarget: typeof input.table === "string" ? input.table.trim() : "",
    isTargetQuoted:
      typeof input.table === "string"
        ? isOuterQuoted(input.table.trim())
        : false,
    unquotedRaw:
      typeof input.table === "string" ? unquoteIdentifier(input.table) : "",
    parsed:
      typeof input.table === "string"
        ? parseTableReference(input.table)
        : { schema: undefined, table: "" },
    resolvedFromExactCheck: false,
  };

  if (typeof input.table === "string") {
    if (state.normalizedSchema !== undefined) {
      await resolveDbStatWithExplicitSchema(
        adapter,
        input,
        state.normalizedSchema,
        isCodeMode,
        state,
      );
    } else {
      await resolveDbStatWithoutExplicitSchema(adapter, isCodeMode, state);
    }
    await finalizeDbStatTableName(adapter, isCodeMode, state);
  }

  const dbNameEscaped = state.dbName.replace(/'/g, "''");
  const parsedInputTable =
    state.effectiveTableInput !== undefined
      ? parseTableReference(state.effectiveTableInput)
      : undefined;
  const displayTable =
    state.normalizedSchema !== undefined &&
    state.effectiveTableInput !== undefined
      ? parsedInputTable?.schema?.toLowerCase() ===
        state.normalizedSchema.toLowerCase()
        ? state.effectiveTableInput
        : `${state.normalizedSchema}.${state.effectiveTableInput}`
      : (state.effectiveTableInput ?? "unknown");

  return {
    dbName: state.dbName,
    dbNameEscaped,
    tableName: state.tableName,
    effectiveTableInput: state.effectiveTableInput,
    displayTable,
  };
}

const FTS_SHADOW_SUFFIXES = ["_content", "_segments", "_segdir", "_docsize", "_stat", "_data", "_idx", "_config", "_vocab"];
const RTREE_SHADOW_SUFFIXES = ["_node", "_rowid", "_parent"];

export async function buildAllowedDbStatTablesSql(
  adapter: SqliteAdapter,
  dbName: string,
): Promise<string> {
  const masterSchemaPrefix = dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
  const masterResult = await adapter.executeQuery(
    `SELECT name, sql FROM ${masterSchemaPrefix}sqlite_master WHERE type IN ('table', 'index')`,
  );
  const allNames = masterResult.rows?.map((r) => rowString(r, "name")) ?? [];

  const virtualTables =
    masterResult.rows?.filter((r) => typeof r["sql"] === "string" && r["sql"].toUpperCase().includes("VIRTUAL TABLE")) ?? [];

  const ftsVirtualTables = virtualTables
    .filter((r) => rowString(r, "sql").toUpperCase().includes("FTS"))
    .map((r) => rowString(r, "name"));

  const rtreeVirtualTables = virtualTables
    .filter((r) => rowString(r, "sql").toUpperCase().includes("RTREE") || rowString(r, "sql").toUpperCase().includes("GEOPOLY"))
    .map((r) => rowString(r, "name"));

  const shadowNames = new Set<string>();
  for (const vt of ftsVirtualTables) {
    for (const sfx of FTS_SHADOW_SUFFIXES) shadowNames.add(`${vt}${sfx}`);
  }
  for (const vt of rtreeVirtualTables) {
    for (const sfx of RTREE_SHADOW_SUFFIXES) shadowNames.add(`${vt}${sfx}`);
  }

  const allowedTables = allNames.filter((name) => {
    if (
      isSpatialiteSystemTable(name) ||
      isSpatialiteSystemIndex(name) ||
      name.startsWith("sqlite_") ||
      shadowNames.has(name)
    ) {
      return false;
    }
    return true;
  });

  if (allowedTables.length > 0) {
    const inClause = allowedTables.map((t) => `'${t.replace(/'/g, "''")}'`).join(", ");
    return ` WHERE name IN (${inClause})`;
  }
  return ` WHERE 1=0`;
}
