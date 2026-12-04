/**
 * Target Resolution Sub-Helpers for Database Storage Statistics (dbstat)
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
  parseTableReference,
} from "../../../../utils/index.js";
import type { DbStatInput } from "../../schemas/virtual.js";
import { rowString } from "../../../../utils/row-accessors.js";
import {
  buildAdminSchemaSearchOrder,
  checkAdminObjectExistsInDb,
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "../admin/helpers.js";

export interface DbStatMutableTargetState {
  normalizedSchema: string | undefined;
  hasExplicitSchema: boolean;
  dbName: string;
  tableName: string | undefined;
  effectiveTableInput: string | undefined;
  trimmedTarget: string;
  isTargetQuoted: boolean;
  unquotedRaw: string;
  parsed: { schema?: string | undefined; table: string };
  resolvedFromExactCheck: boolean;
}

export function isOuterQuoted(str: string): boolean {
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

export async function runDbStatCatalogQuery(
  adapter: SqliteAdapter,
  sql: string,
): Promise<{ rows?: Record<string, unknown>[] } | undefined> {
  return (await adapter.executeQuery(sql)) ?? (await adapter.executeReadQuery(sql));
}

function validateSwappedDbStatTableRef(
  swappedTable: string,
  state: DbStatMutableTargetState,
): void {
  state.effectiveTableInput = swappedTable;
  state.unquotedRaw = unquoteIdentifier(swappedTable);
  state.trimmedTarget = swappedTable.trim();
  state.isTargetQuoted = isOuterQuoted(state.trimmedTarget);
  state.parsed = parseTableReference(swappedTable);
  if (
    (!state.isTargetQuoted && /^\.+$/.test(state.trimmedTarget)) ||
    state.unquotedRaw.trim() === ""
  ) {
    quoteSingleIdentifier("");
  }
  quoteSingleIdentifier(state.unquotedRaw.trim());
  if (state.parsed.schema === undefined) return;
  if (
    (!state.isTargetQuoted && /^\.+$/.test(state.parsed.table.trim())) ||
    state.parsed.table.trim() === ""
  ) {
    quoteSingleIdentifier("");
  }
  quoteSingleIdentifier(state.parsed.table.trim());
  if (
    state.parsed.schema !== "" ||
    /^(""|''|``|\[\]|\s*["'`[][\s]*["'`\]])\./.test(state.trimmedTarget)
  ) {
    quoteSingleIdentifier(state.parsed.schema.trim());
  }
}

async function resolveCodeModeMissingSchema(
  adapter: SqliteAdapter,
  input: DbStatInput,
  attachedDbs: string[],
  currentSchema: string,
  state: DbStatMutableTargetState,
): Promise<void> {
  const trimmedUnquoted = state.unquotedRaw.trim();
  const targetLower = trimmedUnquoted.toLowerCase();
  let targetAsDb = attachedDbs.find(
    (d) =>
      d.toLowerCase() === targetLower &&
      d.toLowerCase() !== "main" &&
      d.toLowerCase() !== "temp",
  );
  if (
    targetAsDb === undefined &&
    (targetLower === "main" || targetLower === "temp") &&
    currentSchema !== "" &&
    (await checkAdminObjectExistsInDb(adapter, targetLower, currentSchema))
  ) {
    targetAsDb = targetLower;
  }
  if (targetAsDb !== undefined) {
    const swappedTable = input.schema ?? currentSchema;
    state.normalizedSchema = targetAsDb;
    state.dbName = normalizeDbName(targetAsDb);
    validateSwappedDbStatTableRef(swappedTable, state);
    return;
  }

  const searchOrder = buildAdminSchemaSearchOrder(attachedDbs);
  const { schemaParamExists, targetExists } =
    currentSchema === ""
      ? { schemaParamExists: false, targetExists: false }
      : await searchOrder.reduce<
          Promise<{ schemaParamExists: boolean; targetExists: boolean }>
        >(
          async (accPromise, sName) => {
            const acc = await accPromise;
            const schemaParamExists =
              acc.schemaParamExists ||
              (await checkAdminObjectExistsInDb(adapter, sName, currentSchema));
            const targetExists =
              acc.targetExists ||
              (trimmedUnquoted !== "" &&
                (await checkAdminObjectExistsInDb(adapter, sName, trimmedUnquoted)));
            return { schemaParamExists, targetExists };
          },
          Promise.resolve({ schemaParamExists: false, targetExists: false }),
        );

  if (schemaParamExists && !targetExists && input.table !== undefined) {
    const validatedSwappedSchema = validateAdminSchemaIdentifier(input.table);
    const swappedTable = input.schema ?? currentSchema;
    state.effectiveTableInput = swappedTable;
    state.normalizedSchema = validatedSwappedSchema;
    state.dbName = normalizeDbName(validatedSwappedSchema);
    state.unquotedRaw = unquoteIdentifier(swappedTable);
    state.trimmedTarget = swappedTable.trim();
    state.isTargetQuoted = isOuterQuoted(state.trimmedTarget);
    state.parsed = parseTableReference(swappedTable);
    return;
  }
  state.normalizedSchema = validateAdminSchemaIdentifier(
    input.schema ?? currentSchema,
  );
}

export async function resolveDbStatWithExplicitSchema(
  adapter: SqliteAdapter,
  input: DbStatInput,
  currentSchema: string,
  isCodeMode: boolean,
  state: DbStatMutableTargetState,
): Promise<void> {
  const schemaLower = currentSchema.toLowerCase();
  const attachedDbs = await getAttachedDatabaseNames(adapter);
  const matchedSchemaDb = attachedDbs.find(
    (d) => d.toLowerCase() === schemaLower,
  );
  if (matchedSchemaDb !== undefined) {
    state.dbName = normalizeDbName(matchedSchemaDb);
  } else if (isCodeMode) {
    await resolveCodeModeMissingSchema(
      adapter,
      input,
      attachedDbs,
      currentSchema,
      state,
    );
  } else {
    state.normalizedSchema = validateAdminSchemaIdentifier(
      input.schema ?? currentSchema,
    );
  }

  if (
    state.parsed.schema !== undefined &&
    state.parsed.schema !== "" &&
    state.parsed.schema.toLowerCase() === state.dbName.toLowerCase()
  ) {
    const schemaPrefix =
      state.dbName === "main" ? "" : `${quoteSingleIdentifier(state.dbName)}.`;
    try {
      const literalCheck = await runDbStatCatalogQuery(
        adapter,
        `SELECT name FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${state.unquotedRaw.replace(/'/g, "''")}' COLLATE NOCASE`,
      );
      if (literalCheck?.rows && literalCheck.rows.length > 0) {
        state.tableName = rowString(
          literalCheck.rows[0],
          "name",
          state.unquotedRaw,
        );
        state.resolvedFromExactCheck = true;
      } else {
        state.tableName = state.parsed.table;
      }
    } catch {
      state.tableName = state.parsed.table;
    }
    return;
  }
  state.tableName = state.unquotedRaw;
}

async function findTableInAttachedDbs(
  adapter: SqliteAdapter,
  attachedDbs: string[],
  unquotedRaw: string,
): Promise<{ dbName: string; tableName: string } | undefined> {
  const extraDbs = attachedDbs.filter(
    (d) => d.toLowerCase() !== "main" && d.toLowerCase() !== "temp",
  );
  return extraDbs.reduce<
    Promise<{ dbName: string; tableName: string } | undefined>
  >(async (accPromise, candDb) => {
    const prev = await accPromise;
    if (prev !== undefined) return prev;
    try {
      const extCheck = await runDbStatCatalogQuery(
        adapter,
        `SELECT name FROM ${quoteSingleIdentifier(candDb)}.sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${unquotedRaw.replace(/'/g, "''")}' COLLATE NOCASE`,
      );
      if (extCheck?.rows && extCheck.rows.length > 0) {
        return {
          dbName: candDb,
          tableName: rowString(extCheck.rows[0], "name", unquotedRaw),
        };
      }
    } catch {
      // Ignore unreadable attached DB
    }
    return undefined;
  }, Promise.resolve(undefined));
}

export async function resolveDbStatWithoutExplicitSchema(
  adapter: SqliteAdapter,
  isCodeMode: boolean,
  state: DbStatMutableTargetState,
): Promise<void> {
  const escapedRaw = state.unquotedRaw.replace(/'/g, "''");
  try {
    const exactTempCheck = await runDbStatCatalogQuery(
      adapter,
      `SELECT name FROM sqlite_temp_master WHERE type IN ('table', 'index', 'view') AND name='${escapedRaw}' COLLATE NOCASE`,
    );
    if (exactTempCheck?.rows && exactTempCheck.rows.length > 0) {
      state.dbName = "temp";
      state.tableName = rowString(
        exactTempCheck.rows[0],
        "name",
        state.unquotedRaw,
      );
      state.resolvedFromExactCheck = true;
      return;
    }
  } catch {
    // Ignore
  }

  const exactCheck = await runDbStatCatalogQuery(
    adapter,
    `SELECT name FROM sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${escapedRaw}' COLLATE NOCASE`,
  );
  if (exactCheck?.rows && exactCheck.rows.length > 0) {
    state.tableName = rowString(exactCheck.rows[0], "name", state.unquotedRaw);
    state.resolvedFromExactCheck = true;
    return;
  }

  const attachedDbs = await getAttachedDatabaseNames(adapter);
  const matchedSchemaDb =
    state.parsed.schema !== undefined && state.parsed.schema !== ""
      ? attachedDbs.find(
          (d) => d.toLowerCase() === state.parsed.schema?.toLowerCase(),
        )
      : undefined;
  if (matchedSchemaDb !== undefined) {
    state.hasExplicitSchema = true;
    state.dbName = normalizeDbName(matchedSchemaDb);
    state.tableName = state.parsed.table;
    return;
  }

  const attachedMatch = await findTableInAttachedDbs(
    adapter,
    attachedDbs,
    state.unquotedRaw,
  );
  if (attachedMatch !== undefined) {
    state.dbName = attachedMatch.dbName;
    state.tableName = attachedMatch.tableName;
    state.resolvedFromExactCheck = true;
    return;
  }

  if (state.parsed.schema !== undefined && state.parsed.schema !== "") {
    state.hasExplicitSchema = true;
    state.dbName = normalizeDbName(state.parsed.schema);
    state.tableName = state.parsed.table;
    return;
  }

  const matchedAttachedDb = isCodeMode
    ? attachedDbs.find(
        (d) =>
          d.toLowerCase() === state.unquotedRaw.trim().toLowerCase() &&
          d.toLowerCase() !== "main" &&
          d.toLowerCase() !== "temp",
      )
    : undefined;
  if (matchedAttachedDb !== undefined) {
    state.dbName = matchedAttachedDb;
    state.tableName = undefined;
    state.effectiveTableInput = undefined;
    return;
  }
  state.tableName = state.unquotedRaw;
}

async function applyQuotedDottedFallback(
  adapter: SqliteAdapter,
  state: DbStatMutableTargetState,
): Promise<void> {
  const parsedUnquoted = parseTableReference(state.unquotedRaw);
  if (
    parsedUnquoted.schema === undefined ||
    parsedUnquoted.schema === "" ||
    parsedUnquoted.table.trim() === "" ||
    /^\.+$/.test(parsedUnquoted.table.trim())
  ) {
    return;
  }
  if (state.normalizedSchema !== undefined) {
    if (
      parsedUnquoted.schema.toLowerCase() === state.dbName.toLowerCase() &&
      !(await checkAdminObjectExistsInDb(
        adapter,
        state.dbName,
        state.unquotedRaw,
      ))
    ) {
      quoteSingleIdentifier(parsedUnquoted.table.trim());
      state.tableName = parsedUnquoted.table;
      state.effectiveTableInput = parsedUnquoted.table;
    }
    return;
  }
  const attachedDbs = await getAttachedDatabaseNames(adapter);
  const matchedQuotedDb = attachedDbs.find(
    (d) => d.toLowerCase() === parsedUnquoted.schema?.toLowerCase(),
  );
  if (matchedQuotedDb !== undefined) {
    quoteSingleIdentifier(parsedUnquoted.table.trim());
    state.hasExplicitSchema = true;
    state.dbName = normalizeDbName(matchedQuotedDb);
    state.tableName = parsedUnquoted.table;
    state.effectiveTableInput = state.unquotedRaw;
  }
}

export async function finalizeDbStatTableName(
  adapter: SqliteAdapter,
  isCodeMode: boolean,
  state: DbStatMutableTargetState,
): Promise<void> {
  if (state.tableName === undefined) return;
  if (
    isCodeMode &&
    !state.resolvedFromExactCheck &&
    state.isTargetQuoted &&
    state.parsed.schema === undefined
  ) {
    await applyQuotedDottedFallback(adapter, state);
  }

  const lowerTable = state.tableName.toLowerCase();
  if (
    lowerTable === "sqlite_temp_master" ||
    lowerTable === "sqlite_temp_schema"
  ) {
    // [INVARIANT] Only auto-route bare sqlite_temp_* to `temp`; explicit `main.`/`ext.` requests must fail as missing.
    if (!state.hasExplicitSchema && state.dbName === "main") {
      state.dbName = "temp";
    }
    state.tableName = lowerTable;
    return;
  }
  if (lowerTable === "sqlite_master" || lowerTable === "sqlite_schema") {
    state.tableName = lowerTable;
    return;
  }
  if (!state.resolvedFromExactCheck) {
    const schemaPrefix =
      state.dbName === "main" ? "" : `${quoteSingleIdentifier(state.dbName)}.`;
    try {
      const schemaCheck = await runDbStatCatalogQuery(
        adapter,
        `SELECT name FROM ${schemaPrefix}sqlite_master WHERE type IN ('table', 'index', 'view') AND name='${state.tableName.replace(/'/g, "''")}' COLLATE NOCASE`,
      );
      if (schemaCheck?.rows && schemaCheck.rows.length > 0) {
        state.tableName = rowString(
          schemaCheck.rows[0],
          "name",
          state.tableName,
        );
      }
    } catch {
      // Schema may not exist; handled below
    }
  }
}
