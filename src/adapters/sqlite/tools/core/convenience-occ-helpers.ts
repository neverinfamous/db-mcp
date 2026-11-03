import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ConfigurationError,
  ConflictError,
  formatHandlerError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { normalizeBindValue } from "./bind-values.js";

// =============================================================================
// Common Preprocessors
// =============================================================================

/**
 * Preprocess table parameters:
 * - Alias: tableName/name → table
 */
export function preprocessTableParams(input: unknown): unknown {
  const resolved = resolveAliases(input, {
    tableName: "table",
    table_name: "table",
    name: "table",
    tbl: "table",
    collection: "table",
    collectionName: "table",
    collection_name: "table",
    database: "schema",
    db: "schema",
    alias: "schema",
  });
  if (
    typeof resolved === "object" &&
    resolved !== null &&
    !Array.isArray(resolved)
  ) {
    const rawRecord = resolved as Record<string, unknown>;
    let record = rawRecord;
    const unpackedTbl =
      record["table"] instanceof Set ||
      Object.prototype.toString.call(record["table"]) === "[object Set]"
        ? Array.from(record["table"] as Iterable<unknown>)
        : record["table"];
    if (
      record["schema"] === undefined &&
      Array.isArray(unpackedTbl) &&
      unpackedTbl.length === 2 &&
      typeof unpackedTbl[0] === "string" &&
      typeof unpackedTbl[1] === "string"
    ) {
      if (record === rawRecord) record = { ...rawRecord };
      record["schema"] = unpackedTbl[0];
      record["table"] = unpackedTbl[1];
    }
    for (const k of ["schema", "table", "tableName"] as const) {
      const val =
        record[k] instanceof Set ||
        Object.prototype.toString.call(record[k]) === "[object Set]"
          ? Array.from(record[k] as Iterable<unknown>)
          : record[k];
      if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
        if (record === rawRecord) record = { ...rawRecord };
        record[k] = val[0];
      }
    }
    if (
      record["tableName"] !== undefined &&
      typeof record["tableName"] !== "string"
    ) {
      if (record === rawRecord) record = { ...rawRecord };
      delete record["tableName"];
    }
    if (
      typeof record["schema"] === "string" &&
      typeof record["table"] === "string" &&
      record["table"].trim() !== ""
    ) {
      const rawSchemaTrimmed = record["schema"].trim();
      const rawTableTrimmed = record["table"].trim();
      if (rawSchemaTrimmed === "") {
        return { ...record, table: `"".${rawTableTrimmed}` };
      }
      const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
      const rawTable = unquoteIdentifier(rawTableTrimmed);
      if (
        rawSchema.trim() === "" ||
        /^\.+$/.test(rawSchema.trim()) ||
        parseTableReference(rawSchemaTrimmed).schema !== undefined
      ) {
        return { ...record, table: `"".${rawTableTrimmed}` };
      }
      const parsed = parseTableReference(rawTableTrimmed);
      if (parsed.schema === undefined) {
        const isSimple =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema) &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable);
        return {
          ...record,
          table: isSimple
            ? `${rawSchema}.${rawTable}`
            : `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`,
        };
      }
      if (
        parsed.schema === "" ||
        parsed.schema.toLowerCase() !== rawSchema.toLowerCase()
      ) {
        return {
          ...record,
          table: `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`,
        };
      }
    }
    return record;
  }
  return resolved;
}

// =============================================================================
// Upsert OCC Version Helpers
// =============================================================================

export interface UpsertVersionColumnInspection {
  isVersioned: boolean;
  safeVersionCol: string;
  missingDefault: boolean;
  error?: ErrorResponse & { rowsAffected: number };
}

