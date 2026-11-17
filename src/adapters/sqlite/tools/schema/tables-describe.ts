/**
 * Describe Table Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
} from "../../../../utils/index.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";
import {
  DescribeTableSchema,
  DescribeTableValidationSchema,
  DescribeTableCodeModeValidationSchema,
  DescribeTableOutputSchema,
} from "../../schemas/schema.js";
import {
  resolveExplicitSchema,
  getDatabaseSchemas,
  databaseNotFoundError,
  dottedNameSuggestion,
  isEntirelyQuotedIdentifier,
  parseAndValidateTableRef,
  resolveSwappedSchemaTableInput,
} from "./system-filters.js";
import {
  SQLITE_PRAGMA_COLUMN_HIDDEN_VIRTUAL,
  SQLITE_PRAGMA_COLUMN_HIDDEN_STORED,
  SQLITE_PRAGMA_NULLABLE,
  SQLITE_PRAGMA_IS_PK,
} from "../../../../constants/sqlite-pragmas.js";
import { extractGeneratedExpression } from "./tables-ddl-helpers.js";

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

async function checkTableOrViewInSchema(
  adapter: SqliteAdapter,
  schemaName: string,
  tblName: string,
): Promise<boolean> {
  const master =
    schemaName.toLowerCase() === "temp"
      ? "sqlite_temp_master"
      : schemaName.toLowerCase() === "main"
        ? "sqlite_master"
        : `${quoteSingleIdentifier(schemaName)}.sqlite_master`;
  try {
    const res = await adapter.executeReadQuery(
      `SELECT 1 FROM ${master} WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
      [tblName],
    );
    return (res.rows?.length ?? 0) > 0;
  } catch {
    return false;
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

    const xinfoMap = new Map<string, number>();
    for (const row of xinfoResult.rows) {
      xinfoMap.set(rowString(row, "name"), rowNumber(row, "hidden"));
    }
    if (![...xinfoMap.values()].some((v) => v === 2 || v === 3)) return;

    const schemaName = parsed.schema ? parsed.schema : null;
    const baseName = parsed.table;
    let ddl = "";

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
      ddl = rowString(ddlResult.rows?.[0], "sql");
    } else {
      try {
        const tempDdlResult = await adapter.executeReadQuery(
          "SELECT sql FROM sqlite_temp_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE",
          [baseName],
        );
        ddl = rowString(tempDdlResult.rows?.[0], "sql");
      } catch {
        // ignore
      }
      if (!ddl) {
        const mainDdlResult = await adapter.executeReadQuery(
          "SELECT sql FROM sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE",
          [baseName],
        );
        ddl = rowString(mainDdlResult.rows?.[0], "sql");
      }
      if (!ddl) {
        try {
          const dbList = await adapter.executeReadQuery("PRAGMA database_list");
          for (const dbRow of dbList.rows ?? []) {
            const dbName = rowString(dbRow, "name");
            if (!dbName || dbName === "main" || dbName === "temp") continue;
            const attachedDdl = await adapter.executeReadQuery(
              `SELECT sql FROM ${quoteSingleIdentifier(dbName)}.sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE`,
              [baseName],
            );
            ddl = rowString(attachedDdl.rows?.[0], "sql");
            if (ddl) break;
          }
        } catch {
          // ignore
        }
      }
    }

    for (const row of xinfoResult.rows) {
      const colName = rowString(row, "name");
      const hidden = rowNumber(row, "hidden");
      if (hidden === SQLITE_PRAGMA_COLUMN_HIDDEN_VIRTUAL || hidden === SQLITE_PRAGMA_COLUMN_HIDDEN_STORED) {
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
        enriched.generatedType = hidden === SQLITE_PRAGMA_COLUMN_HIDDEN_STORED ? "STORED" : "VIRTUAL";
        const expr = extractGeneratedExpression(ddl, colName);
        if (expr) enriched.generatedExpression = expr;
      }
    }
  } catch {
    // table_xinfo may not be available in older SQLite — silently skip enrichment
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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input;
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
            new ValidationError(`Invalid table name: ${err instanceof Error ? err.message : String(err)}`),
          ),
          table: input.table.substring(0, 50) + (input.table.length > 50 ? "..." : ""),
          columns: [],
        };
      }

      try {
        let targetTableRef = input.table.trim();

        if (input.schema !== undefined) {
          let schemaArg: string;
          if (isCodeMode) {
            ({ input, schemaArg, parsed, rawUnquotedTable } =
              await resolveSwappedSchemaTableInput(
                adapter,
                input,
                parsed,
                rawUnquotedTable,
                (s, t) => checkTableOrViewInSchema(adapter, s, t),
              ));
          } else {
            schemaArg = input.schema;
          }
          const explicitSchema = await resolveExplicitSchema(adapter, schemaArg);
          if (parsed.schema !== undefined) {
            if (parsed.schema.toLowerCase() !== explicitSchema.toLowerCase()) {
              const literalExists = await checkTableOrViewInSchema(adapter, explicitSchema, rawUnquotedTable);
              if (!literalExists) {
                const schemas = await getDatabaseSchemas(adapter);
                if (schemas.some((s) => s.toLowerCase() === parsed.schema?.toLowerCase())) {
                  throw new ValidationError(`Conflicting schema definitions: '${schemaArg}' vs '${parsed.schema}'`);
                }
              }
              parsed = { schema: explicitSchema, table: rawUnquotedTable };
            } else {
              const existsInSchema = await checkTableOrViewInSchema(adapter, explicitSchema, parsed.table);
              if (!existsInSchema && (await checkTableOrViewInSchema(adapter, explicitSchema, rawUnquotedTable))) {
                parsed = { schema: explicitSchema, table: rawUnquotedTable };
              } else {
                parsed = { schema: explicitSchema, table: parsed.table };
              }
            }
          } else {
            parsed = { schema: explicitSchema, table: parsed.table };
            if (
              isEntirelyQuotedIdentifier(input.table.trim()) &&
              !(await checkTableOrViewInSchema(adapter, explicitSchema, parsed.table))
            ) {
              const innerParsed = parseTableReference(rawUnquotedTable);
              if (innerParsed.schema !== undefined && innerParsed.schema.trim() !== "" && innerParsed.table.trim() !== "") {
                if (innerParsed.schema.toLowerCase() === explicitSchema.toLowerCase()) {
                  parsed = { schema: explicitSchema, table: innerParsed.table };
                } else {
                  const schemas = await getDatabaseSchemas(adapter);
                  if (schemas.some((s) => s.toLowerCase() === innerParsed.schema?.toLowerCase())) {
                    throw new ValidationError(`Conflicting schema definitions: '${schemaArg}' vs '${innerParsed.schema}'`);
                  }
                }
              }
            }
          }
          targetTableRef = `${quoteSingleIdentifier(explicitSchema)}.${quoteSingleIdentifier(parsed.table)}`;
        } else if (parsed.schema !== undefined && parsed.schema !== "") {
          let schemas = ["main", "temp"];
          try {
            schemas = await getDatabaseSchemas(adapter);
          } catch {
            // Fallback to main and temp if PRAGMA database_list is unavailable
          }
          const matchedSchema = schemas.find((s) => s.toLowerCase() === parsed.schema?.toLowerCase());
          const existsQualified = matchedSchema !== undefined && (await checkTableOrViewInSchema(adapter, matchedSchema, parsed.table));

          if (existsQualified) {
            parsed = { schema: matchedSchema, table: parsed.table };
            targetTableRef = `${quoteSingleIdentifier(matchedSchema)}.${quoteSingleIdentifier(parsed.table)}`;
          } else {
            let foundLiteralSchema: string | undefined;
            const searchOrder = ["temp", "main", ...schemas.filter((s) => s.toLowerCase() !== "temp" && s.toLowerCase() !== "main")];
            for (const s of searchOrder) {
              if (await checkTableOrViewInSchema(adapter, s, rawUnquotedTable)) {
                foundLiteralSchema = s;
                break;
              }
            }
            if (foundLiteralSchema !== undefined) {
              parsed = { schema: foundLiteralSchema, table: rawUnquotedTable };
              targetTableRef = `${quoteSingleIdentifier(foundLiteralSchema)}.${quoteSingleIdentifier(rawUnquotedTable)}`;
            } else if (matchedSchema === undefined) {
              throw databaseNotFoundError(parsed.schema, dottedNameSuggestion(parsed.schema, parsed.table));
            }
          }
        } else if (isEntirelyQuotedIdentifier(input.table.trim())) {
          const innerParsed = parseTableReference(rawUnquotedTable);
          if (innerParsed.schema !== undefined && innerParsed.schema.trim() !== "" && innerParsed.table.trim() !== "") {
            let schemas = ["main", "temp"];
            try {
              schemas = await getDatabaseSchemas(adapter);
            } catch {
              // Fallback to main and temp
            }
            const searchOrder = ["temp", "main", ...schemas.filter((s) => s.toLowerCase() !== "temp" && s.toLowerCase() !== "main")];
            let literalExists = false;
            for (const s of searchOrder) {
              if (await checkTableOrViewInSchema(adapter, s, rawUnquotedTable)) {
                literalExists = true;
                break;
              }
            }
            if (!literalExists) {
              const matchedInnerSchema = schemas.find((s) => s.toLowerCase() === innerParsed.schema?.toLowerCase());
              if (matchedInnerSchema !== undefined && (await checkTableOrViewInSchema(adapter, matchedInnerSchema, innerParsed.table))) {
                parsed = { schema: matchedInnerSchema, table: innerParsed.table };
                targetTableRef = `${quoteSingleIdentifier(matchedInnerSchema)}.${quoteSingleIdentifier(innerParsed.table)}`;
              }
            }
          }
        }

        const tableInfo = await adapter.describeTable(targetTableRef);
        const rawColumns = tableInfo.columns ?? [];

        const enrichedColumns: EnrichedColumn[] = rawColumns.map((c) => {
          const col: EnrichedColumn = {
            name: c.name,
            type: c.type,
          };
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
        if (tableInfo.withoutRowid !== undefined) output.withoutRowid = tableInfo.withoutRowid;
        if (tableInfo.rowCount !== undefined) output.rowCount = tableInfo.rowCount;
        return output;
      } catch (error: unknown) {
        return { ...formatHandlerError(error), table: input.table, columns: [] };
      }
    },
  };
}
