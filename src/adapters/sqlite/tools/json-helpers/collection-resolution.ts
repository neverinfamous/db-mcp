/**
 * JSON Collection Resolution Helpers
 *
 * Parameter normalization, attached-DB schema resolution, and column qualification
 * helpers for sqlite_create_json_collection.
 */

import {
  CreateJsonCollectionCodeModeValidationSchema,
  CreateJsonCollectionValidationSchema,
  INVALID_JSON_CORE_INPUT,
  preprocessCreateJsonCollectionInput,
  type CreateJsonCollectionInput,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
  parseTableReference,
} from "../../../../utils/index.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { databaseNotFoundError } from "../schema/system-filters.js";
import {
  foldExplicitCollectionSchema,
  formatQualifiedCollectionTable,
  resolveCollectionCol,
} from "./collection-col-helpers.js";

export { resolveCollectionCol };

async function matchAttachedOrSwappedCollectionAlias(
  adapter: SqliteAdapter,
  unwrappedParams: Record<string, unknown>,
  rawUnquoted: string,
  rawIdCol: string,
  parsedRef: ReturnType<typeof parseTableReference>,
): Promise<unknown> {
  const dbListResult = await adapter.executeReadQuery("PRAGMA database_list", []);
  const dbRows = dbListResult.rows ?? [];
  const isKnownDb = (s: string | undefined): boolean =>
    s !== undefined &&
    s !== "" &&
    (s.toLowerCase() === "main" ||
      s.toLowerCase() === "temp" ||
      dbRows.some(
        (r) =>
          typeof r["name"] === "string" &&
          r["name"].toLowerCase() === s.toLowerCase(),
      ));
  const shiftedIdCol =
    typeof unwrappedParams["dataColumn"] === "string" &&
    unwrappedParams["dataColumn"].trim() !== ""
      ? unwrappedParams["dataColumn"].trim()
      : undefined;
  const isAttachedDb =
    parsedRef.schema === undefined &&
    dbRows.some(
      (r) =>
        typeof r["name"] === "string" &&
        r["name"].toLowerCase() === rawUnquoted.toLowerCase(),
    );
  if (isAttachedDb) {
    const shiftedTableUnquoted = unquoteIdentifier(rawIdCol.trim());
    if (shiftedTableUnquoted.trim().length === 0) {
      throw new ValidationError(
        "Invalid identifier: must be a non-empty string",
        "INVALID_IDENTIFIER",
      );
    }
    quoteSingleIdentifier(shiftedTableUnquoted);
    return {
      ...unwrappedParams,
      tableName: formatQualifiedCollectionTable(
        rawUnquoted,
        shiftedTableUnquoted,
      ),
      idColumn: shiftedIdCol,
      dataColumn: undefined,
    };
  }
  const hasKnownTableSchema =
    isKnownDb(parsedRef.schema) ||
    (parsedRef.schema !== undefined && isKnownDb(parsedRef.table));
  if (!hasKnownTableSchema) {
    const candidateSchemaUnquoted = unquoteIdentifier(rawIdCol.trim()).trim();
    if (isKnownDb(candidateSchemaUnquoted)) {
      quoteSingleIdentifier(candidateSchemaUnquoted);
      return {
        ...unwrappedParams,
        tableName: formatQualifiedCollectionTable(
          candidateSchemaUnquoted,
          rawUnquoted,
        ),
        idColumn: shiftedIdCol,
        dataColumn: undefined,
      };
    }
  }
  return unwrappedParams;
}

async function resolveSwappedCollectionAliases(
  adapter: SqliteAdapter,
  unwrappedParams: Record<string, unknown>,
): Promise<unknown> {
  const rawTableVal = unwrappedParams["tableName"];
  const rawIdCol = unwrappedParams["idColumn"];
  if (
    unwrappedParams["schema"] !== undefined ||
    typeof rawTableVal !== "string" ||
    rawTableVal.trim() === "" ||
    typeof rawIdCol !== "string" ||
    rawIdCol.trim() === ""
  ) {
    return unwrappedParams;
  }
  const rawUnquoted = unquoteIdentifier(rawTableVal.trim());
  if (
    rawUnquoted.trim() === "" ||
    ["main", "temp"].includes(rawUnquoted.toLowerCase())
  ) {
    return unwrappedParams;
  }
  const parsedRef = parseTableReference(rawTableVal.trim());
  try {
    return await matchAttachedOrSwappedCollectionAlias(
      adapter,
      unwrappedParams,
      rawUnquoted,
      rawIdCol,
      parsedRef,
    );
  } catch (err: unknown) {
    if (err instanceof ValidationError) throw err;
  }
  return unwrappedParams;
}

