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
import { isRecord } from "../../../../utils/type-guards.js";

// =============================================================================
// Common Preprocessors
// =============================================================================

function isSetIterable(val: unknown): val is Iterable<unknown> {
  return (
    typeof val === "object" &&
    val !== null &&
    (val instanceof Set ||
      Object.prototype.toString.call(val) === "[object Set]") &&
    Symbol.iterator in val &&
    typeof Reflect.get(val, Symbol.iterator) === "function"
  );
}

function coerceSetValue(val: unknown): unknown {
  return isSetIterable(val) ? Array.from(val) : val;
}

function qualifyRecordSchemaAndTable(
  record: Record<string, unknown>,
): Record<string, unknown> {
  if (
    typeof record["schema"] !== "string" ||
    typeof record["table"] !== "string" ||
    record["table"].trim() === ""
  ) {
    return record;
  }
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
  return record;
}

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
  if (!isRecord(resolved)) return resolved;

  let record = resolved;
  const ensureMutable = (): Record<string, unknown> => {
    if (record === resolved) record = { ...resolved };
    return record;
  };

  const unpackedTbl = coerceSetValue(record["table"]);
  if (
    record["schema"] === undefined &&
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    const target = ensureMutable();
    target["schema"] = unpackedTbl[0];
    target["table"] = unpackedTbl[1];
  }
  for (const k of ["schema", "table", "tableName"] as const) {
    const val = coerceSetValue(record[k]);
    if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
      ensureMutable()[k] = val[0];
    }
  }
  if (
    record["tableName"] !== undefined &&
    typeof record["tableName"] !== "string"
  ) {
    ensureMutable()["tableName"] = undefined;
  }
  return qualifyRecordSchemaAndTable(record);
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

function validateVersionColumnShape(
  versionColObj: Record<string, unknown>,
  inputTable: string,
): ConfigurationError | null {
  const hiddenFlag = Number(versionColObj["hidden"]);
  if (hiddenFlag === 2 || hiddenFlag === 3) {
    return new ConfigurationError(
      `Table '${inputTable}' has a generated '_version' column. OCC requires a standard writable integer '_version' column.`,
    );
  }
  if (Number(versionColObj["pk"]) > 0) {
    return new ConfigurationError(
      `Table '${inputTable}' uses '_version' as a primary key column. OCC requires '_version' to be a non-primary-key integer column.`,
    );
  }
  const colType =
    typeof versionColObj["type"] === "string"
      ? versionColObj["type"].toUpperCase()
      : "";
  if (colType !== "" && !colType.includes("INT") && colType !== "NUMERIC") {
    return new ConfigurationError(
      `Table '${inputTable}' has a corrupted _version column (type is '${colType}', expected 'INTEGER').`,
    );
  }
  return null;
}

function validateVersionColumnRequirements(
  versionColObj: Record<string, unknown> | undefined,
  inputTable: string,
  isVersioned: boolean,
  isDoNothing: boolean,
  expectedVersion: number | undefined,
): ErrorResponse & { rowsAffected: number } | undefined {
  if (isDoNothing && expectedVersion === undefined) return undefined;

  if (versionColObj) {
    const shapeErr = validateVersionColumnShape(versionColObj, inputTable);
    if (shapeErr !== null) {
      return { ...formatHandlerError(shapeErr), rowsAffected: 0 };
    }
  }
  if (isVersioned && expectedVersion === undefined && !isDoNothing) {
    return {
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
    };
  }
  if (!isVersioned && expectedVersion !== undefined) {
    return {
      ...formatHandlerError(
        new ConfigurationError(
          `Table '${inputTable}' does not appear to have versioning enabled (missing _version column).`,
        ),
      ),
      rowsAffected: 0,
    };
  }
  return undefined;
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
    const isVersioned = versionColObj !== undefined;
    if (versionColObj) {
      safeVersionCol = quoteSingleIdentifier(String(versionColObj["name"]));
      missingDefault =
        versionColObj["dflt_value"] === null ||
        versionColObj["dflt_value"] === undefined;
    }
    const reqErr = validateVersionColumnRequirements(
      versionColObj,
      inputTable,
      isVersioned,
      isDoNothing,
      expectedVersion,
    );
    if (reqErr !== undefined) {
      return { isVersioned, safeVersionCol, missingDefault, error: reqErr };
    }
    return { isVersioned, safeVersionCol, missingDefault };
  } catch (error: unknown) {
    return {
      isVersioned: false,
      safeVersionCol,
      missingDefault: false,
      error: { ...formatHandlerError(error), rowsAffected: 0 },
    };
  }
}

function checkVersionCellValue(
  row: Record<string, unknown>,
  inputTable: string,
): ConfigurationError | null {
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
  return null;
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
    return checkVersionCellValue(returnedRow, inputTable);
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
    return row ? checkVersionCellValue(row, inputTable) : null;
  } catch {
    // Ignore read errors
    return null;
  }
}
