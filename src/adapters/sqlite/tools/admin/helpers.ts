/**
 * Admin Tool Helpers
 *
 * Shared utilities and validation helpers for SQLite admin tools.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ValidationError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { rowString } from "../../../../utils/row-accessors.js";

export const ALLOWED_WRITE_PRAGMAS = new Set([
  "journal_mode",
  "synchronous",
  "temp_store",
  "mmap_size",
  "page_size",
  "busy_timeout",
  "cache_size",
  "wal_autocheckpoint",
  "foreign_keys",
]);

export const SENSITIVE_PRAGMAS = new Set([
  "key",
  "cipher_key",
  "hexkey",
  "rekey",
]);

export const ALLOWED_EMPTY_PRAGMAS = new Set([
  "foreign_key_check",
  "foreign_key_list",
  "index_list",
  "index_info",
  "table_info",
  "table_xinfo",
  "table_list",
  "incremental_vacuum",
]);

const VALID_JOURNAL_MODES = new Set([
  "delete",
  "truncate",
  "persist",
  "memory",
  "wal",
  "off",
]);

const VALID_SYNCHRONOUS_MODES = new Set([
  "0",
  "1",
  "2",
  "3",
  "off",
  "normal",
  "full",
  "extra",
]);

const VALID_TEMP_STORES = new Set([
  "0",
  "1",
  "2",
  "default",
  "file",
  "memory",
]);

const VALID_FOREIGN_KEYS = new Set([
  "0",
  "1",
  "true",
  "false",
  "on",
  "off",
  "yes",
  "no",
]);

const VALID_PAGE_SIZES = new Set([
  512, 1024, 2048, 4096, 8192, 16384, 32768, 65536,
]);

/**
 * Extract scalar, array, or rows from PRAGMA query result.
 */
export function getPragmaValue(
  rows: Record<string, unknown>[] | undefined,
  pragmaName: string,
): unknown {
  if (!rows || rows.length === 0 || !rows[0]) return undefined;

  const keys = Object.keys(rows[0]);
  const firstKey = keys[0];

  if (keys.length === 1 && firstKey !== undefined) {
    if (rows.length === 1) {
      return rows[0][firstKey];
    }
    return rows.map((r) => r[firstKey]);
  }

  const target = pragmaName.toLowerCase();

  let targetKey: string | undefined;
  for (const k of keys) {
    if (k.toLowerCase() === target) {
      targetKey = k;
      break;
    }
  }

  if (targetKey !== undefined) {
    const key = targetKey;
    if (rows.length === 1) {
      return rows[0][key];
    }
    return rows.map((r) => r[key]);
  }

  if (target === "function_list") {
    const hasBuiltinFlag = rows.some((r) => r["builtin"] === 1);
    const filtered = hasBuiltinFlag
      ? rows.filter((r) => r["builtin"] === 1)
      : rows;
    const seen = new Set<string>();
    const deduped: Record<string, unknown>[] = [];
    for (const r of filtered) {
      const fnName =
        typeof r["name"] === "string" ? r["name"].toLowerCase() : "";
      if (fnName === "" || !seen.has(fnName)) {
        if (fnName !== "") seen.add(fnName);
        deduped.push(r);
      }
    }
    return deduped;
  }

  return rows;
}

const MAX_INT32 = 2147483647;
const MIN_INT32 = -2147483648;

/**
 * Validate and format a PRAGMA write value for SQL execution.
 */