export async function parseCollectionInputParams(
  adapter: SqliteAdapter,
  rawParams: unknown,
  isCodeMode = false,
): Promise<{
  input: CreateJsonCollectionInput;
  unwrappedParams: unknown;
}> {
  if (!isCodeMode) {
    const directInput = CreateJsonCollectionValidationSchema.parse(rawParams);
    const unwrappedParams: Record<string, unknown> = { ...directInput };
    if (
      directInput.schema !== undefined &&
      directInput.tableName.trim() !== ""
    ) {
      return {
        input: {
          ...directInput,
          tableName: foldExplicitCollectionSchema(
            directInput.schema,
            directInput.tableName,
          ),
        },
        unwrappedParams,
      };
    }
    return { input: directInput, unwrappedParams };
  }

  const unwrappedParams = preprocessCreateJsonCollectionInput(rawParams, true);
  if (unwrappedParams === INVALID_JSON_CORE_INPUT) {
    CreateJsonCollectionCodeModeValidationSchema.parse(unwrappedParams);
  }
  let aliasedParams: unknown = unwrappedParams;
  if (isRecord(unwrappedParams)) {
    const rawSchemaVal = unwrappedParams["schema"];
    const rawTableVal = unwrappedParams["tableName"];
    if (
      typeof rawSchemaVal === "string" &&
      rawSchemaVal.trim() !== "" &&
      typeof rawTableVal === "string" &&
      rawTableVal.trim() !== ""
    ) {
      aliasedParams = {
        ...unwrappedParams,
        tableName: foldExplicitCollectionSchema(rawSchemaVal, rawTableVal),
      };
    } else {
      aliasedParams = await resolveSwappedCollectionAliases(
        adapter,
        unwrappedParams,
      );
    }
  }
  const input =
    CreateJsonCollectionCodeModeValidationSchema.parse(aliasedParams);
  return { input, unwrappedParams };
}

function validateCollectionTableIdentifier(tableName: string): {
  rawUnquoted: string;
  parsed: ReturnType<typeof parseTableReference>;
} {
  const rawUnquoted = unquoteIdentifier(tableName);
  if (rawUnquoted.trim().length === 0) {
    throw new ValidationError(
      "Invalid identifier: must be a non-empty string",
      "INVALID_IDENTIFIER",
    );
  }
  quoteSingleIdentifier(rawUnquoted);

  const parsed = parseTableReference(tableName);
  if (parsed.schema !== undefined) {
    if (parsed.table.trim() === "") {
      quoteSingleIdentifier("");
    }
    quoteSingleIdentifier(parsed.table);
    if (
      parsed.schema !== "" ||
      /^(""|''|``|\[\])\./.test(tableName.trim())
    ) {
      if (parsed.schema.trim() === "") {
        quoteSingleIdentifier("");
      }
      quoteSingleIdentifier(parsed.schema);
    }
  }
  return { rawUnquoted, parsed };
}

function resolveUnknownSchemaFallback(
  initialInput: CreateJsonCollectionInput,
  unwrappedParams: unknown,
  rawUnquoted: string,
  schemaName: string,
  tableName: string,
  dbRows: Record<string, unknown>[],
  isCodeMode: boolean,
): {
  input: CreateJsonCollectionInput;
  resolvedSchema: string | undefined;
  actualTableName: string;
} {
  const hasExplicitSchemaParam =
    isRecord(unwrappedParams) &&
    typeof unwrappedParams["schema"] === "string" &&
    unwrappedParams["schema"].trim() !== "";
  const isSwappedKnownSchema =
    isCodeMode &&
    !hasExplicitSchemaParam &&
    (tableName.toLowerCase() === "main" ||
      tableName.toLowerCase() === "temp" ||
      dbRows.some(
        (r) =>
          typeof r["name"] === "string" &&
          r["name"].toLowerCase() === tableName.toLowerCase(),
      ));
  if (isSwappedKnownSchema) {
    return {
      input: { ...initialInput, tableName: `${tableName}.${schemaName}` },
      resolvedSchema: tableName,
      actualTableName: schemaName,
    };
  }
  if (hasExplicitSchemaParam) {
    throw databaseNotFoundError(schemaName);
  }
  return {
    input: initialInput,
    resolvedSchema: undefined,
    actualTableName: rawUnquoted,
  };
}

