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
  InvalidIdentifierError,
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { rowString } from "../../../../utils/row-accessors.js";

export {
  ALLOWED_WRITE_PRAGMAS,
  SENSITIVE_PRAGMAS,
  ALLOWED_EMPTY_PRAGMAS,
  getPragmaValue,
  validateAndFormatPragmaValue,
} from "./pragma-validation.js";

const isQuotedIdent = (s: string): boolean =>
  (s.startsWith('"') && s.endsWith('"')) ||
  (s.startsWith("'") && s.endsWith("'")) ||
  (s.startsWith("`") && s.endsWith("`")) ||
  (s.startsWith("[") && s.endsWith("]"));

const TARGET_PARAM_KEYS = [
  "tableName", "table_name", "table", "tbl", "target", "index",
  "indexName", "index_name", "name", "collation", "pragma", "setting",
];
const SCHEMA_PARAM_KEYS = ["schema", "database", "db", "alias"];
const DB_ERROR_CODES = new Set([
  "DATABASE_NOT_FOUND", "DATABASE_ALREADY_ATTACHED",
  "TOO_MANY_ATTACHED_DATABASES", "DATABASE_OPEN_FAILED", "DB_LOCKED",
]);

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
    const names = (dbsResult.rows ?? [])
      .map((r: Record<string, unknown>) => rowString(r, "name"))
      .filter(Boolean);
    if (names.length > 0) {
      if (!names.some((n) => n.toLowerCase() === "temp")) names.push("temp");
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
  if (dbNames.some((n) => n.toLowerCase() === "temp")) searchOrder.push("temp");
  if (dbNames.some((n) => n.toLowerCase() === "main")) searchOrder.push("main");
  for (const name of dbNames) {
    if (name.toLowerCase() !== "temp" && name.toLowerCase() !== "main") {
      searchOrder.push(name);
    }
  }
  return searchOrder;
}

function quoteSchemaPartOrThrow(value: string, originalInput: string): void {
  try {
    quoteSingleIdentifier(value);
  } catch (e: unknown) {
    const reason =
      e instanceof InvalidIdentifierError
        ? e.reason
        : e instanceof Error
          ? e.message
          : String(e);
    throw new ValidationError(
      `Invalid schema identifier "${originalInput}": ${reason}`,
      "INVALID_IDENTIFIER",
      {
        suggestion:
          "Specify a valid schema name (e.g., 'main', 'temp', or an attached database alias).",
      },
    );
  }
}

/**
 * Validate and normalize an admin schema/database identifier, rejecting empty,
 * whitespace-only, null-byte, or unquoted dot-bounded names.
 */