export function validateAndFormatPragmaValue(
  pragmaInput: string,
  basePragmaName: string,
  value: string | number | boolean,
): string | number {
  const rawTrimmed = typeof value === "string" ? value.trim() : "";
  const isBalancedQuoted =
    rawTrimmed.length >= 2 &&
    ((rawTrimmed.startsWith("'") &&
      rawTrimmed.endsWith("'") &&
      !rawTrimmed.slice(1, -1).includes("'")) ||
      (rawTrimmed.startsWith('"') &&
        rawTrimmed.endsWith('"') &&
        !rawTrimmed.slice(1, -1).includes('"')));
  const strTrimmed = isBalancedQuoted
    ? rawTrimmed.slice(1, -1).trim()
    : rawTrimmed;
  const strLower = strTrimmed.toLowerCase();

  switch (basePragmaName) {
    case "journal_mode": {
      if (typeof value !== "string" || !VALID_JOURNAL_MODES.has(strLower)) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be one of: DELETE, TRUNCATE, PERSIST, MEMORY, WAL, OFF`,
          "VALIDATION_ERROR",
          {
            suggestion:
              "Provide a valid journal_mode (e.g., 'WAL' or 'DELETE')",
          },
        );
      }
      return `'${strTrimmed}'`;
    }
    case "synchronous": {
      const isValidNum =
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 3;
      const isValidStr =
        typeof value === "string" && VALID_SYNCHRONOUS_MODES.has(strLower);
      if (!isValidNum && !isValidStr) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be 0-3 or one of: OFF, NORMAL, FULL, EXTRA`,
          "VALIDATION_ERROR",
          {
            suggestion:
              "Provide a valid synchronous mode (e.g., 'NORMAL', 'FULL', or 1)",
          },
        );
      }
      return typeof value === "number" ? value : `'${strTrimmed}'`;
    }
    case "temp_store": {
      const isValidNum =
        typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 2;
      const isValidStr =
        typeof value === "string" && VALID_TEMP_STORES.has(strLower);
      if (!isValidNum && !isValidStr) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be 0-2 or one of: DEFAULT, FILE, MEMORY`,
          "VALIDATION_ERROR",
          {
            suggestion:
              "Provide a valid temp_store mode (e.g., 'DEFAULT', 'FILE', or 'MEMORY')",
          },
        );
      }
      return typeof value === "number" ? value : `'${strTrimmed}'`;
    }
    case "foreign_keys": {
      if (typeof value === "boolean") {
        return value ? 1 : 0;
      }
      const isValidNum =
        typeof value === "number" && (value === 0 || value === 1);
      const isValidStr =
        typeof value === "string" && VALID_FOREIGN_KEYS.has(strLower);
      if (!isValidNum && !isValidStr) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be a boolean, 0, 1, 'ON', or 'OFF'`,
          "VALIDATION_ERROR",
          { suggestion: "Provide a boolean (true/false), 1/0, or 'ON'/'OFF'" },
        );
      }
      return typeof value === "number" ? value : `'${strTrimmed}'`;
    }
    case "page_size": {
      const numVal =
        typeof value === "number"
          ? value
          : typeof value === "string" && /^\d+$/.test(strTrimmed)
            ? Number(strTrimmed)
            : NaN;
      if (!Number.isSafeInteger(numVal) || !VALID_PAGE_SIZES.has(numVal)) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be a power of 2 between 512 and 65536`,
          "VALIDATION_ERROR",
          {
            suggestion:
              "Provide a valid page size (512, 1024, 2048, 4096, 8192, 16384, 32768, or 65536)",
          },
        );
      }
      return numVal;
    }
    case "mmap_size": {
      const numVal =
        typeof value === "number"
          ? value
          : typeof value === "string" && /^\d+$/.test(strTrimmed)
            ? Number(strTrimmed)
            : NaN;
      if (!Number.isSafeInteger(numVal) || numVal < 0) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be a non-negative integer`,
          "VALIDATION_ERROR",
          { suggestion: "Provide a non-negative integer value" },
        );
      }
      return numVal;
    }
    case "busy_timeout":
    case "wal_autocheckpoint": {
      const numVal =
        typeof value === "number"
          ? value
          : typeof value === "string" && /^\d+$/.test(strTrimmed)
            ? Number(strTrimmed)
            : NaN;
      if (!Number.isSafeInteger(numVal) || numVal < 0) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be a non-negative integer`,
          "VALIDATION_ERROR",
          { suggestion: "Provide a non-negative integer value" },
        );
      }
      if (numVal > MAX_INT32) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Exceeds maximum 32-bit signed integer (${MAX_INT32})`,
          "VALIDATION_ERROR",
          {
            suggestion: `Provide an integer between 0 and ${MAX_INT32}`,
          },
        );
      }
      return numVal;
    }
    case "cache_size":
    default: {
      const numVal =
        typeof value === "number"
          ? value
          : typeof value === "string" && /^-?\d+$/.test(strTrimmed)
            ? Number(strTrimmed)
            : NaN;
      if (!Number.isSafeInteger(numVal)) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be an integer`,
          "VALIDATION_ERROR",
          { suggestion: "Provide an integer value" },
        );
      }
      if (numVal < MIN_INT32 || numVal > MAX_INT32) {
        throw new ValidationError(
          `Invalid value for PRAGMA '${pragmaInput}'. Must be a 32-bit signed integer (${MIN_INT32} to ${MAX_INT32})`,
          "VALIDATION_ERROR",
          {
            suggestion: `Provide an integer between ${MIN_INT32} and ${MAX_INT32}`,
          },
        );
      }
      return numVal;
    }
  }
}

/**
 * Retrieve attached database names via PRAGMA database_list on the writer connection,
 * always ensuring "temp" and "main" are included.
 */
export async function getAttachedDatabaseNames(
  adapter: SqliteAdapter,
): Promise<string[]> {
  let dbNames: string[] = ["main", "temp"];
  try {
    const dbsResult = await adapter.executeQuery("PRAGMA database_list");
    const names = dbsResult.rows
      ? dbsResult.rows
          .map((r: Record<string, unknown>) => rowString(r, "name"))
          .filter(Boolean)
      : [];
    if (names.length > 0) {
      if (!names.some((n) => n.toLowerCase() === "temp")) {
        names.push("temp");
      }
      dbNames = names;
    }
  } catch {
    // fallback to ["main", "temp"]
  }
  return dbNames;
}

/**
 * Check if a table, index, or view literally exists in the specified database schema.
 */
export async function checkAdminObjectExistsInDb(
  adapter: SqliteAdapter,
  dbName: string,
  objectName: string,
): Promise<boolean> {
  try {
    const masterTable =
      dbName.toLowerCase() === "temp"
        ? "sqlite_temp_master"
        : dbName.toLowerCase() === "main"
          ? "sqlite_master"
          : `${quoteSingleIdentifier(dbName)}.sqlite_master`;
    const check = await adapter.executeQuery(
      `SELECT 1 FROM ${masterTable} WHERE type IN ('table', 'index', 'view') AND name = ? COLLATE NOCASE`,
      [objectName],
    );
    return (check.rows?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * Build the schema search order ("temp", "main", then attached databases).
 */
export function buildAdminSchemaSearchOrder(dbNames: string[]): string[] {
  const searchOrder: string[] = [];
  if (dbNames.some((n) => n.toLowerCase() === "temp")) {
    searchOrder.push("temp");
  }
  if (dbNames.some((n) => n.toLowerCase() === "main")) {
    searchOrder.push("main");
  }
  for (const name of dbNames) {
    if (name.toLowerCase() !== "temp" && name.toLowerCase() !== "main") {
      searchOrder.push(name);
    }
  }
  return searchOrder;
}

/**
 * Validate and normalize an admin schema/database identifier, rejecting empty,
 * whitespace-only, null-byte, or unquoted dot-bounded names.
 */
export function validateAdminSchemaIdentifier(schemaInput: string): string {
  const trimmed = schemaInput.trim();
  quoteSingleIdentifier(trimmed);

  const isQuoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"));

  if (!isQuoted && trimmed.includes(".")) {
    throw new ValidationError(
      `Invalid schema identifier "${schemaInput}": Schema name cannot contain an unquoted dot.`,
      "INVALID_IDENTIFIER",
      {
        suggestion:
          "Specify a valid schema name (e.g., 'main', 'temp', or an attached database alias).",
      },
    );
  }

  const clean = unquoteIdentifier(trimmed).trim();
  quoteSingleIdentifier(clean);
  return clean;
}

/**
 * Resolve a target table/index/view name and optional schema across main, temp,
 * and attached databases, supporting unquoted dotted and leading-dot identifiers.
 */
export async function resolveAdminTarget(
  adapter: SqliteAdapter,
  targetInput: string,
  schemaInput?: string,
): Promise<{
  targetSchema: string | undefined;
  actualTarget: string;
  displayTarget: string;
  resolvedTargetInput: string;
  dbNames: string[];
}> {
  const trimmedTarget = targetInput.trim();
  const isTargetQuoted =
    (trimmedTarget.startsWith('"') && trimmedTarget.endsWith('"')) ||
    (trimmedTarget.startsWith("'") && trimmedTarget.endsWith("'")) ||
    (trimmedTarget.startsWith("`") && trimmedTarget.endsWith("`")) ||
    (trimmedTarget.startsWith("[") && trimmedTarget.endsWith("]"));
  if (!isTargetQuoted && /^\.+$/.test(trimmedTarget)) {
    quoteSingleIdentifier("");
  }
  const rawUnquotedTarget = unquoteIdentifier(targetInput);
  quoteSingleIdentifier(rawUnquotedTarget.trim());
  const parsed = parseTableReference(targetInput);
  const parsedUnquoted =
    isTargetQuoted && parsed.schema === undefined
      ? parseTableReference(rawUnquotedTarget)
      : undefined;
  const hasQuotedQualifiedFallback =
    parsedUnquoted?.schema !== undefined &&
    parsedUnquoted.schema !== "" &&
    parsedUnquoted.table.trim() !== "" &&
    !/^\.+$/.test(parsedUnquoted.table.trim());
  if (parsed.schema !== undefined) {
    if (!isTargetQuoted && /^\.+$/.test(parsed.table.trim())) {
      quoteSingleIdentifier("");
    }
    quoteSingleIdentifier(parsed.table.trim());
    if (
      parsed.schema !== "" ||
      /^(""|''|``|\[\]|\s*["'`[][\s]*["'`\]])\./.test(trimmedTarget)
    ) {
      quoteSingleIdentifier(parsed.schema.trim());
    }
  }

  const dbNames = await getAttachedDatabaseNames(adapter);
  let targetSchema: string | undefined;
  let actualTarget: string;
  let displayTarget = targetInput;
  let resolvedTargetInput = targetInput;

  if (schemaInput !== undefined) {
    const candidateSchemaClean = unquoteIdentifier(schemaInput).trim();
    const matchedDb = dbNames.find(
      (n) => n.toLowerCase() === candidateSchemaClean.toLowerCase(),
    );
    if (matchedDb === undefined) {
      const targetLower = rawUnquotedTarget.trim().toLowerCase();
      let targetAsDb = dbNames.find(
        (n) =>
          n.toLowerCase() === targetLower &&
          n.toLowerCase() !== "main" &&
          n.toLowerCase() !== "temp",
      );
      if (
        targetAsDb === undefined &&
        (targetLower === "main" || targetLower === "temp") &&
        candidateSchemaClean !== "" &&
        (await checkAdminObjectExistsInDb(
          adapter,
          targetLower,
          candidateSchemaClean,
        ))
      ) {
        targetAsDb = targetLower;
      }
      if (targetAsDb !== undefined) {
        return resolveAdminTarget(adapter, schemaInput, targetAsDb);
      }
      if (candidateSchemaClean !== "" && rawUnquotedTarget.trim() !== "") {
        const searchOrder = buildAdminSchemaSearchOrder(dbNames);
        let schemaArgExistsAsObj = false;
        let targetArgExistsAsObj = false;
        for (const db of searchOrder) {
          if (
            await checkAdminObjectExistsInDb(adapter, db, candidateSchemaClean)
          ) {
            schemaArgExistsAsObj = true;
          }
          if (
            await checkAdminObjectExistsInDb(
              adapter,
              db,
              rawUnquotedTarget.trim(),
            )
          ) {
            targetArgExistsAsObj = true;
          }
        }
        if (schemaArgExistsAsObj && !targetArgExistsAsObj) {
          const swappedSchema = validateAdminSchemaIdentifier(targetInput);
          const swappedTarget = candidateSchemaClean;
          quoteSingleIdentifier(swappedTarget);
          return {
            targetSchema: swappedSchema,
            actualTarget: swappedTarget,
            displayTarget: `${swappedSchema}.${schemaInput}`,
            resolvedTargetInput: schemaInput,
            dbNames,
          };
        }
      }
    }
    const requestedSchema = validateAdminSchemaIdentifier(schemaInput);
    targetSchema = matchedDb ?? requestedSchema;
    if (parsed.schema?.toLowerCase() === requestedSchema.toLowerCase()) {
      const literalExists =
        matchedDb !== undefined &&
        (await checkAdminObjectExistsInDb(
          adapter,
          matchedDb,
          rawUnquotedTarget,
        ));
      actualTarget = literalExists ? rawUnquotedTarget : parsed.table;
    } else if (
      hasQuotedQualifiedFallback &&
      parsedUnquoted?.schema?.toLowerCase() === requestedSchema.toLowerCase()
    ) {
      quoteSingleIdentifier(parsedUnquoted.table.trim());
      const literalExists =
        matchedDb !== undefined &&
        (await checkAdminObjectExistsInDb(
          adapter,
          matchedDb,
          rawUnquotedTarget,
        ));
      actualTarget = literalExists ? rawUnquotedTarget : parsedUnquoted.table;
      displayTarget = literalExists
        ? `${requestedSchema}.${targetInput}`
        : `${requestedSchema}.${parsedUnquoted.table}`;
      if (!literalExists) {
        resolvedTargetInput = parsedUnquoted.table;
      }
    } else {
      actualTarget = rawUnquotedTarget;
      displayTarget = `${requestedSchema}.${targetInput}`;
    }
  } else if (parsed.schema !== undefined && parsed.schema !== "") {
    const matchedDb = dbNames.find(
      (n) => n.toLowerCase() === parsed.schema?.toLowerCase(),
    );
    if (matchedDb !== undefined) {
      const splitExists = await checkAdminObjectExistsInDb(
        adapter,
        matchedDb,
        parsed.table,
      );
      if (splitExists) {
        targetSchema = matchedDb;
        actualTarget = parsed.table;
      } else if (
        await checkAdminObjectExistsInDb(
          adapter,
          matchedDb,
          rawUnquotedTarget,
        )
      ) {
        const shadowedInTemp =
          matchedDb.toLowerCase() === "main" &&
          (await checkAdminObjectExistsInDb(
            adapter,
            "temp",
            rawUnquotedTarget,
          ));
        targetSchema =
          matchedDb.toLowerCase() === "main" && !shadowedInTemp
            ? undefined
            : matchedDb;
        actualTarget = rawUnquotedTarget;
      } else {
        const searchOrder = buildAdminSchemaSearchOrder(dbNames);
        let foundSchema: string | undefined;
        for (const schemaName of searchOrder) {
          if (
            await checkAdminObjectExistsInDb(
              adapter,
              schemaName,
              rawUnquotedTarget,
            )
          ) {
            foundSchema = schemaName;
            break;
          }
        }
        if (foundSchema !== undefined) {
          targetSchema =
            foundSchema.toLowerCase() === "main" ? undefined : foundSchema;
          actualTarget = rawUnquotedTarget;
        } else {
          targetSchema = matchedDb;
          actualTarget = parsed.table;
        }
      }
    } else {
      const searchOrder = buildAdminSchemaSearchOrder(dbNames);
      let foundSchema: string | undefined;
      for (const schemaName of searchOrder) {
        if (
          await checkAdminObjectExistsInDb(
            adapter,
            schemaName,
            rawUnquotedTarget,
          )
        ) {
          foundSchema = schemaName;
          break;
        }
      }

      if (foundSchema !== undefined) {
        targetSchema =
          foundSchema.toLowerCase() === "main" ? undefined : foundSchema;
        actualTarget = rawUnquotedTarget;
      } else {
        targetSchema = parsed.schema;
        actualTarget = parsed.table;
      }
    }
  } else if (hasQuotedQualifiedFallback && parsedUnquoted?.schema !== undefined) {
    const searchOrder = buildAdminSchemaSearchOrder(dbNames);
    let foundSchema: string | undefined;
    for (const schemaName of searchOrder) {
      if (
        await checkAdminObjectExistsInDb(
          adapter,
          schemaName,
          rawUnquotedTarget,
        )
      ) {
        foundSchema = schemaName;
        break;
      }
    }
    if (foundSchema !== undefined) {
      targetSchema =
        foundSchema.toLowerCase() === "main" ? undefined : foundSchema;
      actualTarget = rawUnquotedTarget;
    } else {
      const matchedDb = dbNames.find(
        (n) => n.toLowerCase() === parsedUnquoted.schema?.toLowerCase(),
      );
      if (matchedDb !== undefined) {
        quoteSingleIdentifier(parsedUnquoted.table.trim());
        targetSchema = matchedDb;
        actualTarget = parsedUnquoted.table;
        displayTarget = rawUnquotedTarget;
        resolvedTargetInput = parsedUnquoted.table;
      } else {
        targetSchema = undefined;
        actualTarget = rawUnquotedTarget;
      }
    }
  } else {
    targetSchema = undefined;
    actualTarget =
      parsed.schema === "" ? rawUnquotedTarget : parsed.table;
  }

  quoteSingleIdentifier(actualTarget.trim());

  return {
    targetSchema,
    actualTarget,
    displayTarget,
    resolvedTargetInput,
    dbNames,
  };
}

