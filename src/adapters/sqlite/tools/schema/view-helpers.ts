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
      for (const dbName of dbNames) {
        const lower = dbName.toLowerCase();
        if (lower === "main" || lower === "temp") continue;
        const auxCheck = await adapter.executeQuery(
          `SELECT 1 FROM ${quoteSingleIdentifier(dbName)}.sqlite_master WHERE ${typeClause} AND name = ? COLLATE NOCASE`,
          [rawUnquotedView],
        );
        if ((auxCheck.rows?.length ?? 0) > 0) {
          return { schema: dbName, table: rawUnquotedView };
        }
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
  let effectiveViewInput = inputViewName;
  let trimmedInputView = effectiveViewInput.trim();
  let rawUnquotedView = unquoteIdentifier(trimmedInputView);
  let viewName = quoteIdentifier(trimmedInputView);
  let normalizedExplicitSchema: string | undefined;
  if (inputSchema !== undefined) {
    try {
      validateTargetIdentifier(inputSchema, "Schema");
      normalizedExplicitSchema = unquoteIdentifier(inputSchema.trim()).trim();
    } catch {
      normalizedExplicitSchema = undefined;
    }
  }

  let parsed = parseTableReference(trimmedInputView);
  if (parsed.schema === "") {
    parsed = { table: rawUnquotedView };
    viewName = quoteSingleIdentifier(rawUnquotedView);
  } else if (parsed.schema !== undefined) {
    const parsedSchema = unquoteIdentifier(parsed.schema.trim()).trim();
    const parsedTable = unquoteIdentifier(parsed.table.trim());
    parsed = {
      schema: parsedSchema,
      table: parsedTable,
    };
    viewName = `${quoteSingleIdentifier(parsedSchema)}.${quoteSingleIdentifier(parsedTable)}`;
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
    parsed.schema === undefined
  ) {
    const viewAsSchema = dbNames.find(
      (s) => s.toLowerCase() === rawUnquotedView.trim().toLowerCase(),
    );
    if (viewAsSchema !== undefined && inputSchema !== undefined) {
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
            [rawUnquotedView, rawUnquotedView],
          );
          shouldSwap = (mainRes.rows?.length ?? 0) === 0;
        }
      } catch {
        // ignore
      }
      if (shouldSwap) {
        effectiveViewInput = inputSchema;
        trimmedInputView = effectiveViewInput.trim();
        rawUnquotedView = unquoteIdentifier(trimmedInputView);
        viewName = quoteIdentifier(trimmedInputView);
        normalizedExplicitSchema = viewAsSchema;
        parsed = parseTableReference(trimmedInputView);
        if (parsed.schema === "") {
          parsed = { table: rawUnquotedView };
          viewName = quoteSingleIdentifier(rawUnquotedView);
        } else if (parsed.schema !== undefined) {
          const parsedSchema = unquoteIdentifier(parsed.schema.trim()).trim();
          const parsedTable = unquoteIdentifier(parsed.table.trim());
          parsed = { schema: parsedSchema, table: parsedTable };
          viewName = `${quoteSingleIdentifier(parsedSchema)}.${quoteSingleIdentifier(parsedTable)}`;
        }
      }
    } else if (inputSchema !== undefined) {
      let viewCanBeSchema = true;
      try {
        validateTargetIdentifier(effectiveViewInput, "Schema");
      } catch {
        viewCanBeSchema = false;
      }
      const isKnownOrSystemObj = async (nameToFind: string): Promise<boolean> => {
        if (
          isSpatialiteSystemView(nameToFind) ||
          isSpatialiteSystemTable(nameToFind) ||
          nameToFind.toLowerCase().startsWith("sqlite_")
        ) {
          return true;
        }
        for (const dbName of dbNames) {
          try {
            const master = getMasterTableForSchema(dbName);
            const res = await adapter.executeQuery(
              `SELECT 1 FROM ${master} WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE`,
              [nameToFind],
            );
            if ((res.rows?.length ?? 0) > 0) return true;
          } catch {
            // ignore
          }
        }
        return false;
      };
      const schemaArgIsObj = viewCanBeSchema
        ? await isKnownOrSystemObj(normalizedExplicitSchema)
        : false;
      const viewArgIsObj = schemaArgIsObj
        ? await isKnownOrSystemObj(rawUnquotedView.trim())
        : false;
      if (schemaArgIsObj && !viewArgIsObj) {
        const swappedSchema = rawUnquotedView.trim();
        effectiveViewInput = inputSchema;
        trimmedInputView = effectiveViewInput.trim();
        rawUnquotedView = unquoteIdentifier(trimmedInputView);
        viewName = quoteIdentifier(trimmedInputView);
        normalizedExplicitSchema = swappedSchema;
        parsed = parseTableReference(trimmedInputView);
        if (parsed.schema === "") {
          parsed = { table: rawUnquotedView };
          viewName = quoteSingleIdentifier(rawUnquotedView);
        } else if (parsed.schema !== undefined) {
          const parsedSchema = unquoteIdentifier(parsed.schema.trim()).trim();
          const parsedTable = unquoteIdentifier(parsed.table.trim());
          parsed = { schema: parsedSchema, table: parsedTable };
          viewName = `${quoteSingleIdentifier(parsedSchema)}.${quoteSingleIdentifier(parsedTable)}`;
        }
      }
    }
  }

  if (normalizedExplicitSchema !== undefined && parsed.schema !== undefined) {
    if (
      normalizedExplicitSchema.toLowerCase() !== parsed.schema.toLowerCase()
    ) {
      if (dbNamesLower.includes(parsed.schema.toLowerCase())) {
        let literalExists = false;
        if (
          options.checkLiteralOnConflict &&
          dbNamesLower.includes(normalizedExplicitSchema.toLowerCase())
        ) {
          const explicitMaster = getMasterTableForSchema(
            normalizedExplicitSchema,
          );
          try {
            const litCheck = await adapter.executeQuery(
              `SELECT 1 FROM ${explicitMaster} WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE`,
              [rawUnquotedView],
            );
            literalExists = (litCheck.rows?.length ?? 0) > 0;
          } catch {
            // ignore
          }
        }
        if (!literalExists) {
          throw new ValidationError(
            `Conflicting schema definitions: '${inputSchema}' vs '${parsed.schema}'`,
            "VALIDATION_ERROR",
          );
        }
      }
      parsed = { schema: normalizedExplicitSchema, table: rawUnquotedView };
      viewName = `${quoteSingleIdentifier(normalizedExplicitSchema)}.${quoteSingleIdentifier(rawUnquotedView)}`;
    } else {
      parsed = { schema: normalizedExplicitSchema, table: parsed.table };
      viewName = `${quoteSingleIdentifier(normalizedExplicitSchema)}.${quoteSingleIdentifier(parsed.table)}`;
    }
  } else if (
    normalizedExplicitSchema === undefined &&
    parsed.schema !== undefined &&
    !dbNamesLower.includes(parsed.schema.toLowerCase())
  ) {
    const resolvedLiteral = await resolveDottedViewInMaster(
      adapter,
      rawUnquotedView,
      dbNames,
      options.viewOnly,
    );
    if (resolvedLiteral) {
      parsed = resolvedLiteral;
      viewName = parsed.schema
        ? `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.table)}`
        : quoteSingleIdentifier(parsed.table);
    }
  } else if (
    normalizedExplicitSchema !== undefined &&
    parsed.schema === undefined
  ) {
    parsed = { schema: normalizedExplicitSchema, table: parsed.table };
    viewName = `${quoteSingleIdentifier(normalizedExplicitSchema)}.${quoteSingleIdentifier(parsed.table)}`;
  }

  return {
    effectiveViewInput,
    rawUnquotedView,
    normalizedExplicitSchema,
    parsed,
    viewName,
    dbNames,
    dbNamesLower,
  };
}
