/**
 * Index Listing and Dropping Tools
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { destructive } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  DropIndexSchema,
  DropIndexValidationSchema,
  DropIndexCodeModeValidationSchema,
  DropIndexOutputSchema,
} from "../../schemas/schema.js";
import {
  isEntirelyQuotedIdentifier,
  databaseNotFoundError,
  isSpatialiteSystemIndex,
  isSpatialiteSystemTable,
  collectShadowTablesInSchema,
  validateTargetIdentifier,
  getDatabaseSchemas,
} from "./system-filters.js";
import { rowString } from "../../../../utils/row-accessors.js";

export { createGetIndexesTool } from "./indexes-get.js";

interface DropIndexResolvedState {
  input: { indexName: string; schema?: string | undefined; ifExists: boolean };
  rawUnquotedIndex: string;
  entirelyQuoted: boolean;
  actualIndexName: string;
  schemaPrefix: string | null;
}

function buildIndexSchemaQuery(s: string): string {
  return s.toLowerCase() === "temp"
    ? `SELECT 'temp' as schema_name, tbl_name FROM sqlite_temp_master WHERE type='index' AND name=? COLLATE NOCASE`
    : `SELECT '${s.replace(/'/g, "''")}' as schema_name, tbl_name FROM ${quoteSingleIdentifier(s)}.sqlite_master WHERE type='index' AND name=? COLLATE NOCASE`;
}

function buildAllSchemasIndexQuery(schemas: string[]): string {
  return schemas.map(buildIndexSchemaQuery).join(" UNION ALL ");
}

function validateTruncatedIndexName(name: string): void {
  try {
    validateTargetIdentifier(name, "Index");
  } catch (err: unknown) {
    const truncated = name.length > 50 ? name.substring(0, 50) + "..." : name;
    const reason = err instanceof Error ? err.message : "must be a valid identifier";
    throw new ValidationError(`Invalid index name '${truncated}': ${reason}`);
  }
}

async function trySwapDropIndexInputs(
  adapter: SqliteAdapter,
  state: DropIndexResolvedState,
  schemas: string[],
  rawSchema: string,
  schemaArg: string,
): Promise<{ state: DropIndexResolvedState; rawSchema: string; didSwap: boolean }> {
  const indexAsSchema = schemas.find(
    (s) => s.toLowerCase() === state.rawUnquotedIndex.trim().toLowerCase(),
  );
  if (indexAsSchema !== undefined) {
    validateTruncatedIndexName(schemaArg);
    const swappedParsed = parseTableReference(schemaArg.trim());
    const swappedTargetName =
      isEntirelyQuotedIdentifier(schemaArg.trim()) || swappedParsed.schema === ""
        ? unquoteIdentifier(schemaArg.trim())
        : swappedParsed.table;
    const existsInSwapped = await adapter.executeReadQuery(
      buildIndexSchemaQuery(indexAsSchema),
      [swappedTargetName],
    );
    const existsAsIndex = await adapter.executeReadQuery(
      buildAllSchemasIndexQuery(schemas),
      Array.from({ length: schemas.length }, () => state.rawUnquotedIndex),
    );
    if ((existsInSwapped.rows?.length ?? 0) > 0 || (existsAsIndex.rows?.length ?? 0) === 0) {
      const trimmedIndexInput = schemaArg.trim();
      const rawUnquotedIndex = unquoteIdentifier(trimmedIndexInput);
      const entirelyQuoted = isEntirelyQuotedIdentifier(trimmedIndexInput);
      const parsed = parseTableReference(trimmedIndexInput);
      return {
        state: {
          input: { ...state.input, indexName: schemaArg, schema: indexAsSchema },
          rawUnquotedIndex,
          entirelyQuoted,
          actualIndexName:
            entirelyQuoted || parsed.schema === "" ? rawUnquotedIndex : parsed.table,
          schemaPrefix:
            !entirelyQuoted && parsed.schema !== undefined && parsed.schema !== ""
              ? parsed.schema
              : null,
        },
        rawSchema: indexAsSchema,
        didSwap: true,
      };
    }
    return { state, rawSchema, didSwap: false };
  }

  const allQuery = buildAllSchemasIndexQuery(schemas);
  const schemaArgIsKnownIndex =
    isSpatialiteSystemIndex(rawSchema) ||
    rawSchema.toLowerCase().startsWith("sqlite_") ||
    ((
      await adapter.executeReadQuery(
        allQuery,
        Array.from({ length: schemas.length }, () => rawSchema),
      )
    ).rows?.length ?? 0) > 0;
  const indexArgIsKnownIndex =
    isSpatialiteSystemIndex(state.rawUnquotedIndex) ||
    state.rawUnquotedIndex.toLowerCase().startsWith("sqlite_") ||
    ((
      await adapter.executeReadQuery(
        allQuery,
        Array.from({ length: schemas.length }, () => state.rawUnquotedIndex),
      )
    ).rows?.length ?? 0) > 0;
  if (schemaArgIsKnownIndex && !indexArgIsKnownIndex) {
    throw databaseNotFoundError(state.rawUnquotedIndex.trim());
  }
  return { state, rawSchema, didSwap: false };
}

async function resolveDropIndexScope(
  adapter: SqliteAdapter,
  initialState: DropIndexResolvedState,
  schemas: string[],
  isCodeMode: boolean,
): Promise<DropIndexResolvedState> {
  const isKnownSchema = (name: string | null): boolean =>
    name !== null && schemas.some((s) => s.toLowerCase() === name.toLowerCase());
  let state = initialState;

  if (state.input.schema !== undefined) {
    const schemaArg = state.input.schema;
    let rawSchema = unquoteIdentifier(schemaArg.trim()).trim();
    let didSwap = false;
    if (isCodeMode && !isKnownSchema(rawSchema) && state.schemaPrefix === null && rawSchema !== "") {
      ({ state, rawSchema, didSwap } = await trySwapDropIndexInputs(
        adapter,
        state,
        schemas,
        rawSchema,
        schemaArg,
      ));
    }
    if (!didSwap) {
      try {
        validateTargetIdentifier(schemaArg, "Schema");
      } catch (err: unknown) {
        throw new ValidationError(err instanceof Error ? err.message : "Invalid schema name");
      }
    }
    if (!isKnownSchema(rawSchema)) {
      throw databaseNotFoundError(rawSchema);
    }
    if (state.schemaPrefix !== null && state.schemaPrefix.toLowerCase() !== rawSchema.toLowerCase()) {
      const literalInSchema = await adapter.executeReadQuery(
        buildIndexSchemaQuery(rawSchema),
        [state.rawUnquotedIndex],
      );
      if ((literalInSchema.rows?.length ?? 0) === 0 && isKnownSchema(state.schemaPrefix)) {
        throw new ValidationError(
          `Schema mismatch: index schema '${state.schemaPrefix}' does not match schema '${rawSchema}'`,
        );
      }
      state = { ...state, actualIndexName: state.rawUnquotedIndex };
    }
    return { ...state, schemaPrefix: rawSchema };
  }

  if (state.schemaPrefix !== null && !isKnownSchema(state.schemaPrefix)) {
    const literalRes = await adapter.executeReadQuery(
      buildAllSchemasIndexQuery(schemas),
      Array.from({ length: schemas.length }, () => state.rawUnquotedIndex),
    );
    if ((literalRes.rows?.length ?? 0) > 0) {
      return { ...state, actualIndexName: state.rawUnquotedIndex, schemaPrefix: null };
    }
    throw databaseNotFoundError(state.schemaPrefix);
  }
  return state;
}

function assertIndexNameNotReserved(indexName: string, displayInput: string): void {
  if (isSpatialiteSystemIndex(indexName)) {
    throw new ValidationError(`Cannot drop system index '${displayInput}'`, "SYSTEM_INDEX_PROTECTED");
  }
  if (indexName.toLowerCase().startsWith("sqlite_")) {
    throw new ValidationError(
      "Names starting with 'sqlite_' are reserved for internal SQLite use and cannot be dropped.",
      "RESERVED_NAME",
    );
  }
}

async function lookupDropIndexTarget(
  adapter: SqliteAdapter,
  state: DropIndexResolvedState,
  schemas: string[],
): Promise<{
  rows: Record<string, unknown>[];
  actualIndexName: string;
  schemaPrefix: string | null;
}> {
  const isKnownSchema = (name: string): boolean =>
    schemas.some((s) => s.toLowerCase() === name.toLowerCase());
  let { actualIndexName, schemaPrefix } = state;

  const checkQuery = schemaPrefix ? buildIndexSchemaQuery(schemaPrefix) : buildAllSchemasIndexQuery(schemas);
  const queryParams = schemaPrefix ? [actualIndexName] : Array.from({ length: schemas.length }, () => actualIndexName);

  let checkResult;
  try {
    checkResult = await adapter.executeReadQuery(checkQuery, queryParams);
  } catch (error: unknown) {
    if (error instanceof Error && error.message.includes(".sqlite_master")) {
      throw databaseNotFoundError(String(schemaPrefix));
    }
    throw error;
  }

  if ((checkResult.rows?.length ?? 0) === 0 && schemaPrefix !== null) {
    const fallbackQuery =
      state.input.schema !== undefined ? buildIndexSchemaQuery(schemaPrefix) : buildAllSchemasIndexQuery(schemas);
    const fallbackParams =
      state.input.schema !== undefined
        ? [state.rawUnquotedIndex]
        : Array.from({ length: schemas.length }, () => state.rawUnquotedIndex);
    const literalRes = await adapter.executeReadQuery(fallbackQuery, fallbackParams);
    if ((literalRes.rows?.length ?? 0) > 0) {
      checkResult = literalRes;
      actualIndexName = state.rawUnquotedIndex;
      if (state.input.schema === undefined) schemaPrefix = null;
    }
  }

  if ((checkResult.rows?.length ?? 0) === 0 && state.entirelyQuoted) {
    const parsedUnquoted = parseTableReference(state.rawUnquotedIndex);
    if (
      parsedUnquoted.schema !== undefined &&
      parsedUnquoted.schema !== "" &&
      parsedUnquoted.table.trim() !== "" &&
      isKnownSchema(parsedUnquoted.schema)
    ) {
      if (
        state.input.schema !== undefined &&
        parsedUnquoted.schema.toLowerCase() !== schemaPrefix?.toLowerCase()
      ) {
        throw new ValidationError(
          `Schema mismatch: index schema '${parsedUnquoted.schema}' does not match schema '${schemaPrefix}'`,
        );
      }
      assertIndexNameNotReserved(parsedUnquoted.table, state.input.indexName);
      const schemaRes = await adapter.executeReadQuery(
        buildIndexSchemaQuery(parsedUnquoted.schema),
        [parsedUnquoted.table],
      );
      if ((schemaRes.rows?.length ?? 0) > 0) {
        checkResult = schemaRes;
        actualIndexName = parsedUnquoted.table;
        schemaPrefix = parsedUnquoted.schema;
      }
    }
  }

  return { rows: checkResult.rows ?? [], actualIndexName, schemaPrefix };
}

async function assertDropIndexTargetSafe(
  adapter: SqliteAdapter,
  indexNameInput: string,
  selectedRow: Record<string, unknown> | undefined,
  resolvedSchema: string | null,
): Promise<void> {
  if (!selectedRow) return;
  const tblName = rowString(selectedRow, "tbl_name");
  if (
    isSpatialiteSystemTable(tblName) ||
    tblName.toLowerCase().startsWith("sqlite_")
  ) {
    throw new ValidationError(`Cannot drop system index '${indexNameInput}'`, "SYSTEM_INDEX_PROTECTED");
  }
  if (resolvedSchema === null) return;
  const shadowTablesLower = await collectShadowTablesInSchema(adapter, resolvedSchema);
  if (shadowTablesLower.has(tblName.toLowerCase())) {
    throw new ValidationError(
      `Cannot drop index '${indexNameInput}' on virtual-table shadow table '${tblName}'`,
      "SHADOW_TABLE_PROTECTED",
      {
        suggestion:
          "This index belongs to an internal shadow table owned by a virtual table (e.g., FTS5 '_data'/'_idx'/'_config'/'_docsize' or R-Tree '_node'/'_parent'/'_rowid') and cannot be dropped directly.",
      },
    );
  }
}

async function handleDropIndex(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input;
  try {
    // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    input = isCodeMode
      ? DropIndexCodeModeValidationSchema.parse(params)
      : DropIndexValidationSchema.parse(params);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  if (!input.indexName || typeof input.indexName !== "string") {
    return formatHandlerError(new ValidationError(`Invalid index name '${input.indexName}': must be a non-empty string`));
  }

  try {
    validateTruncatedIndexName(input.indexName);
    const schemas = await getDatabaseSchemas(adapter);
    const trimmedIndexInput = input.indexName.trim();
    const rawUnquotedIndex = unquoteIdentifier(trimmedIndexInput);
    const entirelyQuoted = isEntirelyQuotedIdentifier(trimmedIndexInput);
    const parsed = parseTableReference(trimmedIndexInput);

    const state = await resolveDropIndexScope(
      adapter,
      {
        input,
        rawUnquotedIndex,
        entirelyQuoted,
        actualIndexName: entirelyQuoted || parsed.schema === "" ? rawUnquotedIndex : parsed.table,
        schemaPrefix:
          !entirelyQuoted && parsed.schema !== undefined && parsed.schema !== ""
            ? parsed.schema
            : null,
      },
      schemas,
      isCodeMode,
    );

    assertIndexNameNotReserved(state.actualIndexName, state.input.indexName);
    assertIndexNameNotReserved(state.rawUnquotedIndex, state.input.indexName);

    const { rows, actualIndexName, schemaPrefix } = await lookupDropIndexTarget(adapter, state, schemas);
    const indexExists = rows.length > 0;
    const selectedRow = rows.find((r) => rowString(r, "schema_name").toLowerCase() === "temp") ?? rows[0];
    const resolvedSchema = schemaPrefix ?? (indexExists && selectedRow ? rowString(selectedRow, "schema_name") : null);

    if (indexExists) {
      await assertDropIndexTargetSafe(adapter, state.input.indexName, selectedRow, resolvedSchema);
    } else {
      if (state.input.ifExists) {
        return { success: true, message: `Index '${state.input.indexName}' does not exist (no changes made)` };
      }
      throw new ResourceNotFoundError(`Index '${state.input.indexName}' does not exist`, "INDEX_NOT_FOUND", {
        suggestion: "Index not found. Run sqlite_get_indexes to see available indexes.",
        resourceType: "index",
        resourceName: state.input.indexName,
      });
    }

    const ifExistsClause = state.input.ifExists ? "IF EXISTS " : "";
    const fullIndexName = resolvedSchema
      ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(actualIndexName)}`
      : quoteSingleIdentifier(actualIndexName);
    await adapter.executeQuery(`DROP INDEX ${ifExistsClause}${fullIndexName}`);
    return { success: true, message: `Index '${state.input.indexName}' dropped successfully` };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Drop an index
 */
export function createDropIndexTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_drop_index",
    description: "Drop (delete) an index from the database.",
    group: "schema",
    inputSchema: DropIndexSchema,
    outputSchema: DropIndexOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Drop Index"),
    handler: (params: unknown, context: RequestContext) =>
      handleDropIndex(adapter, params, context),
  };
}
