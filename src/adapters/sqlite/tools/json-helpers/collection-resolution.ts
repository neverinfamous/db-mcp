/**
 * JSON Collection Resolution Helpers
 *
 * Parameter normalization, attached-DB schema resolution, and column qualification
 * helpers for sqlite_create_json_collection.
 */

import {
  CreateJsonCollectionSchema,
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
import { resolveAliases } from "../../types.js";
import { unwrapSingleStringFields } from "../json-operations/helpers.js";
import { databaseNotFoundError } from "../schema/system-filters.js";

function formatQualifiedCollectionTable(schema: string, table: string): string {
  const isSimple =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table);
  return isSimple
    ? `${schema}.${table}`
    : `"${schema.replace(/"/g, '""')}"."${table.replace(/"/g, '""')}"`;
}

export async function parseCollectionInputParams(
  adapter: SqliteAdapter,
  rawParams: unknown,
): Promise<{
  input: CreateJsonCollectionInput;
  unwrappedParams: unknown;
}> {
  let params = rawParams;
  if (isRecord(params) && Object.keys(params).length === 1) {
    const singleVal = params["tableName"] ?? params["table"];
    if (
      singleVal instanceof Map ||
      Object.prototype.toString.call(singleVal) === "[object Map]"
    ) {
      params = Object.fromEntries(singleVal as Iterable<[unknown, unknown]>);
    }
  }
  const resolvedObj = resolveAliases(params, {
    table: "tableName",
    table_name: "tableName",
    tbl: "tableName",
    name: "tableName",
    collection: "tableName",
    collectionName: "tableName",
    collection_name: "tableName",
    database: "schema",
    db: "schema",
    alias: "schema",
    id: "idColumn",
    idCol: "idColumn",
    id_column: "idColumn",
    pk: "idColumn",
    primaryKey: "idColumn",
    primary_key: "idColumn",
    data: "dataColumn",
    dataCol: "dataColumn",
    data_column: "dataColumn",
    column: "dataColumn",
    columnName: "dataColumn",
    column_name: "dataColumn",
    jsonColumn: "dataColumn",
    json_column: "dataColumn",
    col: "dataColumn",
    timestamp: "timestamps",
    withTimestamps: "timestamps",
    with_timestamps: "timestamps",
    includeTimestamps: "timestamps",
    include_timestamps: "timestamps",
    index: "indexes",
    paths: "indexes",
    indexPaths: "indexes",
    index_paths: "indexes",
    indexedPaths: "indexes",
    indexed_paths: "indexes",
    path: "indexes",
    jsonPath: "indexes",
  });
  const unwrappedParams = unwrapSingleStringFields(resolvedObj, [
    "tableName",
    "idColumn",
    "dataColumn",
    "schema",
  ]);
  let aliasedParams: unknown = unwrappedParams;
  if (isRecord(unwrappedParams)) {
    const rawSchemaVal = unwrappedParams["schema"];
    const rawTableVal = unwrappedParams["tableName"];
    if (
      typeof rawSchemaVal === "string" &&
      typeof rawTableVal === "string" &&
      rawTableVal.trim() !== ""
    ) {
      const rawSchemaTrimmed = rawSchemaVal.trim();
      const rawTableTrimmed = rawTableVal.trim();
      const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
      const rawTable = unquoteIdentifier(rawTableTrimmed);
      if (rawSchemaTrimmed === "" || rawSchema.trim() === "") {
        aliasedParams = {
          ...unwrappedParams,
          tableName: `"".${rawTableTrimmed}`,
        };
      } else {
        const parsedRef = parseTableReference(rawTableTrimmed);
        if (parsedRef.schema === undefined) {
          const isSimple =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema) &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable);
          aliasedParams = {
            ...unwrappedParams,
            tableName: isSimple
              ? `${rawSchema}.${rawTable}`
              : `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`,
          };
        } else if (
          parsedRef.schema === "" ||
          parsedRef.schema.toLowerCase() !== rawSchema.toLowerCase()
        ) {
          aliasedParams = {
            ...unwrappedParams,
            tableName: `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`,
          };
        }
      }
    } else if (
      rawSchemaVal === undefined &&
      typeof rawTableVal === "string" &&
      rawTableVal.trim() !== "" &&
      typeof unwrappedParams["idColumn"] === "string" &&
      unwrappedParams["idColumn"].trim() !== ""
    ) {
      const rawTableTrimmed = rawTableVal.trim();
      const rawUnquoted = unquoteIdentifier(rawTableTrimmed);
      const parsedRef = parseTableReference(rawTableTrimmed);
      if (
        rawUnquoted.trim() !== "" &&
        !["main", "temp"].includes(rawUnquoted.toLowerCase())
      ) {
        try {
          const dbListResult = await adapter.executeReadQuery(
            "PRAGMA database_list",
            [],
          );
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
          const hasKnownTableSchema =
            isKnownDb(parsedRef.schema) ||
            (parsedRef.schema !== undefined && isKnownDb(parsedRef.table));
          const isAttachedDb =
            parsedRef.schema === undefined &&
            dbRows.some(
              (r) =>
                typeof r["name"] === "string" &&
                r["name"].toLowerCase() === rawUnquoted.toLowerCase(),
            );
          const shiftedIdCol =
            typeof unwrappedParams["dataColumn"] === "string" &&
            unwrappedParams["dataColumn"].trim() !== ""
              ? unwrappedParams["dataColumn"].trim()
              : undefined;
          if (isAttachedDb) {
            const shiftedTableRaw = unwrappedParams["idColumn"].trim();
            const shiftedTableUnquoted = unquoteIdentifier(shiftedTableRaw);
            if (shiftedTableUnquoted.trim().length === 0) {
              throw new ValidationError(
                "Invalid identifier: must be a non-empty string",
                "INVALID_IDENTIFIER",
              );
            }
            quoteSingleIdentifier(shiftedTableUnquoted);
            aliasedParams = {
              ...unwrappedParams,
              tableName: formatQualifiedCollectionTable(
                rawUnquoted,
                shiftedTableUnquoted,
              ),
              idColumn: shiftedIdCol,
              dataColumn: undefined,
            };
          } else if (!hasKnownTableSchema) {
            const candidateSchemaUnquoted = unquoteIdentifier(
              unwrappedParams["idColumn"].trim(),
            ).trim();
            if (isKnownDb(candidateSchemaUnquoted)) {
              quoteSingleIdentifier(candidateSchemaUnquoted);
              aliasedParams = {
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
        } catch (err: unknown) {
          if (err instanceof ValidationError) throw err;
        }
      }
    }
  }
  const input = CreateJsonCollectionSchema.parse(aliasedParams);
  return { input, unwrappedParams };
}

function splitFirstUnquotedDot(ref: string): string | undefined {
  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i];
    if (inQuote !== null) {
      if (ch === inQuote) {
        if (i + 1 < ref.length && ref[i + 1] === inQuote) {
          i++;
        } else {
          inQuote = null;
        }
      } else if (inQuote === "[" && ch === "]") {
        inQuote = null;
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
    } else if (ch === ".") {
      return ref.slice(i + 1).trim();
    }
  }
  return undefined;
}