/**
 * Enrich resource error details with the appropriate database or table resourceName.
 */
export function enrichAdminResourceError(
  response: ErrorResponse,
  params: unknown,
  resolvedTargetInput?: string,
): void {
  if (
    response.category !== "resource" &&
    response.code !== "DATABASE_ALREADY_ATTACHED"
  ) {
    return;
  }

  const pickNonEmptyStr = (obj: object, key: string): string | undefined => {
    if (!(key in obj)) return undefined;
    const v: unknown = Reflect.get(obj, key);
    return typeof v === "string" && v.trim() !== "" ? v : undefined;
  };

  const target =
    resolvedTargetInput ??
    (typeof params === "object" && params !== null
      ? pickNonEmptyStr(params, "tableName") ??
        pickNonEmptyStr(params, "table_name") ??
        pickNonEmptyStr(params, "table") ??
        pickNonEmptyStr(params, "tbl") ??
        pickNonEmptyStr(params, "target") ??
        pickNonEmptyStr(params, "index") ??
        pickNonEmptyStr(params, "indexName") ??
        pickNonEmptyStr(params, "index_name") ??
        pickNonEmptyStr(params, "name") ??
        pickNonEmptyStr(params, "collation") ??
        pickNonEmptyStr(params, "pragma") ??
        pickNonEmptyStr(params, "setting")
      : undefined);

  const schemaParam =
    typeof params === "object" && params !== null
      ? pickNonEmptyStr(params, "schema") ??
        pickNonEmptyStr(params, "database") ??
        pickNonEmptyStr(params, "db") ??
        pickNonEmptyStr(params, "alias")
      : undefined;

  if (
    response.code === "DATABASE_NOT_FOUND" ||
    response.code === "DATABASE_ALREADY_ATTACHED" ||
    response.code === "TOO_MANY_ATTACHED_DATABASES" ||
    response.code === "DATABASE_OPEN_FAILED" ||
    response.code === "DB_LOCKED"
  ) {
    const errDbMatch =
      response.code === "DATABASE_NOT_FOUND" &&
      typeof response.error === "string"
        ? /unknown database\s+["']([^"']+)["']/i.exec(response.error)
        : null;
    const dbResource =
      errDbMatch?.[1] !== undefined && errDbMatch[1].trim() !== ""
        ? errDbMatch[1].trim()
        : schemaParam !== undefined
          ? unquoteIdentifier(schemaParam.trim()).trim()
          : target !== undefined
            ? parseTableReference(target.trim()).schema?.trim() ||
              unquoteIdentifier(target.trim()).trim()
            : undefined;
    if (
      dbResource !== undefined &&
      dbResource !== "" &&
      (response.code === "DATABASE_NOT_FOUND" ||
        response.details?.["resourceName"] === undefined ||
        response.details?.["resourceName"] === "unknown")
    ) {
      response.details = {
        ...response.details,
        resourceType: "database",
        resourceName: dbResource,
      };
    }
  } else if (
    target !== undefined &&
    response.code !== "FILE_NOT_FOUND" &&
    response.details?.["resourceType"] !== "file"
  ) {
    const existingResource =
      typeof response.details?.["resourceName"] === "string"
        ? response.details["resourceName"]
        : undefined;
    const unquotedSchema =
      schemaParam !== undefined
        ? unquoteIdentifier(schemaParam.trim()).trim()
        : undefined;
    const isSwappedSchemaTarget =
      resolvedTargetInput === undefined &&
      existingResource !== undefined &&
      schemaParam !== undefined &&
      unquotedSchema !== undefined &&
      (existingResource === schemaParam.trim() ||
        existingResource === unquotedSchema ||
        existingResource.toLowerCase().endsWith(`.${unquotedSchema.toLowerCase()}`));
    response.details = {
      ...response.details,
      resourceName: isSwappedSchemaTarget ? schemaParam.trim() : target,
    };
  }
}
