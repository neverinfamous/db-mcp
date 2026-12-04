/**
 * Drop Trigger Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { destructive } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import {
  collectShadowTablesInSchema,
  isEntirelyQuotedIdentifier,
  databaseNotFoundError,
  isSpatialiteSystemTable,
  isSpatialiteSystemTrigger,
  validateTargetIdentifier,
  getDatabaseSchemas,
} from "./system-filters.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  DropTriggerSchema,
  DropTriggerValidationSchema,
  DropTriggerCodeModeValidationSchema,
  DropTriggerOutputSchema,
} from "../../schemas/schema.js";
import { rowString } from "../../../../utils/row-accessors.js";

interface DropTriggerState {
  input: { name: string; schema?: string | undefined; ifExists: boolean };
  rawUnquotedTrigger: string;
  entirelyQuoted: boolean;
  actualTriggerName: string;
  schemaPrefix: string | null;
}

function buildTriggerSchemaQuery(s: string): string {
  return s.toLowerCase() === "temp"
    ? `SELECT 'temp' as schema_name, tbl_name FROM sqlite_temp_master WHERE type='trigger' AND name=? COLLATE NOCASE`
    : `SELECT '${s.replace(/'/g, "''")}' as schema_name, tbl_name FROM ${quoteSingleIdentifier(s)}.sqlite_master WHERE type='trigger' AND name=? COLLATE NOCASE`;
}

function buildAllSchemasTriggerQuery(schemas: string[]): string {
  return schemas.map(buildTriggerSchemaQuery).join(" UNION ALL ");
}

function validateTruncatedTriggerName(name: string): void {
  try {
    validateTargetIdentifier(name, "Trigger");
  } catch (err: unknown) {
    const truncatedName = name.length > 50 ? name.substring(0, 50) + "..." : name;
    const reason = err instanceof Error ? err.message : "must be a valid identifier";
    throw new ValidationError(`Invalid trigger name '${truncatedName}': ${reason}`);
  }
}

async function trySwapDropTriggerInputs(
  adapter: SqliteAdapter,
  state: DropTriggerState,
  schemas: string[],
  rawSchema: string,
  schemaArg: string,
): Promise<{ state: DropTriggerState; rawSchema: string; didSwap: boolean }> {
  const triggerAsSchema = schemas.find(
    (s) => s.toLowerCase() === state.rawUnquotedTrigger.trim().toLowerCase(),
  );
  if (triggerAsSchema !== undefined) {
    validateTruncatedTriggerName(schemaArg);
    const swappedParsed = parseTableReference(schemaArg.trim());
    const swappedTargetName =
      isEntirelyQuotedIdentifier(schemaArg.trim()) || swappedParsed.schema === ""
        ? unquoteIdentifier(schemaArg.trim())
        : swappedParsed.table;
    const existsInSwapped = await adapter.executeReadQuery(
      buildTriggerSchemaQuery(triggerAsSchema),
      [swappedTargetName],
    );
    const existsAsTrigger = await adapter.executeReadQuery(
      buildAllSchemasTriggerQuery(schemas),
      Array.from({ length: schemas.length }, () => state.rawUnquotedTrigger),
    );
    if ((existsInSwapped.rows?.length ?? 0) > 0 || (existsAsTrigger.rows?.length ?? 0) === 0) {
      const rawUnquotedTrigger = unquoteIdentifier(schemaArg.trim());
      const entirelyQuoted = isEntirelyQuotedIdentifier(schemaArg.trim());
      const parsed = parseTableReference(schemaArg.trim());
      return {
        state: {
          input: { ...state.input, name: schemaArg, schema: triggerAsSchema },
          rawUnquotedTrigger,
          entirelyQuoted,
          actualTriggerName:
            entirelyQuoted || parsed.schema === "" ? rawUnquotedTrigger : parsed.table,
          schemaPrefix:
            !entirelyQuoted && parsed.schema !== undefined && parsed.schema !== ""
              ? parsed.schema
              : null,
        },
        rawSchema: triggerAsSchema,
        didSwap: true,
      };
    }
    return { state, rawSchema, didSwap: false };
  }

  const allQuery = buildAllSchemasTriggerQuery(schemas);
  const schemaArgIsKnownTrigger =
    isSpatialiteSystemTrigger(rawSchema) ||
    rawSchema.toLowerCase().startsWith("sqlite_") ||
    ((
      await adapter.executeReadQuery(
        allQuery,
        Array.from({ length: schemas.length }, () => rawSchema),
      )
    ).rows?.length ?? 0) > 0;
  const triggerArgIsKnownTrigger =
    isSpatialiteSystemTrigger(state.rawUnquotedTrigger) ||
    state.rawUnquotedTrigger.toLowerCase().startsWith("sqlite_") ||
    ((
      await adapter.executeReadQuery(
        allQuery,
        Array.from({ length: schemas.length }, () => state.rawUnquotedTrigger),
      )
    ).rows?.length ?? 0) > 0;
  if (schemaArgIsKnownTrigger && !triggerArgIsKnownTrigger) {
    throw databaseNotFoundError(state.rawUnquotedTrigger.trim());
  }
  return { state, rawSchema, didSwap: false };
}

async function resolveDropTriggerScope(
  adapter: SqliteAdapter,
  initialState: DropTriggerState,
  schemas: string[],
  isCodeMode: boolean,
): Promise<DropTriggerState> {
  const isKnownSchema = (s: string): boolean =>
    schemas.some((k) => k.toLowerCase() === s.toLowerCase());
  let state = initialState;

  if (state.input.schema !== undefined) {
    const schemaArg = state.input.schema;
    let rawSchema = unquoteIdentifier(schemaArg.trim()).trim();
    let didSwap = false;
    if (isCodeMode && !isKnownSchema(rawSchema) && state.schemaPrefix === null && rawSchema !== "") {
      ({ state, rawSchema, didSwap } = await trySwapDropTriggerInputs(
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
        const reason = err instanceof Error ? err.message : "must be a valid identifier";
        throw new ValidationError(`Invalid schema name '${schemaArg}': ${reason}`);
      }
    }
    if (!isKnownSchema(rawSchema)) {
      throw databaseNotFoundError(rawSchema);
    }
    if (state.schemaPrefix !== null && state.schemaPrefix.toLowerCase() !== rawSchema.toLowerCase()) {
      const literalInSchema = await adapter.executeReadQuery(
        buildTriggerSchemaQuery(rawSchema),
        [state.rawUnquotedTrigger],
      );
      if ((literalInSchema.rows?.length ?? 0) === 0 && isKnownSchema(state.schemaPrefix)) {
        throw new ValidationError(
          `Schema mismatch: trigger schema '${state.schemaPrefix}' does not match schema '${rawSchema}'`,
        );
      }
      state = { ...state, actualTriggerName: state.rawUnquotedTrigger };
    }
    return { ...state, schemaPrefix: rawSchema };
  }

  if (state.schemaPrefix !== null && !isKnownSchema(state.schemaPrefix)) {
    const literalRes = await adapter.executeReadQuery(
      buildAllSchemasTriggerQuery(schemas),
      Array.from({ length: schemas.length }, () => state.rawUnquotedTrigger),
    );
    if ((literalRes.rows?.length ?? 0) > 0) {
      return { ...state, actualTriggerName: state.rawUnquotedTrigger, schemaPrefix: null };
    }
    throw databaseNotFoundError(state.schemaPrefix);
  }
  return state;
}

function assertTriggerNameNotReserved(name: string, displayInput: string): void {
  if (isSpatialiteSystemTrigger(name)) {
    throw new ValidationError(`Cannot drop system trigger '${displayInput}'`, "SYSTEM_TRIGGER_PROTECTED");
  }
  if (name.toLowerCase().startsWith("sqlite_")) {
    throw new ValidationError(
      "Names starting with 'sqlite_' are reserved for internal SQLite use and cannot be dropped.",
      "RESERVED_NAME",
    );
  }
}

async function lookupDropTriggerTarget(
  adapter: SqliteAdapter,
  state: DropTriggerState,
  schemas: string[],
): Promise<{
  rows: Record<string, unknown>[];
  actualTriggerName: string;
  schemaPrefix: string | null;
}> {
  const isKnownSchema = (s: string): boolean =>
    schemas.some((k) => k.toLowerCase() === s.toLowerCase());
  let { actualTriggerName, schemaPrefix } = state;

  const checkQuery = schemaPrefix
    ? buildTriggerSchemaQuery(schemaPrefix)
    : buildAllSchemasTriggerQuery(schemas);
  const queryParams = schemaPrefix
    ? [actualTriggerName]
    : Array.from({ length: schemas.length }, () => actualTriggerName);

  let triggerCheck;
  try {
    triggerCheck = await adapter.executeReadQuery(checkQuery, queryParams);
  } catch (error: unknown) {
    if (error instanceof Error && (error.message.includes(".sqlite_master' not found") || error.message.includes(".sqlite_master"))) {
      throw databaseNotFoundError(String(schemaPrefix));
    }
    throw error;
  }

  if ((triggerCheck.rows?.length ?? 0) === 0 && schemaPrefix !== null) {
    const fallbackQuery =
      state.input.schema !== undefined
        ? buildTriggerSchemaQuery(schemaPrefix)
        : buildAllSchemasTriggerQuery(schemas);
    const fallbackParams =
      state.input.schema !== undefined
        ? [state.rawUnquotedTrigger]
        : Array.from({ length: schemas.length }, () => state.rawUnquotedTrigger);
    const literalRes = await adapter.executeReadQuery(fallbackQuery, fallbackParams);
    if ((literalRes.rows?.length ?? 0) > 0) {
      triggerCheck = literalRes;
      actualTriggerName = state.rawUnquotedTrigger;
      if (state.input.schema === undefined) schemaPrefix = null;
    }
  }

  if ((triggerCheck.rows?.length ?? 0) === 0 && state.entirelyQuoted) {
    const parsedUnquoted = parseTableReference(state.rawUnquotedTrigger);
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
          `Schema mismatch: trigger schema '${parsedUnquoted.schema}' does not match schema '${schemaPrefix}'`,
        );
      }
      assertTriggerNameNotReserved(parsedUnquoted.table, state.input.name);
      const schemaRes = await adapter.executeReadQuery(
        buildTriggerSchemaQuery(parsedUnquoted.schema),
        [parsedUnquoted.table],
      );
      if ((schemaRes.rows?.length ?? 0) > 0) {
        triggerCheck = schemaRes;
        actualTriggerName = parsedUnquoted.table;
        schemaPrefix = parsedUnquoted.schema;
      }
    }
  }

  return { rows: triggerCheck.rows ?? [], actualTriggerName, schemaPrefix };
}

async function assertDropTriggerTargetSafe(
  adapter: SqliteAdapter,
  displayName: string,
  selectedRow: Record<string, unknown> | undefined,
  resolvedSchema: string | null,
): Promise<void> {
  if (!selectedRow) return;
  const targetTblName = rowString(selectedRow, "tbl_name");
  if (
    isSpatialiteSystemTable(targetTblName) ||
    targetTblName.toLowerCase().startsWith("sqlite_")
  ) {
    throw new ValidationError(`Cannot drop system trigger '${displayName}'`, "SYSTEM_TRIGGER_PROTECTED");
  }
  if (resolvedSchema === null || resolvedSchema === "") return;
  const shadowTablesLower = await collectShadowTablesInSchema(adapter, resolvedSchema);
  if (shadowTablesLower.has(targetTblName.toLowerCase())) {
    throw new ValidationError(
      `Cannot drop trigger '${displayName}' on virtual-table shadow table '${targetTblName}'`,
      "SHADOW_TABLE_PROTECTED",
      {
        suggestion:
          "This trigger belongs to an internal shadow table owned by a virtual table (e.g., FTS5 '_data'/'_idx'/'_config'/'_docsize' or R-Tree '_node'/'_parent'/'_rowid') and cannot be dropped directly.",
      },
    );
  }
}

async function handleDropTrigger(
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
      ? DropTriggerCodeModeValidationSchema.parse(params)
      : DropTriggerValidationSchema.parse(params);
  } catch (error: unknown) {
    return formatHandlerError(error);
  }

  if (!input.name || typeof input.name !== "string") {
    return formatHandlerError(
      new ValidationError(`Invalid trigger name '${input.name}': must be a non-empty string`),
    );
  }

  try {
    validateTruncatedTriggerName(input.name);
    const trimmedTriggerInput = input.name.trim();
    const rawUnquotedTrigger = unquoteIdentifier(trimmedTriggerInput);
    const entirelyQuoted = isEntirelyQuotedIdentifier(trimmedTriggerInput);
    const parsed = parseTableReference(trimmedTriggerInput);
    const schemas = await getDatabaseSchemas(adapter);

    const state = await resolveDropTriggerScope(
      adapter,
      {
        input,
        rawUnquotedTrigger,
        entirelyQuoted,
        actualTriggerName:
          entirelyQuoted || parsed.schema === "" ? rawUnquotedTrigger : parsed.table,
        schemaPrefix:
          !entirelyQuoted && parsed.schema !== undefined && parsed.schema !== ""
            ? parsed.schema
            : null,
      },
      schemas,
      isCodeMode,
    );

    assertTriggerNameNotReserved(state.actualTriggerName, state.input.name);
    assertTriggerNameNotReserved(state.rawUnquotedTrigger, state.input.name);

    const { rows, actualTriggerName, schemaPrefix } = await lookupDropTriggerTarget(adapter, state, schemas);
    const triggerExists = rows.length > 0;
    const selectedRow = rows.find((r) => rowString(r, "schema_name").toLowerCase() === "temp") ?? rows[0];
    const resolvedSchema = schemaPrefix ?? (triggerExists && selectedRow ? rowString(selectedRow, "schema_name") : null);

    if (triggerExists) {
      await assertDropTriggerTargetSafe(adapter, state.input.name, selectedRow, resolvedSchema);
    } else {
      if (state.input.ifExists) {
        return {
          success: true,
          message: `Trigger '${state.input.name}' does not exist (no changes made)`,
        };
      }
      throw new ResourceNotFoundError(`Trigger '${state.input.name}' does not exist`, "TRIGGER_NOT_FOUND", {
        suggestion: "Trigger not found. Run sqlite_list_triggers to see available triggers.",
        resourceType: "trigger",
        resourceName: state.input.name,
      });
    }

    const fullTriggerName = resolvedSchema
      ? `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(actualTriggerName)}`
      : quoteSingleIdentifier(actualTriggerName);
    const ifExistsClause = state.input.ifExists ? "IF EXISTS " : "";
    await adapter.executeQuery(`DROP TRIGGER ${ifExistsClause}${fullTriggerName}`);

    return {
      success: true,
      message: `Trigger '${state.input.name}' dropped successfully`,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

/**
 * Drop a trigger
 */
export function createDropTriggerTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_drop_trigger",
    description: "Drop (delete) a database trigger. This is irreversible.",
    group: "schema",
    inputSchema: DropTriggerSchema,
    outputSchema: DropTriggerOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Drop Trigger"),
    handler: (params: unknown, context: RequestContext) =>
      handleDropTrigger(adapter, params, context),
  };
}
