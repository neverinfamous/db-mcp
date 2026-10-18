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
import { ValidationError } from "../../../../utils/errors/index.js";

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

export async function resolveViewTarget(
  adapter: SqliteAdapter,
  inputViewName: string,
  inputSchema: string | undefined,
  options: { checkLiteralOnConflict: boolean; viewOnly: boolean },
): Promise<{
  rawUnquotedView: string;
  normalizedExplicitSchema: string | undefined;
  parsed: { schema?: string; table: string };
  viewName: string;
  dbNames: string[];
  dbNamesLower: string[];
}> {
  const trimmedInputView = inputViewName.trim();
  const rawUnquotedView = unquoteIdentifier(trimmedInputView);
  let viewName = quoteIdentifier(trimmedInputView);
  const normalizedExplicitSchema =
    inputSchema !== undefined
      ? unquoteIdentifier(inputSchema.trim()).trim()
      : undefined;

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
              `SELECT 1 FROM ${explicitMaster} WHERE ${typeClause} AND name=? COLLATE NOCASE`,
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
    rawUnquotedView,
    normalizedExplicitSchema,
    parsed,
    viewName,
    dbNames,
    dbNamesLower,
  };
}
