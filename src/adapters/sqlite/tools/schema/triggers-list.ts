/**
 * List Triggers Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  collectShadowTablesInSchema,
  isSpatialiteSystemTable,
  isSpatialiteSystemTrigger,
  getDatabaseSchemas,
  resolveExplicitSchema,
} from "./system-filters.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  ListTriggersSchema,
  ListTriggersValidationSchema,
  ListTriggersCodeModeValidationSchema,
  ListTriggersOutputSchema,
} from "../../schemas/schema.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { parseTriggerDetails } from "./triggers-helpers.js";
import { resolveSwappedSchemaAndTable } from "./constraints-helpers.js";
import { resolveListTriggersTableFilter } from "./triggers-list-helpers.js";

async function buildListTriggersQuery(
  adapter: SqliteAdapter,
  schemaPrefix: string | null,
  actualTableName: string | undefined,
  resolvedTableSchema: string | null,
): Promise<{ sql: string; queryParams: unknown[] }> {
  const queryParams: unknown[] = [];
  let sql: string;

  if (schemaPrefix) {
    sql =
      schemaPrefix.toLowerCase() === "temp"
        ? "SELECT 'temp' AS schema_name, name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'trigger'"
        : `SELECT '${schemaPrefix.replace(/'/g, "''")}' AS schema_name, name, tbl_name, sql FROM ${quoteSingleIdentifier(schemaPrefix)}.sqlite_master WHERE type = 'trigger'`;
  } else {
    const allSchemas = await getDatabaseSchemas(adapter);
    const scopeSchema = actualTableName !== undefined ? resolvedTableSchema : null;
    const schemas =
      scopeSchema !== null && scopeSchema !== ""
        ? allSchemas.filter(
            (s) =>
              s.toLowerCase() === scopeSchema.toLowerCase() ||
              s.toLowerCase() === "temp",
          )
        : allSchemas;
    const queries = schemas.map((schema) =>
      schema.toLowerCase() === "temp"
        ? `SELECT 'temp' AS schema_name, name, tbl_name, sql FROM sqlite_temp_master WHERE type = 'trigger'`
        : `SELECT '${schema.replace(/'/g, "''")}' AS schema_name, name, tbl_name, sql FROM ${quoteSingleIdentifier(schema)}.sqlite_master WHERE type = 'trigger'`,
    );
    sql = `SELECT schema_name, name, tbl_name, sql FROM (\n  ${queries.join("\n  UNION ALL\n  ")}\n) WHERE 1=1`;
  }

  if (actualTableName) {
    sql += " AND tbl_name = ? COLLATE NOCASE";
    queryParams.push(actualTableName);
  }
  sql += " ORDER BY tbl_name, name";
  return { sql, queryParams };
}

async function formatAndFilterTriggerRows(
  adapter: SqliteAdapter,
  rows: Record<string, unknown>[],
  excludeSystemTriggers: boolean,
  actualTableName: string | undefined,
): Promise<
  { name: string; table: string; event: string; timing: string; sql: string }[]
> {
  const shadowBySchema = new Map<string, Set<string>>();
  if (excludeSystemTriggers && rows.length > 0) {
    const uniqueSchemas = [
      ...new Set(
        rows.map((r) => rowString(r, "schema_name")).filter((s) => s !== ""),
      ),
    ];
    const shadowPairs = await Promise.all(
      uniqueSchemas.map(
        async (schemaName) =>
          [
            schemaName.toLowerCase(),
            await collectShadowTablesInSchema(adapter, schemaName),
          ] as const,
      ),
    );
    for (const [key, set] of shadowPairs) {
      shadowBySchema.set(key, set);
    }
  }

  const triggers: {
    name: string;
    table: string;
    event: string;
    timing: string;
    sql: string;
  }[] = [];

  for (const row of rows) {
    const schemaKey = rowString(row, "schema_name").toLowerCase();
    const tblName = rowString(row, "tbl_name");
    if (
      excludeSystemTriggers &&
      (isSpatialiteSystemTable(tblName) ||
        (shadowBySchema.get(schemaKey)?.has(tblName.toLowerCase()) ?? false) ||
        (actualTableName === undefined && tblName.toLowerCase().startsWith("_mcp_")))
    ) {
      continue;
    }

    const triggerName = rowString(row, "name");
    if (
      excludeSystemTriggers &&
      (isSpatialiteSystemTrigger(triggerName) ||
        triggerName.toLowerCase().startsWith("_mcp_"))
    ) {
      continue;
    }

    const triggerSql = rowString(row, "sql");
    const { event, timing } = parseTriggerDetails(triggerSql);
    triggers.push({ name: triggerName, table: tblName, event, timing, sql: triggerSql });
  }
  return triggers;
}

async function handleListTriggers(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  try {
    const isCodeMode = context.isCodeMode === true;
    // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    let input = isCodeMode
      ? ListTriggersCodeModeValidationSchema.parse(params)
      : ListTriggersValidationSchema.parse(params);

    let schemaPrefix: string | null = null;
    let actualTableName: string | undefined = input.table;
    let resolvedTableSchema: string | null = null;

    if (input.schema !== undefined) {
      if (isCodeMode && input.table !== undefined) {
        const swapped = await resolveSwappedSchemaAndTable(
          adapter,
          input.schema,
          input.table,
        );
        schemaPrefix = swapped.resolvedInputSchema;
        input = {
          ...input,
          table: swapped.tableInput,
          schema: swapped.schemaInput,
        };
        actualTableName = swapped.tableInput;
      } else {
        schemaPrefix = await resolveExplicitSchema(adapter, input.schema);
      }
    }

    if (input.table !== undefined) {
      ({ schemaPrefix, actualTableName, resolvedTableSchema } =
        await resolveListTriggersTableFilter(
          adapter,
          input.table,
          schemaPrefix,
          isCodeMode,
        ));
    }

    const { sql, queryParams } = await buildListTriggersQuery(
      adapter,
      schemaPrefix,
      actualTableName,
      resolvedTableSchema,
    );
    const result = await adapter.executeReadQuery(sql, queryParams);
    const triggers = await formatAndFilterTriggerRows(
      adapter,
      result.rows ?? [],
      input.excludeSystemTriggers,
      actualTableName,
    );

    return {
      success: true,
      count: triggers.length,
      triggers,
    };
  } catch (error: unknown) {
    return formatHandlerError(error);
  }
}

export function createListTriggersTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_list_triggers",
    description:
      "List database triggers. Optionally filter by associated table name. Shows trigger name, table, event type (INSERT/UPDATE/DELETE), timing (BEFORE/AFTER/INSTEAD OF), and full SQL definition.",
    group: "schema",
    inputSchema: ListTriggersSchema,
    outputSchema: ListTriggersOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("List Triggers"),
    handler: (params: unknown, context: RequestContext) =>
      handleListTriggers(adapter, params, context),
  };
}
