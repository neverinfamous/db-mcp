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
import {
  buildAdminSchemaSearchOrder,
  checkAdminObjectExistsInDb,
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "../admin/helpers.js";

function isOuterQuoted(str: string): boolean {
  return (
    (str.startsWith('"') && str.endsWith('"')) ||
    (str.startsWith("'") && str.endsWith("'")) ||
    (str.startsWith("`") && str.endsWith("`")) ||
    (str.startsWith("[") && str.endsWith("]"))
  );
}

export function normalizeDbName(name: string): string {
  const lower = name.toLowerCase();
  if (lower === "main") return "main";
  if (lower === "temp") return "temp";
  return name;
}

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
        (parsed.schema !== undefined && parsed.schema !== "" && parsed.schema.trim() === "")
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

export async function runDbStatCatalogQuery(
  adapter: SqliteAdapter,
  sql: string,
): Promise<{ rows?: Record<string, unknown>[] } | undefined> {
  return (await adapter.executeQuery(sql)) ?? (await adapter.executeReadQuery(sql));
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
  let normalizedSchema = initialNormalizedSchema;
  let hasExplicitSchema = normalizedSchema !== undefined;
  let dbName = normalizedSchema !== undefined ? normalizeDbName(normalizedSchema) : "main";
  let tableName = input.table;
  let effectiveTableInput = input.table;

  if (typeof input.table === "string") {
    let trimmedTarget = input.table.trim();
    let isTargetQuoted = isOuterQuoted(trimmedTarget);
    let unquotedRaw = unquoteIdentifier(input.table);
    let parsed = parseTableReference(input.table);
    let resolvedFromExactCheck = false;

    if (normalizedSchema !== undefined) {
      const schemaLower = normalizedSchema.toLowerCase();
      const attachedDbs = await getAttachedDatabaseNames(adapter);
      const matchedSchemaDb = attachedDbs.find((d) => d.toLowerCase() === schemaLower);
      if (matchedSchemaDb !== undefined) {
        dbName = normalizeDbName(matchedSchemaDb);
      } else if (isCodeMode) {
        const targetLower = unquotedRaw.trim().toLowerCase();
        let targetAsDb = attachedDbs.find(
          (d) =>
            d.toLowerCase() === unquotedRaw.trim().toLowerCase() &&
            d.toLowerCase() !== "main" &&
            d.toLowerCase() !== "temp",
        );
        if (
          targetAsDb === undefined &&
          (targetLower === "main" || targetLower === "temp") &&
          normalizedSchema !== "" &&
          (await checkAdminObjectExistsInDb(adapter, targetLower, normalizedSchema))
        ) {
          targetAsDb = targetLower;
        }
        if (targetAsDb !== undefined) {
          const swappedTable = input.schema ?? normalizedSchema;
          effectiveTableInput = swappedTable;
          normalizedSchema = targetAsDb;
          dbName = normalizeDbName(targetAsDb);
          unquotedRaw = unquoteIdentifier(swappedTable);
          trimmedTarget = swappedTable.trim();
          isTargetQuoted = isOuterQuoted(trimmedTarget);
          parsed = parseTableReference(swappedTable);
          if ((!isTargetQuoted && /^\.+$/.test(trimmedTarget)) || unquotedRaw.trim() === "") {
            quoteSingleIdentifier("");
          }
          quoteSingleIdentifier(unquotedRaw.trim());
          if (parsed.schema !== undefined) {
            if ((!isTargetQuoted && /^\.+$/.test(parsed.table.trim())) || parsed.table.trim() === "") {
              quoteSingleIdentifier("");
            }
            quoteSingleIdentifier(parsed.table.trim());
            if (parsed.schema !== "" || /^(""|''|``|\[\]|\s*["'`[][\s]*["'`\]])\./.test(trimmedTarget)) {
              quoteSingleIdentifier(parsed.schema.trim());
            }
          }
        } else {
          const searchOrder = buildAdminSchemaSearchOrder(attachedDbs);
          let schemaParamExistsAsTable = false;
          let targetExistsAsTable = false;
          if (normalizedSchema !== "") {
            for (const sName of searchOrder) {
              if (!schemaParamExistsAsTable && (await checkAdminObjectExistsInDb(adapter, sName, normalizedSchema))) {
                schemaParamExistsAsTable = true;
              }
              if (
                !targetExistsAsTable &&
                unquotedRaw.trim() !== "" &&
                (await checkAdminObjectExistsInDb(adapter, sName, unquotedRaw.trim()))
              ) {
                targetExistsAsTable = true;
              }
            }
          }
          if (schemaParamExistsAsTable && !targetExistsAsTable) {
            const validatedSwappedSchema = validateAdminSchemaIdentifier(input.table);
            const swappedTable = input.schema ?? normalizedSchema;
            effectiveTableInput = swappedTable;
            normalizedSchema = validatedSwappedSchema;
            dbName = normalizeDbName(validatedSwappedSchema);
            unquotedRaw = unquoteIdentifier(swappedTable);
            trimmedTarget = swappedTable.trim();
            isTargetQuoted = isOuterQuoted(trimmedTarget);
            parsed = parseTableReference(swappedTable);
          } else {
            normalizedSchema = validateAdminSchemaIdentifier(input.schema ?? normalizedSchema);
          }
        }
      } else {
        normalizedSchema = validateAdminSchemaIdentifier(input.schema ?? normalizedSchema);
      }

      if (parsed.schema !== undefined && parsed.schema !== "" && parsed.schema.toLowerCase() === dbName.toLowerCase()) {
        const schemaPrefix = dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
        try {
          const literalCheck = await runDbStatCatalogQuery(
            adapter,
            `SELECT name FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${unquotedRaw.replace(/'/g, "''")}' COLLATE NOCASE`,
          );
          if (literalCheck?.rows && literalCheck.rows.length > 0) {
            tableName = rowString(literalCheck.rows[0], "name", unquotedRaw);
            resolvedFromExactCheck = true;
          } else {
            tableName = parsed.table;
          }
        } catch {
          tableName = parsed.table;
        }
      } else {
        tableName = unquotedRaw;
      }
    } else {
      let foundInTemp = false;
      try {
        const exactTempCheck = await runDbStatCatalogQuery(
          adapter,
          `SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'index', 'view') AND name='${unquotedRaw.replace(/'/g, "''")}' COLLATE NOCASE`,
        );
        if (exactTempCheck?.rows && exactTempCheck.rows.length > 0) {
          dbName = "temp";
          tableName = rowString(exactTempCheck.rows[0], "name", unquotedRaw);
          foundInTemp = true;
          resolvedFromExactCheck = true;
        }
      } catch {
        // Ignore
      }
      if (!foundInTemp) {
        const exactCheck = await runDbStatCatalogQuery(
          adapter,
          `SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${unquotedRaw.replace(/'/g, "''")}' COLLATE NOCASE`,
        );
        if (exactCheck?.rows && exactCheck.rows.length > 0) {
          tableName = rowString(exactCheck.rows[0], "name", unquotedRaw);
          resolvedFromExactCheck = true;
        } else {
          const attachedDbs = await getAttachedDatabaseNames(adapter);
          const matchedSchemaDb =
            parsed.schema !== undefined && parsed.schema !== ""
              ? attachedDbs.find((d) => d.toLowerCase() === parsed.schema?.toLowerCase())
              : undefined;

          if (matchedSchemaDb !== undefined) {
            hasExplicitSchema = true;
            dbName = normalizeDbName(matchedSchemaDb);
            tableName = parsed.table;
          } else {
            let foundInAttached = false;
            for (const candDb of attachedDbs) {
              if (candDb.toLowerCase() === "main" || candDb.toLowerCase() === "temp") continue;
              try {
                const extCheck = await runDbStatCatalogQuery(
                  adapter,
                  `SELECT name FROM ${quoteSingleIdentifier(candDb)}.sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${unquotedRaw.replace(/'/g, "''")}' COLLATE NOCASE`,
                );
                if (extCheck?.rows && extCheck.rows.length > 0) {
                  dbName = candDb;
                  tableName = rowString(extCheck.rows[0], "name", unquotedRaw);
                  foundInAttached = true;
                  resolvedFromExactCheck = true;
                  break;
                }
              } catch {
                // Ignore
              }
            }
            if (!foundInAttached) {
              if (parsed.schema !== undefined && parsed.schema !== "") {
                hasExplicitSchema = true;
                dbName = normalizeDbName(parsed.schema);
                tableName = parsed.table;
              } else {
                const matchedAttachedDb = isCodeMode
                  ? attachedDbs.find(
                      (d) =>
                        d.toLowerCase() === unquotedRaw.trim().toLowerCase() &&
                        d.toLowerCase() !== "main" &&
                        d.toLowerCase() !== "temp",
                    )
                  : undefined;
                if (matchedAttachedDb !== undefined) {
                  dbName = matchedAttachedDb;
                  tableName = undefined;
                  effectiveTableInput = undefined;
                } else {
                  tableName = unquotedRaw;
                }
              }
            }
          }
        }
      }
    }

    if (tableName !== undefined) {
      if (isCodeMode && !resolvedFromExactCheck && isTargetQuoted && parsed.schema === undefined) {
        const parsedUnquoted = parseTableReference(unquotedRaw);
        if (
          parsedUnquoted.schema !== undefined &&
          parsedUnquoted.schema !== "" &&
          parsedUnquoted.table.trim() !== "" &&
          !/^\.+$/.test(parsedUnquoted.table.trim())
        ) {
          if (normalizedSchema !== undefined) {
            if (
              parsedUnquoted.schema.toLowerCase() === dbName.toLowerCase() &&
              !(await checkAdminObjectExistsInDb(adapter, dbName, unquotedRaw))
            ) {
              quoteSingleIdentifier(parsedUnquoted.table.trim());
              tableName = parsedUnquoted.table;
              effectiveTableInput = parsedUnquoted.table;
            }
          } else {
            const attachedDbs = await getAttachedDatabaseNames(adapter);
            const matchedQuotedDb = attachedDbs.find((d) => d.toLowerCase() === parsedUnquoted.schema?.toLowerCase());
            if (matchedQuotedDb !== undefined) {
              quoteSingleIdentifier(parsedUnquoted.table.trim());
              hasExplicitSchema = true;
              dbName = normalizeDbName(matchedQuotedDb);
              tableName = parsedUnquoted.table;
              effectiveTableInput = unquotedRaw;
            }
          }
        }
      }
      const lowerTable = tableName.toLowerCase();
      if (lowerTable === "sqlite_temp_master" || lowerTable === "sqlite_temp_schema") {
        // [INVARIANT] Only auto-route bare sqlite_temp_* to `temp`; explicit `main.`/`ext.` requests must fail as missing.
        if (!hasExplicitSchema && dbName === "main") dbName = "temp";
        tableName = lowerTable;
      } else if (lowerTable === "sqlite_master" || lowerTable === "sqlite_schema") {
        tableName = lowerTable;
      } else if (!resolvedFromExactCheck) {
        const schemaPrefix = dbName === "main" ? "" : `${quoteSingleIdentifier(dbName)}.`;
        try {
          const schemaCheck = await runDbStatCatalogQuery(
            adapter,
            `SELECT name FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${tableName.replace(/'/g, "''")}' COLLATE NOCASE`,
          );
          if (schemaCheck?.rows && schemaCheck.rows.length > 0) {
            tableName = rowString(schemaCheck.rows[0], "name", tableName);
          }
        } catch {
          // Schema may not exist; handled below
        }
      }
    }
  }

  const dbNameEscaped = typeof dbName === "string" ? dbName.replace(/'/g, "''") : "main";
  const parsedInputTable = effectiveTableInput !== undefined ? parseTableReference(effectiveTableInput) : undefined;
  const displayTable =
    normalizedSchema !== undefined && effectiveTableInput !== undefined
      ? parsedInputTable?.schema?.toLowerCase() === normalizedSchema.toLowerCase()
        ? effectiveTableInput
        : `${normalizedSchema}.${effectiveTableInput}`
      : (effectiveTableInput ?? "unknown");

  return { dbName, dbNameEscaped, tableName, effectiveTableInput, displayTable };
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

  const allowedTables = allNames.filter((name) => {
    if (isSpatialiteSystemTable(name) || isSpatialiteSystemIndex(name) || name.startsWith("sqlite_")) {
      return false;
    }
    if (ftsVirtualTables.some((vt) => FTS_SHADOW_SUFFIXES.some((sfx) => name === `${vt}${sfx}`))) {
      return false;
    }
    if (rtreeVirtualTables.some((vt) => RTREE_SHADOW_SUFFIXES.some((sfx) => name === `${vt}${sfx}`))) {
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