async function resolveCollectionSchemaAndTable(
  adapter: SqliteAdapter,
  initialInput: CreateJsonCollectionInput,
  unwrappedParams: unknown,
  rawUnquoted: string,
  parsed: ReturnType<typeof parseTableReference>,
  isCodeMode: boolean,
): Promise<{
  input: CreateJsonCollectionInput;
  resolvedSchema: string | undefined;
  actualTableName: string;
}> {
  if (parsed.schema === "") {
    return {
      input: initialInput,
      resolvedSchema: undefined,
      actualTableName: rawUnquoted,
    };
  }
  if (parsed.schema === undefined) {
    return {
      input: initialInput,
      resolvedSchema: undefined,
      actualTableName: parsed.table,
    };
  }
  let isKnownSchema =
    parsed.schema.toLowerCase() === "main" ||
    parsed.schema.toLowerCase() === "temp";
  let dbRows: Record<string, unknown>[] = [];
  if (!isKnownSchema) {
    try {
      const dbListResult = await adapter.executeReadQuery(
        "PRAGMA database_list",
        [],
      );
      dbRows = dbListResult.rows ?? [];
      isKnownSchema = dbRows.some(
        (r) =>
          typeof r["name"] === "string" &&
          r["name"].toLowerCase() === parsed.schema?.toLowerCase(),
      );
    } catch {
      isKnownSchema = false;
    }
  }
  if (isKnownSchema) {
    return {
      input: initialInput,
      resolvedSchema: parsed.schema,
      actualTableName: parsed.table,
    };
  }
  return resolveUnknownSchemaFallback(
    initialInput,
    unwrappedParams,
    rawUnquoted,
    parsed.schema,
    parsed.table,
    dbRows,
    isCodeMode,
  );
}

export async function resolveCollectionTargetAndColumns(
  adapter: SqliteAdapter,
  initialInput: CreateJsonCollectionInput,
  unwrappedParams: unknown,
  isCodeMode = false,
): Promise<{
  input: CreateJsonCollectionInput;
  resolvedSchema: string | undefined;
  actualTableName: string;
  safeTableName: string;
  safeIdCol: string;
  safeDataCol: string;
}> {
  const { rawUnquoted, parsed } = validateCollectionTableIdentifier(
    initialInput.tableName,
  );
  const { input, resolvedSchema, actualTableName } =
    await resolveCollectionSchemaAndTable(
      adapter,
      initialInput,
      unwrappedParams,
      rawUnquoted,
      parsed,
      isCodeMode,
    );

  if (actualTableName.toLowerCase().startsWith("sqlite_")) {
    throw new ValidationError(
      `Object name reserved for internal use: '${actualTableName}'`,
      "VALIDATION_ERROR",
    );
  }

  const safeTableName =
    resolvedSchema !== undefined
      ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(actualTableName)}`
      : quoteSingleIdentifier(actualTableName);

  const idCol = resolveCollectionCol(
    input.idColumn ?? "id",
    actualTableName,
    resolvedSchema,
  );
  const dataCol = resolveCollectionCol(
    input.dataColumn ?? "data",
    actualTableName,
    resolvedSchema,
  );
  if (idCol.trim().length === 0 || dataCol.trim().length === 0) {
    throw new ValidationError(
      "Invalid identifier: must be a non-empty string",
      "INVALID_IDENTIFIER",
    );
  }
  if (idCol.trim().toLowerCase() === dataCol.trim().toLowerCase()) {
    throw new ValidationError(
      "dataColumn: idColumn and dataColumn cannot have the same name",
      "VALIDATION_ERROR",
    );
  }
  if (input.timestamps) {
    const reserved = ["created_at", "updated_at"];
    if (
      reserved.includes(idCol.trim().toLowerCase()) ||
      reserved.includes(dataCol.trim().toLowerCase())
    ) {
      throw new ValidationError(
        "idColumn: idColumn and dataColumn cannot be named 'created_at' or 'updated_at' when timestamps are enabled",
        "VALIDATION_ERROR",
      );
    }
  }

  return {
    input,
    resolvedSchema,
    actualTableName,
    safeTableName,
    safeIdCol: quoteSingleIdentifier(idCol),
    safeDataCol: quoteSingleIdentifier(dataCol),
  };
}
