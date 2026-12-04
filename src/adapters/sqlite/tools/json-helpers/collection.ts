/**
 * Create JSON Collection Tool
 *
 * Create an optimized JSON document collection table with ID, data column,
 * optional timestamps, and JSON path indexes.
 */

import {
  CreateJsonCollectionOutputSchema,
  CreateJsonCollectionSchema,
  type CreateJsonCollectionInput,
} from "../../schemas/json.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
  validateJsonPath,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  QueryError,
  type ErrorResponse,
} from "../../../../utils/errors/index.js";
import {
  parseCollectionInputParams,
  resolveCollectionTargetAndColumns,
} from "./collection-resolution.js";

interface CollectionIndexDef {
  path: string;
  name?: string | undefined;
}

async function checkCollectionTableExists(
  adapter: SqliteAdapter,
  resolvedSchema: string | undefined,
  actualTableName: string,
): Promise<boolean> {
  const checkSql =
    resolvedSchema !== undefined
      ? `PRAGMA ${quoteSingleIdentifier(resolvedSchema)}.table_info(${quoteSingleIdentifier(actualTableName)})`
      : `PRAGMA table_info(${quoteSingleIdentifier(actualTableName)})`;
  try {
    const checkResult = await adapter.executeReadQuery(checkSql, []);
    if ((checkResult.rows?.length ?? 0) > 0) return true;
  } catch {
    // Broken views fall through to sqlite_master check
  }
  try {
    const masterTable =
      resolvedSchema?.toLowerCase() === "temp"
        ? "sqlite_temp_master"
        : resolvedSchema !== undefined
          ? `${quoteSingleIdentifier(resolvedSchema)}.sqlite_master`
          : "sqlite_master";
    const masterCheck = await adapter.executeReadQuery(
      `SELECT type FROM ${masterTable} WHERE lower(name) = lower(?) AND type IN ('table', 'view')`,
      [actualTableName],
    );
    if ((masterCheck.rows?.length ?? 0) > 0) return true;
    if (resolvedSchema === undefined) {
      const tempMasterCheck = await adapter.executeReadQuery(
        "SELECT type FROM sqlite_temp_master WHERE lower(name) = lower(?) AND type IN ('table', 'view')",
        [actualTableName],
      );
      return (tempMasterCheck.rows?.length ?? 0) > 0;
    }
  } catch {
    // Fall through if metadata query fails
  }
  return false;
}

function validateCollectionIndexPaths(indexes: CollectionIndexDef[]): void {
  const seenPaths = new Set<string>();
  for (const idx of indexes) {
    validateJsonPath(idx.path);
    const unquotedPath = idx.path.replace(
      /\."(?:[^"\\]|\\.)*"|\.'(?:[^'\\]|\\.)*'|\["(?:[^"\\]|\\.)*"\]|\['(?:[^'\\]|\\.)*'\]/g,
      "",
    );
    if (unquotedPath.includes("[*]")) {
      throw new ValidationError(
        "SQLite json_extract index expressions do not support wildcard '[*]' paths. Specify a concrete array index like $[0] or a scalar path.",
        "INVALID_JSON_PATH",
      );
    }
    if (/\[-\d+\]/.test(unquotedPath)) {
      throw new ValidationError(
        "SQLite json_extract index expressions do not support negative array indices like $[-1]. Use $[#-1] to index from the end of an array.",
        "INVALID_JSON_PATH",
      );
    }
    if (unquotedPath.includes("[#]")) {
      throw new ValidationError(
        "SQLite json_extract index expressions do not support '[#]' append paths. Use $[#-1] to reference the last element of an array.",
        "INVALID_JSON_PATH",
      );
    }
    if (seenPaths.has(idx.path)) {
      throw new ValidationError(
        `Duplicate index path provided: '${idx.path}'`,
        "VALIDATION_ERROR",
        { suggestion: "Remove duplicate index paths from your request." },
      );
    }
    seenPaths.add(idx.path);
  }
}

async function fetchExistingIndexNames(
  adapter: SqliteAdapter,
  resolvedSchema: string | undefined,
): Promise<Set<string>> {
  const existingIndexes = new Set<string>();
  try {
    const masterTable =
      resolvedSchema?.toLowerCase() === "temp"
        ? "sqlite_temp_master"
        : resolvedSchema !== undefined
          ? `${quoteSingleIdentifier(resolvedSchema)}.sqlite_master`
          : "sqlite_master";
    const existingRes = await adapter.executeReadQuery(
      `SELECT name FROM ${masterTable} WHERE type = 'index' AND name IS NOT NULL`,
      [],
    );
    for (const row of existingRes.rows ?? []) {
      if (typeof row["name"] === "string") {
        existingIndexes.add(row["name"].toLowerCase());
      }
    }
  } catch {
    // Ignore metadata query failures and rely on SQLite execution check
  }
  return existingIndexes;
}

