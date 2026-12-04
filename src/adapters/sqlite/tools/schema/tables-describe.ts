/**
 * Describe Table Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";
import {
  DescribeTableSchema,
  DescribeTableValidationSchema,
  DescribeTableCodeModeValidationSchema,
  DescribeTableOutputSchema,
} from "../../schemas/schema.js";
import { parseAndValidateTableRef } from "./system-filters.js";
import {
  SQLITE_PRAGMA_COLUMN_HIDDEN_VIRTUAL,
  SQLITE_PRAGMA_COLUMN_HIDDEN_STORED,
  SQLITE_PRAGMA_NULLABLE,
  SQLITE_PRAGMA_IS_PK,
} from "../../../../constants/sqlite-pragmas.js";
import { extractGeneratedExpression } from "./tables-ddl-helpers.js";
import {
  resolveDescribeWithExplicitSchema,
  resolveDescribeWithoutExplicitSchema,
  type DescribeTableInputShape,
} from "./tables-describe-helpers.js";

export interface EnrichedColumn {
  name: string;
  type: string;
  nullable?: boolean;
  primaryKey?: boolean;
  defaultValue?: unknown;
  isGenerated?: boolean;
  generatedExpression?: string;
  generatedType?: "VIRTUAL" | "STORED";
}

async function findTableDdlInDatabase(
  adapter: SqliteAdapter,
  schemaName: string | null,
  baseName: string,
): Promise<string> {
  if (schemaName) {
    const masterTbl =
      schemaName.toLowerCase() === "temp"
        ? "sqlite_temp_master"
        : schemaName.toLowerCase() === "main"
          ? "sqlite_master"
          : `${quoteSingleIdentifier(schemaName)}.sqlite_master`;
    const ddlResult = await adapter.executeReadQuery(
      `SELECT sql FROM ${masterTbl} WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
      [baseName],
    );
    return rowString(ddlResult.rows?.[0], "sql");
  }

  try {
    const tempDdlResult = await adapter.executeReadQuery(
      "SELECT sql FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE",
      [baseName],
    );
    const tempDdl = rowString(tempDdlResult.rows?.[0], "sql");
    if (tempDdl) return tempDdl;
  } catch {
    // ignore
  }

  const mainDdlResult = await adapter.executeReadQuery(
    "SELECT sql FROM sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE",
    [baseName],
  );
  const mainDdl = rowString(mainDdlResult.rows?.[0], "sql");
  if (mainDdl) return mainDdl;

  try {
    const dbList = await adapter.executeReadQuery("PRAGMA database_list");
    const attachedNames = (dbList.rows ?? [])
      .map((r) => rowString(r, "name"))
      .filter((name) => name !== "" && name !== "main" && name !== "temp");
    return await attachedNames.reduce<Promise<string>>(
      async (accPromise, dbName) => {
        const found = await accPromise;
        if (found) return found;
        const attachedDdl = await adapter.executeReadQuery(
          `SELECT sql FROM ${quoteSingleIdentifier(dbName)}.sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
          [baseName],
        );
        return rowString(attachedDdl.rows?.[0], "sql");
      },
      Promise.resolve(""),
    );
  } catch {
    return "";
  }
}

async function enrichGeneratedColumns(
  adapter: SqliteAdapter,
  parsed: { schema?: string; table: string },
  enrichedColumns: EnrichedColumn[],
): Promise<void> {
  try {
    const pragmaQuery = parsed.schema
      ? `PRAGMA ${quoteSingleIdentifier(parsed.schema)}.table_xinfo(${quoteSingleIdentifier(parsed.table)})`
      : `PRAGMA table_xinfo(${quoteSingleIdentifier(parsed.table)})`;
    const xinfoResult = await adapter.executeReadQuery(pragmaQuery);
    if (!xinfoResult.rows || xinfoResult.rows.length === 0) return;

    const hasGenerated = xinfoResult.rows.some((row) => {
      const hidden = rowNumber(row, "hidden");
      return hidden === 2 || hidden === 3;
    });
    if (!hasGenerated) return;

    const ddl = await findTableDdlInDatabase(
      adapter,
      parsed.schema ? parsed.schema : null,
      parsed.table,
    );

    for (const row of xinfoResult.rows) {
      const colName = rowString(row, "name");
      const hidden = rowNumber(row, "hidden");
      if (
        hidden !== SQLITE_PRAGMA_COLUMN_HIDDEN_VIRTUAL &&
        hidden !== SQLITE_PRAGMA_COLUMN_HIDDEN_STORED
      ) {
        continue;
      }
      let enriched = enrichedColumns.find((c) => c.name === colName);
      if (!enriched) {
        enriched = {
          name: colName,
          type: rowString(row, "type"),
          nullable: row["notnull"] === SQLITE_PRAGMA_NULLABLE,
          primaryKey: row["pk"] === SQLITE_PRAGMA_IS_PK,
        };
        if (row["dflt_value"] !== undefined) {
          enriched.defaultValue = row["dflt_value"];
        }
        enrichedColumns.push(enriched);
      }
      enriched.isGenerated = true;
      enriched.generatedType =
        hidden === SQLITE_PRAGMA_COLUMN_HIDDEN_STORED ? "STORED" : "VIRTUAL";
      const expr = extractGeneratedExpression(ddl, colName);
      if (expr) enriched.generatedExpression = expr;
    }
  } catch {
    // table_xinfo may not be available in older SQLite — silently skip enrichment
  }
}

async function handleDescribeTable(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: DescribeTableInputShape;
  try {
    // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    input = isCodeMode
      ? DescribeTableCodeModeValidationSchema.parse(params)
      : DescribeTableValidationSchema.parse(params);
  } catch (error: unknown) {
    return { ...formatHandlerError(error), table: "", columns: [] };
  }

  let parsed: { schema?: string; table: string };
  let rawUnquotedTable: string;
  try {
    ({ parsed, rawUnquotedTable } = parseAndValidateTableRef(input.table));
  } catch (err: unknown) {
    return {
      ...formatHandlerError(
        new ValidationError(
          `Invalid table name: ${err instanceof Error ? err.message : String(err)}`,
        ),
      ),
      table:
        input.table.substring(0, 50) + (input.table.length > 50 ? "..." : ""),
      columns: [],
    };
  }

  try {
    let targetTableRef: string;
    if (input.schema !== undefined) {
      ({ input, parsed, targetTableRef } =
        await resolveDescribeWithExplicitSchema(
          adapter,
          input,
          parsed,
          rawUnquotedTable,
          isCodeMode,
        ));
    } else {
      ({ parsed, targetTableRef } = await resolveDescribeWithoutExplicitSchema(
        adapter,
        input.table,
        parsed,
        rawUnquotedTable,
      ));
    }

    const tableInfo = await adapter.describeTable(targetTableRef);
    const enrichedColumns: EnrichedColumn[] = (tableInfo.columns ?? []).map((c) => {
      const col: EnrichedColumn = { name: c.name, type: c.type };
      if (c.nullable !== undefined) col.nullable = c.nullable;
      if (c.primaryKey !== undefined) col.primaryKey = c.primaryKey;
      if (c.defaultValue !== undefined) col.defaultValue = c.defaultValue;
      return col;
    });

    await enrichGeneratedColumns(adapter, parsed, enrichedColumns);

    const output: {
      success: boolean;
      table: string;
      strict?: boolean;
      withoutRowid?: boolean;
      rowCount?: number;
      columns: EnrichedColumn[];
    } = {
      success: true,
      table: input.table,
      columns: enrichedColumns,
    };
    if (tableInfo.strict !== undefined) output.strict = tableInfo.strict;
    if (tableInfo.withoutRowid !== undefined) {
      output.withoutRowid = tableInfo.withoutRowid;
    }
    if (tableInfo.rowCount !== undefined) output.rowCount = tableInfo.rowCount;
    return output;
  } catch (error: unknown) {
    return { ...formatHandlerError(error), table: input.table, columns: [] };
  }
}

/**
 * Describe a table's structure
 */
export function createDescribeTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_describe_table",
    description:
      "Get detailed schema information for a table including columns, types, and constraints.",
    group: "schema",
    inputSchema: DescribeTableSchema,
    outputSchema: DescribeTableOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Describe Table"),
    handler: (params: unknown, context: RequestContext) =>
      handleDescribeTable(adapter, params, context),
  };
}
