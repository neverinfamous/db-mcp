/**
 * Shared View Target & Catalog Resolution Helpers
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  quoteIdentifier,
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
  validateTargetIdentifier,
} from "./system-filters.js";

export function getMasterTableForSchema(schemaName: string): string {
  const lower = schemaName.toLowerCase();
  return lower === "temp"
    ? "sqlite_temp_master"
    : lower === "main"
      ? "sqlite_master"
      : `${quoteSingleIdentifier(schemaName)}.sqlite_master`;
}

export async function getAttachedDatabaseNames(
  adapter: SqliteAdapter,
): Promise<{ dbNames: string[]; dbNamesLower: string[] }> {
  const dbListRes = await adapter.executeQuery("PRAGMA database_list");
  const dbNames =
    dbListRes.rows?.map((r) => String(r["name"])) ?? ["main", "temp"];
  if (!dbNames.some((n) => n.toLowerCase() === "temp")) {
    dbNames.push("temp");
  }
  return { dbNames, dbNamesLower: dbNames.map((n) => n.toLowerCase()) };
}

export async function resolveDottedViewInMaster(
  adapter: SqliteAdapter,
  rawUnquotedView: string,
  dbNames?: string[],
  viewOnly = false,
): Promise<{ schema?: string; table: string } | null> {
  const typeClause = viewOnly ? "type = 'view'" : "type IN ('table', 'view')";
  try {
    const tempCheck = await adapter.executeQuery(
      `SELECT 1 FROM sqlite_temp_master WHERE ${typeClause} AND name = ? COLLATE NOCASE`,
      [rawUnquotedView],
    );
    if ((tempCheck.rows?.length ?? 0) > 0) {
      return { schema: "temp", table: rawUnquotedView };
    }
    const mainCheck = await adapter.executeQuery(
      `SELECT 1 FROM sqlite_master WHERE ${typeClause} AND name = ? COLLATE NOCASE`,
      [rawUnquotedView],
    );
    if ((mainCheck.rows?.length ?? 0) > 0) {
      return { table: rawUnquotedView };
    }
    if (dbNames) {
      const auxDbs = dbNames.filter((dbName) => {
        const lower = dbName.toLowerCase();
        return lower !== "main" && lower !== "temp";
      });
      const matchedAux = await auxDbs.reduce<Promise<string | undefined>>(
        async (accPromise, dbName) => {
          const existing = await accPromise;
          if (existing !== undefined) return existing;
          const auxCheck = await adapter.executeQuery(
            `SELECT 1 FROM ${quoteSingleIdentifier(dbName)}.sqlite_master WHERE ${typeClause} AND name = ? COLLATE NOCASE`,
            [rawUnquotedView],
          );
          return (auxCheck.rows?.length ?? 0) > 0 ? dbName : undefined;
        },
        Promise.resolve(undefined),
      );
      if (matchedAux !== undefined) {
        return { schema: matchedAux, table: rawUnquotedView };
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export async function resolveListViewsScope(
  adapter: SqliteAdapter,
  inputSchema: string | undefined,
  inputPattern: string | undefined,
  isCodeMode = false,
): Promise<{ dbNames: string[]; effectivePattern: string | undefined }> {
  const { dbNames } = await getAttachedDatabaseNames(adapter);
  if (inputSchema === undefined) {
    return { dbNames, effectivePattern: inputPattern };
  }

  let effectiveSchema = inputSchema;
  let effectivePattern = inputPattern;
  const trimmedSchema = effectiveSchema.trim();
  if (
    isCodeMode &&
    !effectiveSchema.includes("\x00") &&
    trimmedSchema !== "" &&
    unquoteIdentifier(trimmedSchema).trim() !== "" &&
    effectivePattern !== undefined &&
    !effectivePattern.includes("\x00")
  ) {
    const schemaRef = parseTableReference(trimmedSchema);
    const cleanSchemaInput = unquoteIdentifier(trimmedSchema).trim();
    const isDirectMatch =
      schemaRef.schema === undefined &&
      dbNames.some((n) => n.toLowerCase() === cleanSchemaInput.toLowerCase());
    if (!isDirectMatch) {
      const trimmedPat = effectivePattern.trim();
      const patRef = parseTableReference(trimmedPat);
      const cleanPat = unquoteIdentifier(trimmedPat).trim();
      if (patRef.schema === undefined && cleanPat !== "") {
        const swappedMatches = dbNames.filter(
          (n) => n.toLowerCase() === cleanPat.toLowerCase(),
        );
        if (swappedMatches.length > 0) {
          return { dbNames: swappedMatches, effectivePattern: effectiveSchema };
        }
        if (/[%*]/.test(cleanSchemaInput) && !/[%*]/.test(cleanPat)) {
          effectiveSchema = effectivePattern;
          effectivePattern = inputSchema;
        }
      }
    }
  }

  try {
    validateTargetIdentifier(effectiveSchema, "Schema");
  } catch (err: unknown) {
    throw new ValidationError(
      `Invalid schema name '${effectiveSchema}': ${err instanceof Error ? err.message : String(err)}`,
      "VALIDATION_ERROR",
    );
  }

  const targetSchema = unquoteIdentifier(effectiveSchema.trim()).trim();
  const matchingDbs = dbNames.filter(
    (n) => n.toLowerCase() === targetSchema.toLowerCase(),
  );
  if (matchingDbs.length === 0) {
    throw new ResourceNotFoundError(
      `unknown database "${targetSchema}"`,
      "DATABASE_NOT_FOUND",
      {
        resourceType: "database",
        resourceName: targetSchema,
        suggestion:
          "Database alias not found. Check if the database was attached.",
      },
    );
  }
  return { dbNames: matchingDbs, effectivePattern };
}

interface ParsedViewTargetParts {
  effectiveViewInput: string;
  rawUnquotedView: string;
  parsed: { schema?: string; table: string };
  viewName: string;
}

function buildParsedViewParts(viewInput: string): ParsedViewTargetParts {
  const trimmedInputView = viewInput.trim();
  const rawUnquotedView = unquoteIdentifier(trimmedInputView);
  let viewName = quoteIdentifier(trimmedInputView);
  let parsed = parseTableReference(trimmedInputView);
  if (parsed.schema === "") {
    parsed = { table: rawUnquotedView };
    viewName = quoteSingleIdentifier(rawUnquotedView);
  } else if (parsed.schema !== undefined) {
    const parsedSchema = unquoteIdentifier(parsed.schema.trim()).trim();
    const parsedTable = unquoteIdentifier(parsed.table.trim());
    parsed = { schema: parsedSchema, table: parsedTable };
    viewName = `${quoteSingleIdentifier(parsedSchema)}.${quoteSingleIdentifier(parsedTable)}`;
  }
  return { effectiveViewInput: viewInput, rawUnquotedView, parsed, viewName };
}

async function isKnownOrSystemObjectName(
  adapter: SqliteAdapter,
  dbNames: string[],
  nameToFind: string,
): Promise<boolean> {
  if (
    isSpatialiteSystemView(nameToFind) ||
    isSpatialiteSystemTable(nameToFind) ||
    nameToFind.toLowerCase().startsWith("sqlite_")
  ) {
    return true;
  }
  return dbNames.reduce<Promise<boolean>>(async (accPromise, dbName) => {
    if (await accPromise) return true;
    try {
      const master = getMasterTableForSchema(dbName);
      const res = await adapter.executeQuery(
        `SELECT 1 FROM ${master} WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE`,
        [nameToFind],
      );
      return (res.rows?.length ?? 0) > 0;
    } catch {
      return false;
    }
  }, Promise.resolve(false));
}

async function trySwapCodeModeViewAndSchema(
  adapter: SqliteAdapter,
  parts: ParsedViewTargetParts,
  normalizedExplicitSchema: string,
  inputSchema: string,
  dbNames: string[],
  typeClause: string,
): Promise<{ parts: ParsedViewTargetParts; normalizedExplicitSchema: string }> {
  const viewAsSchema = dbNames.find(
    (s) => s.toLowerCase() === parts.rawUnquotedView.trim().toLowerCase(),
  );
  if (viewAsSchema !== undefined) {
    let shouldSwap = false;
    try {
      const swappedMaster = getMasterTableForSchema(viewAsSchema);
      const swappedRes = await adapter.executeQuery(
        `SELECT 1 FROM ${swappedMaster} WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE`,
        [normalizedExplicitSchema],
      );
      if ((swappedRes.rows?.length ?? 0) > 0) {
        shouldSwap = true;
      } else {
        const mainRes = await adapter.executeQuery(
          `SELECT 1 FROM sqlite_master WHERE ${typeClause} AND name=? COLLATE NOCASE UNION ALL SELECT 1 FROM sqlite_temp_master WHERE ${typeClause} AND name=? COLLATE NOCASE`,
          [parts.rawUnquotedView, parts.rawUnquotedView],
        );
        shouldSwap = (mainRes.rows?.length ?? 0) === 0;
      }
    } catch {
      // ignore
    }
    if (shouldSwap) {
      return {
        parts: buildParsedViewParts(inputSchema),
        normalizedExplicitSchema: viewAsSchema,
      };
    }
    return { parts, normalizedExplicitSchema };
  }

  let viewCanBeSchema = true;
  try {
    validateTargetIdentifier(parts.effectiveViewInput, "Schema");
  } catch {
    viewCanBeSchema = false;
  }
  const schemaArgIsObj = viewCanBeSchema
    ? await isKnownOrSystemObjectName(adapter, dbNames, normalizedExplicitSchema)
    : false;
  const viewArgIsObj = schemaArgIsObj
    ? await isKnownOrSystemObjectName(adapter, dbNames, parts.rawUnquotedView.trim())
    : false;
  if (schemaArgIsObj && !viewArgIsObj) {
    return {
      parts: buildParsedViewParts(inputSchema),
      normalizedExplicitSchema: parts.rawUnquotedView.trim(),
    };
  }
  return { parts, normalizedExplicitSchema };
}

async function resolveViewTargetSchemaConflict(
  adapter: SqliteAdapter,
  parts: ParsedViewTargetParts,
  normalizedExplicitSchema: string,
  inputSchema: string | undefined,
  dbNamesLower: string[],
  checkLiteralOnConflict: boolean,
): Promise<{ parsed: { schema?: string; table: string }; viewName: string }> {
  const parsed = parts.parsed;
  const parsedSchema = parsed.schema ?? "";
  if (normalizedExplicitSchema.toLowerCase() === parsedSchema.toLowerCase()) {
    return {
      parsed: { schema: normalizedExplicitSchema, table: parsed.table },
      viewName: `${quoteSingleIdentifier(normalizedExplicitSchema)}.${quoteSingleIdentifier(parsed.table)}`,
    };
  }

  if (dbNamesLower.includes(parsedSchema.toLowerCase())) {
    let literalExists = false;
    if (
      checkLiteralOnConflict &&
      dbNamesLower.includes(normalizedExplicitSchema.toLowerCase())
    ) {
      const explicitMaster = getMasterTableForSchema(normalizedExplicitSchema);
      try {
        const litCheck = await adapter.executeQuery(
          `SELECT 1 FROM ${explicitMaster} WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE`,
          [parts.rawUnquotedView],
        );
        literalExists = (litCheck.rows?.length ?? 0) > 0;
      } catch {
        // ignore
      }
    }
    if (!literalExists) {
      throw new ValidationError(
        `Conflicting schema definitions: '${inputSchema}' vs '${parsedSchema}'`,
        "VALIDATION_ERROR",
      );
    }
  }
  return {
    parsed: { schema: normalizedExplicitSchema, table: parts.rawUnquotedView },
    viewName: `${quoteSingleIdentifier(normalizedExplicitSchema)}.${quoteSingleIdentifier(parts.rawUnquotedView)}`,
  };
}

async function reconcileResolvedViewSchema(
  adapter: SqliteAdapter,
  parts: ParsedViewTargetParts,
  normalizedExplicitSchema: string | undefined,
  inputSchema: string | undefined,
  dbNames: string[],
  dbNamesLower: string[],
  options: { checkLiteralOnConflict: boolean; viewOnly: boolean },
): Promise<{ parsed: { schema?: string; table: string }; viewName: string }> {
  const { parsed, viewName } = parts;
  if (normalizedExplicitSchema !== undefined && parsed.schema !== undefined) {
    return resolveViewTargetSchemaConflict(
      adapter,
      parts,
      normalizedExplicitSchema,
      inputSchema,
      dbNamesLower,
      options.checkLiteralOnConflict,
    );
  }
  if (
    normalizedExplicitSchema === undefined &&
    parsed.schema !== undefined &&
    !dbNamesLower.includes(parsed.schema.toLowerCase())
  ) {
    const resolvedLiteral = await resolveDottedViewInMaster(
      adapter,
      parts.rawUnquotedView,
      dbNames,
      options.viewOnly,
    );
    if (resolvedLiteral) {
      return {
        parsed: resolvedLiteral,
        viewName: resolvedLiteral.schema
          ? `${quoteSingleIdentifier(resolvedLiteral.schema)}.${quoteSingleIdentifier(resolvedLiteral.table)}`
          : quoteSingleIdentifier(resolvedLiteral.table),
      };
    }
  } else if (
    normalizedExplicitSchema !== undefined &&
    parsed.schema === undefined
  ) {
    return {
      parsed: { schema: normalizedExplicitSchema, table: parsed.table },
      viewName: `${quoteSingleIdentifier(normalizedExplicitSchema)}.${quoteSingleIdentifier(parsed.table)}`,
    };
  }
  return { parsed, viewName };
}

export async function resolveViewTarget(
  adapter: SqliteAdapter,
  inputViewName: string,
  inputSchema: string | undefined,
  options: {
    checkLiteralOnConflict: boolean;
    viewOnly: boolean;
    isCodeMode?: boolean;
  },
): Promise<{
  effectiveViewInput: string;
  rawUnquotedView: string;
  normalizedExplicitSchema: string | undefined;
  parsed: { schema?: string; table: string };
  viewName: string;
  dbNames: string[];
  dbNamesLower: string[];
}> {
  let parts = buildParsedViewParts(inputViewName);
  let normalizedExplicitSchema: string | undefined;
  if (inputSchema !== undefined) {
    try {
      validateTargetIdentifier(inputSchema, "Schema");
      normalizedExplicitSchema = unquoteIdentifier(inputSchema.trim()).trim();
    } catch {
      normalizedExplicitSchema = undefined;
    }
  }

  const { dbNames, dbNamesLower } = await getAttachedDatabaseNames(adapter);
  const typeClause = options.viewOnly
    ? "type='view'"
    : "type IN ('table', 'view')";

  if (
    options.isCodeMode === true &&
    normalizedExplicitSchema !== undefined &&
    normalizedExplicitSchema !== "" &&
    !dbNamesLower.includes(normalizedExplicitSchema.toLowerCase()) &&
    parts.parsed.schema === undefined &&
    inputSchema !== undefined
  ) {
    ({ parts, normalizedExplicitSchema } = await trySwapCodeModeViewAndSchema(
      adapter,
      parts,
      normalizedExplicitSchema,
      inputSchema,
      dbNames,
      typeClause,
    ));
  }

  const { parsed, viewName } = await reconcileResolvedViewSchema(
    adapter,
    parts,
    normalizedExplicitSchema,
    inputSchema,
    dbNames,
    dbNamesLower,
    options,
  );

  return {
    effectiveViewInput: parts.effectiveViewInput,
    rawUnquotedView: parts.rawUnquotedView,
    normalizedExplicitSchema,
    parsed,
    viewName,
    dbNames,
    dbNamesLower,
  };
}