function resolveExplicitIndexName(
  rawName: string,
  actualTableName: string,
  resolvedSchema: string | undefined,
): string {
  const trimmed = rawName.trim();
  const unquoted = unquoteIdentifier(trimmed);
  const parsedIdx = parseTableReference(trimmed);
  if (parsedIdx.schema === undefined || parsedIdx.schema === "") {
    return unquoted;
  }
  const effSchema = (resolvedSchema ?? "main").toLowerCase();
  if (parsedIdx.schema.toLowerCase() === actualTableName.toLowerCase()) {
    return parsedIdx.table;
  }
  if (parsedIdx.schema.toLowerCase() === effSchema) {
    if (parsedIdx.table.trim() === "") {
      return parsedIdx.table;
    }
    const innerIdx = parseTableReference(parsedIdx.table.trim());
    return innerIdx.schema?.toLowerCase() === actualTableName.toLowerCase() &&
      innerIdx.table.trim() !== ""
      ? innerIdx.table
      : parsedIdx.table;
  }
  if (
    ["main", "temp"].includes(parsedIdx.schema.toLowerCase()) &&
    parsedIdx.schema.toLowerCase() !== effSchema
  ) {
    throw new ValidationError(
      `Schema mismatch: index schema '${parsedIdx.schema}' does not match table schema '${resolvedSchema ?? "main"}'`,
      "VALIDATION_ERROR",
    );
  }
  return unquoted;
}

function allocateCollectionIndexName(
  idx: CollectionIndexDef,
  cleanTablePrefix: string,
  actualTableName: string,
  resolvedSchema: string | undefined,
  seenIndexes: Set<string>,
  existingIndexes: Set<string>,
  reservedExplicit: Set<string>,
): string {
  const explicitName =
    idx.name !== undefined
      ? resolveExplicitIndexName(idx.name, actualTableName, resolvedSchema)
      : undefined;
  if (explicitName?.trim().length === 0) {
    throw new ValidationError(
      "Invalid identifier: must be a non-empty string",
      "INVALID_IDENTIFIER",
    );
  }
  if (explicitName?.toLowerCase().startsWith("sqlite_")) {
    throw new ValidationError(
      `Object name reserved for internal use: '${explicitName}'`,
      "VALIDATION_ERROR",
    );
  }
  let indexName =
    explicitName ??
    `idx_${cleanTablePrefix}_${idx.path.replace(/[^a-zA-Z0-9_]/g, "_")}`;

  if (explicitName !== undefined) {
    if (seenIndexes.has(indexName.toLowerCase())) {
      throw new ValidationError(
        `Duplicate explicit index name provided: '${idx.name}'`,
        "INDEX_CREATION_FAILED",
        { suggestion: "Ensure all explicit index names are unique." },
      );
    }
    seenIndexes.add(indexName.toLowerCase());
    return indexName;
  }

  let counter = 1;
  const baseName = indexName;
  while (
    seenIndexes.has(indexName.toLowerCase()) ||
    existingIndexes.has(indexName.toLowerCase()) ||
    reservedExplicit.has(indexName.toLowerCase())
  ) {
    indexName = `${baseName}_${counter}`;
    counter++;
  }
  seenIndexes.add(indexName.toLowerCase());
  return indexName;
}