export function validateAdminSchemaIdentifier(schemaInput: string): string {
  const trimmed = schemaInput.trim();
  quoteSchemaPartOrThrow(trimmed, schemaInput);

  if (!isQuotedIdent(trimmed) && trimmed.includes(".")) {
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
  quoteSchemaPartOrThrow(clean, schemaInput);
  return clean;
}

async function findObjectInSearchOrder(
  adapter: SqliteAdapter,
  dbNames: string[],
  objectName: string,
): Promise<string | undefined> {
  for (const schemaName of buildAdminSchemaSearchOrder(dbNames)) {
    if (await checkAdminObjectExistsInDb(adapter, schemaName, objectName)) {
      return schemaName;
    }
  }
  return undefined;
}

/**
 * Resolve a target table/index/view name and optional schema across main, temp,
 * and attached databases, supporting unquoted dotted and leading-dot identifiers.
 */
export async function resolveAdminTarget(
  adapter: SqliteAdapter,
  targetInput: string,
  schemaInput?: string,
  isCodeMode = true,
): Promise<{
  targetSchema: string | undefined;
  actualTarget: string;
  displayTarget: string;
  resolvedTargetInput: string;
  dbNames: string[];
}> {
  const trimmedTarget = targetInput.trim();
  const isTargetQuoted = isQuotedIdent(trimmedTarget);
  if (!isTargetQuoted && /^\.+$/.test(trimmedTarget)) quoteSingleIdentifier("");
  const rawUnquotedTarget = unquoteIdentifier(targetInput);
  quoteSingleIdentifier(rawUnquotedTarget.trim());
  const parsed = parseTableReference(targetInput);
  const parsedUnquoted =
    isTargetQuoted && parsed.schema === undefined
      ? parseTableReference(rawUnquotedTarget)
      : undefined;
  const hasQuotedQualifiedFallback =
    isCodeMode &&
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
    if (isCodeMode && matchedDb === undefined) {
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
        return resolveAdminTarget(adapter, schemaInput, targetAsDb, isCodeMode);
      }
      if (candidateSchemaClean !== "" && rawUnquotedTarget.trim() !== "") {
        const schemaExists =
          (await findObjectInSearchOrder(adapter, dbNames, candidateSchemaClean)) !== undefined;
        const targetExists =
          (await findObjectInSearchOrder(adapter, dbNames, rawUnquotedTarget.trim())) !== undefined;
        if (schemaExists && !targetExists) {
          const swappedSchema = validateAdminSchemaIdentifier(targetInput);
          quoteSingleIdentifier(candidateSchemaClean);
          return {
            targetSchema: swappedSchema,
            actualTarget: candidateSchemaClean,
            displayTarget: `${swappedSchema}.${schemaInput}`,
            resolvedTargetInput: schemaInput,
            dbNames,
          };
        }
      }
    }
    const requestedSchema = validateAdminSchemaIdentifier(schemaInput);
    targetSchema = matchedDb ?? requestedSchema;
    const isLiteralInDb = async (): Promise<boolean> =>
      matchedDb !== undefined &&
      (await checkAdminObjectExistsInDb(adapter, matchedDb, rawUnquotedTarget));
    if (parsed.schema?.toLowerCase() === requestedSchema.toLowerCase()) {
      actualTarget = (await isLiteralInDb()) ? rawUnquotedTarget : parsed.table;
    } else if (
      hasQuotedQualifiedFallback &&
      parsedUnquoted?.schema?.toLowerCase() === requestedSchema.toLowerCase()
    ) {
      quoteSingleIdentifier(parsedUnquoted.table.trim());
      const literalExists = await isLiteralInDb();
      actualTarget = literalExists ? rawUnquotedTarget : parsedUnquoted.table;
      displayTarget = literalExists
        ? `${requestedSchema}.${targetInput}`
        : `${requestedSchema}.${parsedUnquoted.table}`;
      if (!literalExists) resolvedTargetInput = parsedUnquoted.table;
    } else {
      actualTarget = rawUnquotedTarget;
      displayTarget = `${requestedSchema}.${targetInput}`;
    }
  } else if (parsed.schema !== undefined && parsed.schema !== "") {
    const matchedDb = dbNames.find(
      (n) => n.toLowerCase() === parsed.schema?.toLowerCase(),
    );
    if (matchedDb !== undefined) {
      if (await checkAdminObjectExistsInDb(adapter, matchedDb, parsed.table)) {
        targetSchema = matchedDb;
        actualTarget = parsed.table;
      } else if (
        await checkAdminObjectExistsInDb(adapter, matchedDb, rawUnquotedTarget)
      ) {
        const shadowedInTemp =
          matchedDb.toLowerCase() === "main" &&
          (await checkAdminObjectExistsInDb(adapter, "temp", rawUnquotedTarget));
        targetSchema =
          matchedDb.toLowerCase() === "main" && !shadowedInTemp
            ? undefined
            : matchedDb;
        actualTarget = rawUnquotedTarget;
      } else {
        const found = await findObjectInSearchOrder(adapter, dbNames, rawUnquotedTarget);
        targetSchema =
          found !== undefined
            ? found.toLowerCase() === "main" ? undefined : found
            : matchedDb;
        actualTarget = found !== undefined ? rawUnquotedTarget : parsed.table;
      }
    } else {
      const found = await findObjectInSearchOrder(adapter, dbNames, rawUnquotedTarget);
      targetSchema =
        found !== undefined
          ? found.toLowerCase() === "main" ? undefined : found
          : parsed.schema;
      actualTarget = found !== undefined ? rawUnquotedTarget : parsed.table;
    }
  } else if (hasQuotedQualifiedFallback && parsedUnquoted?.schema !== undefined) {
    const found = await findObjectInSearchOrder(adapter, dbNames, rawUnquotedTarget);
    if (found !== undefined) {
      targetSchema = found.toLowerCase() === "main" ? undefined : found;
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
    actualTarget = parsed.schema === "" ? rawUnquotedTarget : parsed.table;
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

  const pickNonEmptyStr = (obj: object, keys: string[]): string | undefined => {
    for (const key of keys) {
      if (key in obj) {
        const v: unknown = Reflect.get(obj, key);
        if (typeof v === "string" && v.trim() !== "") return v;
      }
    }
    return undefined;
  };

  const target =
    resolvedTargetInput ??
    (typeof params === "object" && params !== null
      ? pickNonEmptyStr(params, TARGET_PARAM_KEYS)
      : undefined);

  const schemaParam =
    typeof params === "object" && params !== null
      ? pickNonEmptyStr(params, SCHEMA_PARAM_KEYS)
      : undefined;

  if (response.code !== undefined && DB_ERROR_CODES.has(response.code)) {
    const errDbMatch =
      response.code === "DATABASE_NOT_FOUND" &&
      typeof response.error === "string"
        ? /unknown database\s+(['"]?)(.+?)\1$/i.exec(response.error)
        : null;
    const rawErrDb = errDbMatch?.[2]?.trim();
    const unescapedErrDb =
      rawErrDb !== undefined && rawErrDb !== ""
        ? errDbMatch?.[1] === '"'
          ? rawErrDb.replace(/""/g, '"')
          : errDbMatch?.[1] === "'"
            ? rawErrDb.replace(/''/g, "'")
            : rawErrDb
        : undefined;
    const dbResource =
      unescapedErrDb !== undefined && unescapedErrDb !== ""
        ? unescapedErrDb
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
        existingResource
          .toLowerCase()
          .endsWith(`.${unquotedSchema.toLowerCase()}`));
    response.details = {
      ...response.details,
      resourceName: isSwappedSchemaTarget ? schemaParam.trim() : target,
    };
  }
}