export function resolveCollectionCol(
  rawColInput: string,
  actualTableName: string,
  resolvedSchema?: string,
): string {
  const trimmedCol = rawColInput.trim();
  const rawUnquoted = unquoteIdentifier(trimmedCol);
  const tablePrefix = `${actualTableName.toLowerCase()}.`;
  const colParsed = parseTableReference(trimmedCol);
  if (colParsed.schema !== undefined && colParsed.schema !== "") {
    if (colParsed.table.trim() === "") {
      quoteSingleIdentifier("");
    }
    const rawRest = splitFirstUnquotedDot(trimmedCol) ?? colParsed.table;
    if (
      colParsed.schema.toLowerCase() === actualTableName.toLowerCase() &&
      parseTableReference(rawRest).schema === undefined
    ) {
      return colParsed.table;
    }
    if (
      rawUnquoted.toLowerCase().startsWith(tablePrefix) &&
      rawUnquoted.length > tablePrefix.length
    ) {
      const rem = rawUnquoted.slice(tablePrefix.length).trim();
      if (rem !== "" && parseTableReference(rem).schema === undefined) {
        return unquoteIdentifier(rem);
      }
    }
    const effectiveSchema = (resolvedSchema ?? "main").toLowerCase();
    if (colParsed.schema.toLowerCase() === effectiveSchema) {
      const innerParsed = parseTableReference(rawRest);
      if (
        innerParsed.schema !== undefined &&
        innerParsed.schema !== "" &&
        innerParsed.schema.toLowerCase() === actualTableName.toLowerCase() &&
        innerParsed.table.trim() !== ""
      ) {
        return innerParsed.table;
      }
      const innerUnquoted = unquoteIdentifier(rawRest);
      if (
        innerUnquoted.toLowerCase().startsWith(tablePrefix) &&
        innerUnquoted.length > tablePrefix.length
      ) {
        const rem = innerUnquoted.slice(tablePrefix.length).trim();
        if (rem !== "" && parseTableReference(rem).schema === undefined) {
          return unquoteIdentifier(rem);
        }
      }
    }
    throw new ValidationError(
      `Column qualifier in '${rawColInput}' does not match table '${actualTableName}'`,
      "VALIDATION_ERROR",
    );
  }
  return rawUnquoted;
}