async function buildCollectionIndexStatements(
  adapter: SqliteAdapter,
  indexes: CollectionIndexDef[] | undefined,
  resolvedSchema: string | undefined,
  actualTableName: string,
  safeDataCol: string,
): Promise<string[]> {
  if (!indexes || indexes.length === 0) return [];
  const cleanTablePrefix = actualTableName.replace(/[^a-zA-Z0-9_]/g, "_");
  const seenIndexes = new Set<string>();
  const existingIndexes = await fetchExistingIndexNames(adapter, resolvedSchema);

  const reservedExplicit = new Set<string>();
  for (const idx of indexes) {
    if (idx.name === undefined) continue;
    const unquoted = resolveExplicitIndexName(
      idx.name,
      actualTableName,
      resolvedSchema,
    );
    if (unquoted.trim().length > 0) {
      reservedExplicit.add(unquoted.toLowerCase());
    }
  }

  const safeSchema =
    resolvedSchema !== undefined
      ? `${quoteSingleIdentifier(resolvedSchema)}.`
      : "";
  const safeTableUnqualified = quoteSingleIdentifier(actualTableName);

  return indexes.map((idx) => {
    const indexName = allocateCollectionIndexName(
      idx,
      cleanTablePrefix,
      actualTableName,
      resolvedSchema,
      seenIndexes,
      existingIndexes,
      reservedExplicit,
    );
    const safeIndexName = quoteSingleIdentifier(indexName);
    const safePath = idx.path.replace(/'/g, "''");
    return `CREATE INDEX ${safeSchema}${safeIndexName} ON ${safeTableUnqualified}(json_extract(${safeDataCol}, '${safePath}'))`;
  });
}

async function executeCollectionSavepoint(
  adapter: SqliteAdapter,
  sqls: string[],
): Promise<void> {
  const script = `SAVEPOINT create_json_collection;\n${sqls.join(";\n")};\nRELEASE SAVEPOINT create_json_collection;`;
  try {
    await adapter.executeScript(script);
  } catch (err: unknown) {
    try {
      await adapter.executeScript(
        "ROLLBACK TO SAVEPOINT create_json_collection; RELEASE SAVEPOINT create_json_collection;",
      );
    } catch {
      // Ignore rollback errors
    }
    const errMsg = err instanceof Error ? err.message : String(err);
    throw new QueryError(
      `Failed to create collection: ${errMsg}`,
      "COLLECTION_CREATION_FAILED",
      {
        suggestion: "Check your JSON paths and index names.",
        details: { error: errMsg },
      },
    );
  }
}

async function createAndExecuteCollection(
  adapter: SqliteAdapter,
  initialInput: CreateJsonCollectionInput,
  unwrappedParams: unknown,
  isCodeMode: boolean,
): Promise<Record<string, unknown>> {
  const {
    input,
    resolvedSchema,
    actualTableName,
    safeTableName,
    safeIdCol,
    safeDataCol,
  } = await resolveCollectionTargetAndColumns(
    adapter,
    initialInput,
    unwrappedParams,
    isCodeMode,
  );

  const tableExists = await checkCollectionTableExists(
    adapter,
    resolvedSchema,
    actualTableName,
  );
  if (tableExists) {
    throw new QueryError(
      `Table '${input.tableName}' already exists`,
      "TABLE_EXISTS",
      {
        suggestion:
          "Use a different table name or drop the existing table first.",
        details: { resourceType: "table", resourceName: input.tableName },
      },
    );
  }

  if (input.indexes) {
    validateCollectionIndexPaths(input.indexes);
  }

  const columns = [
    `${safeIdCol} TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16))))`,
    // ANY affinity prevents SQLite from casting jsonb (BLOB) back to text JSON
    `${safeDataCol} ANY NOT NULL CHECK(json_type(${safeDataCol}) IS NOT NULL)`,
  ];
  if (input.timestamps) {
    columns.push(`created_at TEXT DEFAULT (datetime('now'))`);
    columns.push(`updated_at TEXT DEFAULT (datetime('now'))`);
  }

  const createSql = `CREATE TABLE IF NOT EXISTS ${safeTableName} (\n  ${columns.join(",\n  ")}\n)`;
  const indexSqls = await buildCollectionIndexStatements(
    adapter,
    input.indexes,
    resolvedSchema,
    actualTableName,
    safeDataCol,
  );
  const sqls = [createSql, ...indexSqls];

  await executeCollectionSavepoint(adapter, sqls);

  const indexCount = indexSqls.length;
  return {
    success: true,
    message: `Created collection '${input.tableName}'${indexCount > 0 ? ` with ${indexCount} index(es)` : ""}`,
    sql: sqls,
    indexCount,
  };
}

async function handleCreateJsonCollection(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const isCodeMode = context.isCodeMode === true;
  let initialInput: CreateJsonCollectionInput;
  let unwrappedParams: unknown;
  try {
    const parsedParams = await parseCollectionInputParams(
      adapter,
      params,
      isCodeMode,
    );
    initialInput = parsedParams.input;
    unwrappedParams = parsedParams.unwrappedParams;
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  try {
    return await createAndExecuteCollection(
      adapter,
      initialInput,
      unwrappedParams,
      isCodeMode,
    );
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Create a JSON document collection table
 */
export function createJsonCollectionTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_create_json_collection",
    description:
      "Create an optimized JSON document collection table with ID, data column, optional timestamps, and JSON path indexes.",
    group: "json",
    inputSchema: CreateJsonCollectionSchema,
    outputSchema: CreateJsonCollectionOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Create JSON Collection"),
    handler: (params: unknown, context: RequestContext) =>
      handleCreateJsonCollection(adapter, params, context),
  };
}
