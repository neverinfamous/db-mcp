/**
 * Explicit Schema & Table Target Resolution for Text Tools
 *
 * Validates explicit `schema` aliases against attached databases, converting
 * missing explicit schemas to `DATABASE_NOT_FOUND` while preserving Code Mode
 * swapped `(table, attachedSchema)` recovery.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  getAttachedDatabaseNames,
  validateAdminSchemaIdentifier,
} from "../admin/helpers.js";
import { resolveTextValidateTableExists } from "./helpers-validate-resolution.js";

function throwDatabaseNotFound(rawSchema: string): never {
  throw new ResourceNotFoundError(
    `Database schema '${rawSchema}' does not exist`,
    "DATABASE_NOT_FOUND",
    {
      suggestion:
        "Use 'main', 'temp', or an attached database alias from PRAGMA database_list.",
      details: { resourceType: "database", resourceName: rawSchema },
    },
  );
}

function hasSwappedAttachedSchema(
  dbNames: readonly string[],
  tableHint: string | undefined,
): boolean {
  if (tableHint === undefined) {
    return false;
  }
  const trimmed = tableHint.trim();
  if (trimmed === "") {
    return false;
  }
  let parsed = parseTableReference(trimmed);
  if (parsed.schema === undefined && unquoteIdentifier(trimmed) !== trimmed) {
    parsed = parseTableReference(unquoteIdentifier(trimmed));
  }
  const cleanTable = unquoteIdentifier(parsed.table).trim().toLowerCase();
  return (
    cleanTable !== "" &&
    dbNames.some((db) => db.toLowerCase() === cleanTable)
  );
}

/**
 * Validate an explicit `schema` alias against attached databases before
 * delegating table resolution, converting missing explicit schemas to
 * `DATABASE_NOT_FOUND` rather than falling back to `main` or swapping.
 */
export async function resolveTextSchemaTarget(
  adapter: SqliteAdapter,
  schema: string | undefined,
  resolveFallback: () => Promise<{ schema: string; table: string }>,
  tableHint?: string,
): Promise<{ schema: string; table: string }> {
  if (schema === undefined) {
    return await resolveFallback();
  }

  const dbNames = await getAttachedDatabaseNames(adapter);
  const canSwapFallback = hasSwappedAttachedSchema(dbNames, tableHint);
  const trimmedSchema = schema.trim();
  let rawSchema: string;
  try {
    rawSchema = validateAdminSchemaIdentifier(schema);
  } catch (err: unknown) {
    // [INVARIANT] Swapped Code Mode `(table, schema)` calls can place a dotted
    // table name (e.g., `"dot.tbl"`) into `schema` while placing `"temp"` / `"main"`
    // in `table`. Allow fallback resolution only for non-empty dotted identifiers.
    if (
      canSwapFallback &&
      trimmedSchema !== "" &&
      !trimmedSchema.startsWith('"') &&
      trimmedSchema.includes(".") &&
      !trimmedSchema.startsWith(".") &&
      !trimmedSchema.endsWith(".")
    ) {
      try {
        quoteSingleIdentifier(trimmedSchema);
        return await resolveFallback();
      } catch {
        throw err;
      }
    }
    throw err;
  }

  const matchedDb = dbNames.find(
    (d) => d.toLowerCase() === rawSchema.toLowerCase(),
  );
  if (matchedDb !== undefined) {
    return await resolveFallback();
  }

  try {
    return await resolveFallback();
  } catch (err: unknown) {
    if (
      err instanceof ResourceNotFoundError &&
      err.code === "TABLE_NOT_FOUND"
    ) {
      throwDatabaseNotFound(rawSchema);
    }
    throw err;
  }
}

/**
 * Validate explicit `schema` (if provided) and resolve table existence for
 * text tools.
 */
export async function resolveTextTableTarget(
  adapter: SqliteAdapter,
  input: Parameters<typeof resolveTextValidateTableExists>[1] & {
    schema?: string | undefined;
  },
): Promise<{ schema: string; table: string }> {
  return resolveTextSchemaTarget(
    adapter,
    input.schema,
    () => resolveTextValidateTableExists(adapter, input),
    input.table,
  );
}