export async function resolveCollectionTargetAndColumns(
  adapter: SqliteAdapter,
  initialInput: CreateJsonCollectionInput,
  unwrappedParams: unknown,
): Promise<{
  input: CreateJsonCollectionInput;
  resolvedSchema: string | undefined;
  actualTableName: string;
  safeTableName: string;
  safeIdCol: string;
  safeDataCol: string;
}> {
  let input = initialInput;
  // Validate table name and resolve optional schema vs literal dotted table name
  const rawUnquoted = unquoteIdentifier(input.tableName);
  if (rawUnquoted.trim().length === 0) {
    throw new ValidationError(
      "Invalid identifier: must be a non-empty string",
      "INVALID_IDENTIFIER",
    );
  }
  quoteSingleIdentifier(rawUnquoted);

  const parsed = parseTableReference(input.tableName);
  if (parsed.schema !== undefined) {
    if (parsed.table.trim() === "") {
      quoteSingleIdentifier("");
    }
    quoteSingleIdentifier(parsed.table);
    if (
      parsed.schema !== "" ||
      /^(""|''|``|\[\])\./.test(input.tableName.trim())
    ) {
      if (parsed.schema.trim() === "") {
        quoteSingleIdentifier("");
      }
      quoteSingleIdentifier(parsed.schema);
    }
  }

  let resolvedSchema: string | undefined;
  let actualTableName: string;
  if (parsed.schema === "") {
    resolvedSchema = undefined;
    actualTableName = rawUnquoted;
  } else if (parsed.schema !== undefined) {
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
      resolvedSchema = parsed.schema;
      actualTableName = parsed.table;
    } else {
      const hasExplicitSchemaParam =
        isRecord(unwrappedParams) &&
        typeof unwrappedParams["schema"] === "string" &&
        unwrappedParams["schema"].trim() !== "";
      const isSwappedKnownSchema =
        parsed.table.toLowerCase() === "main" ||
        parsed.table.toLowerCase() === "temp" ||
        dbRows.some(
          (r) =>
            typeof r["name"] === "string" &&
            r["name"].toLowerCase() === parsed.table.toLowerCase(),
        );
      if (isSwappedKnownSchema) {
        resolvedSchema = parsed.table;
        actualTableName = parsed.schema;
        input = {
          ...input,
          tableName: `${parsed.table}.${parsed.schema}`,
        };
      } else if (hasExplicitSchemaParam) {
        throw databaseNotFoundError(parsed.schema);
      } else {
        resolvedSchema = undefined;
        actualTableName = rawUnquoted;
      }
    }
  } else {
    resolvedSchema = undefined;
    actualTableName = parsed.table;
  }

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
  const safeIdCol = quoteSingleIdentifier(idCol);
  const safeDataCol = quoteSingleIdentifier(dataCol);

  return {
    input,
    resolvedSchema,
    actualTableName,
    safeTableName,
    safeIdCol,
    safeDataCol,
  };
}