export async function inspectUpsertVersionColumn(
  adapter: SqliteAdapter,
  inputTable: string,
  table: string,
  schema: string,
  isDoNothing: boolean,
  expectedVersion: number | undefined,
): Promise<UpsertVersionColumnInspection> {
  let safeVersionCol = `"_version"`;
  let missingDefault = false;
  let isVersioned = false;
  try {
    const pragmaCheck = await adapter.executeReadQuery(
      `SELECT * FROM pragma_table_xinfo(?, ?) WHERE hidden != 1`,
      [table, schema],
    );
    const pragmaRows = pragmaCheck.rows ?? [];
    const versionColObj = pragmaRows.find(
      (col: Record<string, unknown>) =>
        String(col["name"]).toLowerCase() === "_version",
    );
    isVersioned = versionColObj !== undefined;
    if (versionColObj) {
      safeVersionCol = quoteSingleIdentifier(String(versionColObj["name"]));
      missingDefault =
        versionColObj["dflt_value"] === null ||
        versionColObj["dflt_value"] === undefined;
    }
    if (!isDoNothing || expectedVersion !== undefined) {
      if (versionColObj) {
        const hiddenFlag = Number(versionColObj["hidden"]);
        if (hiddenFlag === 2 || hiddenFlag === 3) {
          return {
            isVersioned,
            safeVersionCol,
            missingDefault,
            error: {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${inputTable}' has a generated '_version' column. OCC requires a standard writable integer '_version' column.`,
                ),
              ),
              rowsAffected: 0,
            },
          };
        }
        if (Number(versionColObj["pk"]) > 0) {
          return {
            isVersioned,
            safeVersionCol,
            missingDefault,
            error: {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${inputTable}' uses '_version' as a primary key column. OCC requires '_version' to be a non-primary-key integer column.`,
                ),
              ),
              rowsAffected: 0,
            },
          };
        }
        const colType =
          typeof versionColObj["type"] === "string"
            ? versionColObj["type"].toUpperCase()
            : "";
        if (
          colType !== "" &&
          !colType.includes("INT") &&
          colType !== "NUMERIC"
        ) {
          return {
            isVersioned,
            safeVersionCol,
            missingDefault,
            error: {
              ...formatHandlerError(
                new ConfigurationError(
                  `Table '${inputTable}' has a corrupted _version column (type is '${colType}', expected 'INTEGER').`,
                ),
              ),
              rowsAffected: 0,
            },
          };
        }
      }
      if (isVersioned && expectedVersion === undefined && !isDoNothing) {
        return {
          isVersioned,
          safeVersionCol,
          missingDefault,
          error: {
            ...formatHandlerError(
              new ConflictError(
                `expectedVersion is required when updating versioned table '${inputTable}'`,
                "CONFLICT_ERROR",
                {
                  conflictType: "missing_expected_version",
                  suggestion:
                    "Use sqlite_check_version to get the current version, then include expectedVersion in your request.",
                },
              ),
            ),
            rowsAffected: 0,
          },
        };
      }
      if (!isVersioned && expectedVersion !== undefined) {
        return {
          isVersioned,
          safeVersionCol,
          missingDefault,
          error: {
            ...formatHandlerError(
              new ConfigurationError(
                `Table '${inputTable}' does not appear to have versioning enabled (missing _version column).`,
              ),
            ),
            rowsAffected: 0,
          },
        };
      }
    }
  } catch {
    // Ignore pragma errors
  }
  return { isVersioned, safeVersionCol, missingDefault };
}

export async function checkUpsertVersionCorruption(
  adapter: SqliteAdapter,
  inputTable: string,
  safeTable: string,
  safeVersionCol: string,
  conflictColsLower: Set<string>,
  columnsLowerMap: Map<string, string>,
  safeColumnByLower: Map<string, string>,
  data: Record<string, unknown>,
  returnedRow?: Record<string, unknown>,
): Promise<ConfigurationError | null> {
  if (returnedRow) {
    const vKey = Object.keys(returnedRow).find(
      (k) => k.toLowerCase() === "_version",
    );
    const rawVer = vKey !== undefined ? returnedRow[vKey] : undefined;
    if (rawVer === null) {
      return new ConfigurationError(
        `Table '${inputTable}' has a corrupted _version column (value is NULL).`,
      );
    }
    if (
      rawVer !== undefined &&
      (typeof rawVer !== "number" || !Number.isSafeInteger(rawVer))
    ) {
      return new ConfigurationError(
        `Table '${inputTable}' has a corrupted _version column (expected integer number).`,
      );
    }
    return null;
  }

  const whereClauses: string[] = [];
  const whereParams: unknown[] = [];
  for (const lower of conflictColsLower) {
    const origKey = columnsLowerMap.get(lower);
    const safeCol = safeColumnByLower.get(lower);
    if (origKey !== undefined && safeCol !== undefined) {
      const boundVal = normalizeBindValue(data[origKey]);
      if (boundVal === null) {
        whereClauses.push(`${safeCol} IS NULL`);
      } else {
        whereClauses.push(`${safeCol} = ?`);
        whereParams.push(boundVal);
      }
    }
  }
  if (whereClauses.length === 0) return null;

  try {
    const checkRes = await adapter.executeReadQuery(
      `SELECT ${safeVersionCol} FROM ${safeTable} WHERE ${whereClauses.join(" AND ")} LIMIT 1`,
      whereParams,
    );
    const row = checkRes.rows?.[0];
    if (!row) return null;
    const vKey = Object.keys(row).find((k) => k.toLowerCase() === "_version");
    const rawVer = vKey !== undefined ? row[vKey] : undefined;
    if (rawVer === null) {
      return new ConfigurationError(
        `Table '${inputTable}' has a corrupted _version column (value is NULL).`,
      );
    }
    if (
      rawVer !== undefined &&
      (typeof rawVer !== "number" || !Number.isSafeInteger(rawVer))
    ) {
      return new ConfigurationError(
        `Table '${inputTable}' has a corrupted _version column (expected integer number).`,
      );
    }
  } catch {
    // Ignore read errors
  }
  return null;
}
