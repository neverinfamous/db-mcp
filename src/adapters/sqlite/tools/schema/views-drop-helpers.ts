/**
 * Drop View Resolution Helpers
 *
 * Extracted from views-list-drop.ts to keep files under 500 lines and functions
 * concise with shallow nesting.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  isEntirelyQuotedIdentifier,
  isSpatialiteSystemView,
  validateTargetIdentifier,
} from "./system-filters.js";
import {
  getMasterTableForSchema,
  resolveDottedViewInMaster,
} from "./view-helpers.js";

export function throwTableCollisionError(effectiveViewInput: string): never {
  throw new ResourceNotFoundError(
    `use DROP TABLE to delete table '${effectiveViewInput}'`,
    "TABLE_ALREADY_EXISTS",
    {
      suggestion:
        "Cannot drop a table with sqlite_drop_view. Use sqlite_drop_table instead.",
      resourceType: "table",
      resourceName: effectiveViewInput,
    },
  );
}

export function validateDropViewInputs(
  rawViewName: string,
  effectiveViewInput: string,
  rawSchema: string | undefined,
): void {
  if (effectiveViewInput !== rawViewName) {
    try {
      validateTargetIdentifier(effectiveViewInput, "View");
    } catch (err: unknown) {
      const truncatedName =
        effectiveViewInput.substring(0, 50) +
        (effectiveViewInput.length > 50 ? "..." : "");
      throw new ValidationError(
        `Invalid view name '${truncatedName}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return;
  }
  if (rawSchema !== undefined) {
    try {
      validateTargetIdentifier(rawSchema, "Schema");
    } catch (err: unknown) {
      const truncatedSchema =
        rawSchema.substring(0, 50) + (rawSchema.length > 50 ? "..." : "");
      throw new ValidationError(
        `Invalid schema name '${truncatedSchema}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

export async function assertDropViewSchemaAndNameSafe(
  adapter: SqliteAdapter,
  effectiveViewInput: string,
  rawUnquotedView: string,
  actualViewName: string,
  normalizedExplicitSchema: string | undefined,
  schemaPrefix: string | null,
  dbNames: string[],
  dbNamesLower: string[],
): Promise<void> {
  if (
    normalizedExplicitSchema !== undefined &&
    !dbNamesLower.includes(normalizedExplicitSchema.toLowerCase())
  ) {
    throw new ResourceNotFoundError(
      `unknown database "${normalizedExplicitSchema}"`,
      "DATABASE_NOT_FOUND",
      {
        resourceType: "database",
        resourceName: normalizedExplicitSchema,
        suggestion:
          "Database alias not found. Check if the database was attached.",
      },
    );
  }

  if (schemaPrefix && !dbNamesLower.includes(schemaPrefix.toLowerCase())) {
    if (normalizedExplicitSchema === undefined) {
      const literalTable = await resolveDottedViewInMaster(
        adapter,
        rawUnquotedView,
        dbNames,
        false,
      );
      if (literalTable !== null) {
        throwTableCollisionError(effectiveViewInput);
      }
    }
    throw new ResourceNotFoundError(
      `unknown database "${schemaPrefix}"`,
      "DATABASE_NOT_FOUND",
      {
        resourceType: "database",
        resourceName: schemaPrefix,
        suggestion:
          "Database alias not found. Check if the database was attached.",
      },
    );
  }

  const unquotedRawTable = unquoteIdentifier(
    parseTableReference(rawUnquotedView).table.trim(),
  ).trim();
  if (
    isSpatialiteSystemView(actualViewName) ||
    isSpatialiteSystemView(rawUnquotedView) ||
    actualViewName.toLowerCase().startsWith("sqlite_") ||
    rawUnquotedView.toLowerCase().startsWith("sqlite_") ||
    unquotedRawTable.toLowerCase().startsWith("sqlite_")
  ) {
    throw new ValidationError(
      `Cannot drop system view '${effectiveViewInput}'`,
      "SYSTEM_VIEW_PROTECTED",
    );
  }
}

async function resolveOuterQuotedDropViewTarget(
  adapter: SqliteAdapter,
  effectiveViewInput: string,
  rawUnquotedView: string,
  normalizedExplicitSchema: string | undefined,
  rawSchemaInput: string | undefined,
  dbNames: string[],
): Promise<{
  actualViewName: string;
  resolvedSchema: string;
  viewName: string;
  viewExists: boolean;
  outerQuotedSchemaTarget: { matchedDb: string; unquotedTable: string } | null;
} | null> {
  if (!isEntirelyQuotedIdentifier(effectiveViewInput.trim())) return null;
  const parsedUnquoted = parseTableReference(rawUnquotedView);
  if (
    parsedUnquoted.schema === undefined ||
    parsedUnquoted.schema === "" ||
    parsedUnquoted.table.trim() === ""
  ) {
    return null;
  }

  const unquotedSchema = unquoteIdentifier(parsedUnquoted.schema.trim()).trim();
  const unquotedTable = unquoteIdentifier(parsedUnquoted.table.trim()).trim();
  const matchedDb = dbNames.find(
    (d) => d.toLowerCase() === unquotedSchema.toLowerCase(),
  );
  if (matchedDb === undefined) return null;

  if (
    normalizedExplicitSchema !== undefined &&
    matchedDb.toLowerCase() !== normalizedExplicitSchema.toLowerCase()
  ) {
    const explicitMaster = getMasterTableForSchema(normalizedExplicitSchema);
    const litTblRes = await adapter.executeQuery(
      `SELECT 1 FROM ${explicitMaster} WHERE type='table' AND name=? COLLATE NOCASE`,
      [rawUnquotedView],
    );
    if ((litTblRes.rows?.length ?? 0) > 0) {
      throwTableCollisionError(effectiveViewInput);
    }
    throw new ValidationError(
      `Conflicting schema definitions: '${rawSchemaInput}' vs '${unquotedSchema}'`,
      "VALIDATION_ERROR",
    );
  }
  if (
    isSpatialiteSystemView(unquotedTable) ||
    unquotedTable.toLowerCase().startsWith("sqlite_")
  ) {
    throw new ValidationError(
      `Cannot drop system view '${effectiveViewInput}'`,
      "SYSTEM_VIEW_PROTECTED",
    );
  }

  const targetMaster = getMasterTableForSchema(matchedDb);
  const schemaRes = await adapter.executeQuery(
    `SELECT name FROM ${targetMaster} WHERE type='view' AND name=? COLLATE NOCASE`,
    [unquotedTable],
  );
  if ((schemaRes.rows?.length ?? 0) > 0) {
    return {
      actualViewName: unquotedTable,
      resolvedSchema: matchedDb,
      viewName: `${quoteSingleIdentifier(matchedDb)}.${quoteSingleIdentifier(unquotedTable)}`,
      viewExists: true,
      outerQuotedSchemaTarget: null,
    };
  }
  return {
    actualViewName: unquotedTable,
    resolvedSchema: matchedDb,
    viewName: "",
    viewExists: false,
    outerQuotedSchemaTarget: { matchedDb, unquotedTable },
  };
}

function buildDropViewExistenceQuery(
  schemaPrefix: string | null,
  actualViewName: string,
  dbNames: string[],
): { checkQuery: string; queryParams: unknown[] } {
  if (schemaPrefix) {
    const targetMaster = getMasterTableForSchema(schemaPrefix);
    return {
      checkQuery: `SELECT '${schemaPrefix.replace(/'/g, "''")}' as schema_name, name FROM ${targetMaster} WHERE type='view' AND name=? COLLATE NOCASE`,
      queryParams: [actualViewName],
    };
  }
  const queryParams: unknown[] = [];
  const checkQuery = dbNames
    .map((dbName) => {
      const master = getMasterTableForSchema(dbName);
      const label =
        dbName.toLowerCase() === "temp"
          ? "temp"
          : dbName.toLowerCase() === "main"
            ? "main"
            : dbName.replace(/'/g, "''");
      queryParams.push(actualViewName);
      return `SELECT '${label}' as schema_name, name FROM ${master} WHERE type='view' AND name=? COLLATE NOCASE`;
    })
    .join(" UNION ALL ");
  return { checkQuery, queryParams };
}

async function tryResolveFallbackDottedView(
  adapter: SqliteAdapter,
  schemaPrefix: string | null,
  normalizedExplicitSchema: string | undefined,
  rawUnquotedView: string,
  dbNames: string[],
): Promise<{
  actualViewName: string;
  resolvedSchema: string;
  viewName: string;
} | null> {
  if (normalizedExplicitSchema !== undefined && schemaPrefix) {
    const targetMaster = getMasterTableForSchema(schemaPrefix);
    const litRes = await adapter.executeQuery(
      `SELECT name FROM ${targetMaster} WHERE type='view' AND name=? COLLATE NOCASE`,
      [rawUnquotedView],
    );
    if ((litRes.rows?.length ?? 0) > 0) {
      return {
        actualViewName: rawUnquotedView,
        resolvedSchema: schemaPrefix,
        viewName: `${quoteSingleIdentifier(schemaPrefix)}.${quoteSingleIdentifier(rawUnquotedView)}`,
      };
    }
    return null;
  }
  if (normalizedExplicitSchema === undefined) {
    const resolvedLiteral = await resolveDottedViewInMaster(
      adapter,
      rawUnquotedView,
      dbNames,
      true,
    );
    if (resolvedLiteral) {
      const resolvedSchema = resolvedLiteral.schema ?? "main";
      return {
        actualViewName: resolvedLiteral.table,
        resolvedSchema,
        viewName: `${quoteSingleIdentifier(resolvedSchema)}.${quoteSingleIdentifier(resolvedLiteral.table)}`,
      };
    }
  }
  return null;
}

function selectMatchedDropViewSchema(
  rows: readonly Record<string, unknown>[],
  schemaPrefix: string | null,
): string | null {
  if (schemaPrefix !== null) return schemaPrefix;
  if (rows.length === 0) return null;
  const rowSchema = (r: Record<string, unknown>): string =>
    typeof r["schema_name"] === "string" ? r["schema_name"] : "";
  const selectedRow =
    rows.find((r) => rowSchema(r).toLowerCase() === "temp") ??
    rows.find((r) => rowSchema(r).toLowerCase() === "main") ??
    rows[0];
  return selectedRow ? rowSchema(selectedRow) || "main" : null;
}

export async function lookupDropViewExistence(
  adapter: SqliteAdapter,
  effectiveViewInput: string,
  rawUnquotedView: string,
  normalizedExplicitSchema: string | undefined,
  rawSchemaInput: string | undefined,
  parsed: { schema?: string; table: string },
  initialViewName: string,
  dbNames: string[],
): Promise<{
  viewExists: boolean;
  actualViewName: string;
  resolvedSchema: string | null;
  viewName: string;
  outerQuotedSchemaTarget: { matchedDb: string; unquotedTable: string } | null;
}> {
  const schemaPrefix = parsed.schema ?? null;
  let actualViewName = parsed.table;
  let viewName = initialViewName;

  const { checkQuery, queryParams } = buildDropViewExistenceQuery(
    schemaPrefix,
    actualViewName,
    dbNames,
  );
  const existsResult = await adapter.executeQuery(checkQuery, queryParams);
  const rows = existsResult.rows ?? [];
  let viewExists = rows.length > 0;
  let resolvedSchema = selectMatchedDropViewSchema(rows, schemaPrefix);

  if (!viewExists && parsed.schema !== undefined) {
    const dotted = await tryResolveFallbackDottedView(
      adapter,
      schemaPrefix,
      normalizedExplicitSchema,
      rawUnquotedView,
      dbNames,
    );
    if (dotted !== null) {
      actualViewName = dotted.actualViewName;
      resolvedSchema = dotted.resolvedSchema;
      viewName = dotted.viewName;
      viewExists = true;
    }
  }

  let outerQuotedSchemaTarget: { matchedDb: string; unquotedTable: string } | null =
    null;
  if (!viewExists) {
    const outerRes = await resolveOuterQuotedDropViewTarget(
      adapter,
      effectiveViewInput,
      rawUnquotedView,
      normalizedExplicitSchema,
      rawSchemaInput,
      dbNames,
    );
    if (outerRes !== null) {
      if (outerRes.viewExists) {
        actualViewName = outerRes.actualViewName;
        resolvedSchema = outerRes.resolvedSchema;
        viewName = outerRes.viewName;
        viewExists = true;
      } else {
        outerQuotedSchemaTarget = outerRes.outerQuotedSchemaTarget;
      }
    }
  }

  return {
    viewExists,
    actualViewName,
    resolvedSchema,
    viewName,
    outerQuotedSchemaTarget,
  };
}

export async function checkMissingViewTableCollision(
  adapter: SqliteAdapter,
  schemaPrefix: string | null,
  parsedHasSchema: boolean,
  normalizedExplicitSchema: string | undefined,
  actualViewName: string,
  rawUnquotedView: string,
  dbNames: string[],
  outerQuotedSchemaTarget: { matchedDb: string; unquotedTable: string } | null,
): Promise<boolean> {
  let tableExists: boolean;
  if (schemaPrefix) {
    const targetMaster = getMasterTableForSchema(schemaPrefix);
    const tblRes = await adapter.executeQuery(
      `SELECT 1 FROM ${targetMaster} WHERE type='table' AND name=? COLLATE NOCASE`,
      [actualViewName],
    );
    tableExists = (tblRes.rows?.length ?? 0) > 0;
    if (!tableExists && parsedHasSchema) {
      if (normalizedExplicitSchema !== undefined) {
        const litTblRes = await adapter.executeQuery(
          `SELECT 1 FROM ${targetMaster} WHERE type='table' AND name=? COLLATE NOCASE`,
          [rawUnquotedView],
        );
        tableExists = (litTblRes.rows?.length ?? 0) > 0;
      } else {
        const litTbl = await resolveDottedViewInMaster(
          adapter,
          rawUnquotedView,
          dbNames,
          false,
        );
        tableExists = litTbl !== null;
      }
    }
  } else {
    const tblParams: unknown[] = [];
    const tblUnion = dbNames
      .map((dbName) => {
        tblParams.push(actualViewName);
        return `SELECT 1 FROM ${getMasterTableForSchema(dbName)} WHERE type='table' AND name=? COLLATE NOCASE`;
      })
      .join(" UNION ALL ");
    const tblRes = await adapter.executeQuery(tblUnion, tblParams);
    tableExists = (tblRes.rows?.length ?? 0) > 0;
  }

  if (!tableExists && outerQuotedSchemaTarget !== null) {
    const targetMaster = getMasterTableForSchema(
      outerQuotedSchemaTarget.matchedDb,
    );
    const qTblRes = await adapter.executeQuery(
      `SELECT 1 FROM ${targetMaster} WHERE type='table' AND name=? COLLATE NOCASE`,
      [outerQuotedSchemaTarget.unquotedTable],
    );
    tableExists = (qTblRes.rows?.length ?? 0) > 0;
  }

  return tableExists;
}
