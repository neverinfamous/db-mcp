/**
 * Describe Table Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteIdentifier,
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import { formatHandlerError, ValidationError } from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";
import { DescribeTableSchema, DescribeTableOutputSchema } from "../../schemas/schema.js";
import {
  resolveExplicitSchema,
  getDatabaseSchemas,
  databaseNotFoundError,
  dottedNameSuggestion,
  isEntirelyQuotedIdentifier,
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
  nullable?: boolean | undefined;
  primaryKey?: boolean | undefined;
  defaultValue?: unknown;
  isGenerated?: boolean | undefined;
  generatedExpression?: string | undefined;
  generatedType?: "VIRTUAL" | "STORED" | undefined;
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
            defaultValue: row["dflt_value"],
          };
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
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = DescribeTableSchema.parse(
          resolveAliases(params, {
            tableName: "table",
            name: "table",
            tbl: "table",
            database: "schema",
            db: "schema",
            alias: "schema",
          }),
        );
      } catch (error: unknown) {
        return { ...formatHandlerError(error), table: "", columns: [] };
      }

      let parsed: { schema?: string; table: string };
      let rawUnquotedTable: string;
      try {
        rawUnquotedTable = unquoteIdentifier(input.table);
        if (rawUnquotedTable.trim() === "") {
          throw new Error("Identifier cannot be empty or whitespace");
        }
        quoteSingleIdentifier(rawUnquotedTable);
        quoteIdentifier(input.table);

        parsed = parseTableReference(input.table);
        if (parsed.schema?.trim() === "") {
          if (
            parsed.schema === "" &&
            input.table.trim().startsWith(".") &&
            rawUnquotedTable.slice(1).trim() !== "" &&
            (isEntirelyQuotedIdentifier(input.table.trim()) ||
              (!/^[.\s]+$/.test(rawUnquotedTable) &&
                !rawUnquotedTable.endsWith(".") &&
                !rawUnquotedTable.includes("..")))
          ) {
            parsed = { table: rawUnquotedTable };
          } else {
            throw new Error("Schema or table name cannot be empty");
          }
        } else if (
          parsed.schema !== undefined &&
          !isEntirelyQuotedIdentifier(input.table.trim()) &&
          /^[.\s]+$/.test(parsed.schema)
        ) {
          throw new Error("Schema or table name cannot be empty");
        } else if (
          parsed.table.trim() === "" ||
          (!isEntirelyQuotedIdentifier(input.table.trim()) && /^[.\s]+$/.test(parsed.table))
        ) {
          throw new Error("Table name cannot be empty or whitespace");
        }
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
        let targetTableRef = input.table;

        if (input.schema !== undefined) {
          let schemaArg = input.schema;
          try {
            const schemas = await getDatabaseSchemas(adapter);
            const rawSchemaInput = unquoteIdentifier(schemaArg.trim()).trim();
            const isSchemaValid = schemas.some((s) => s.toLowerCase() === rawSchemaInput.toLowerCase());
            if (!isSchemaValid && parsed.schema === undefined && rawSchemaInput !== "") {
              const tableAsSchema = schemas.find((s) => s.toLowerCase() === rawUnquotedTable.trim().toLowerCase());
              if (
                tableAsSchema !== undefined &&
                ((await checkTableOrViewInSchema(adapter, tableAsSchema, rawSchemaInput)) ||
                  (!(await checkTableOrViewInSchema(adapter, "main", rawUnquotedTable)) &&
                    !(await checkTableOrViewInSchema(adapter, "temp", rawUnquotedTable))))
              ) {
                const swappedTable = schemaArg;
                schemaArg = tableAsSchema;
                input = { ...input, table: swappedTable, schema: tableAsSchema };
                rawUnquotedTable = unquoteIdentifier(swappedTable);
                quoteSingleIdentifier(rawUnquotedTable);
                quoteIdentifier(swappedTable);
                parsed = parseTableReference(swappedTable);
                if (parsed.schema === "" && swappedTable.trim().startsWith(".") && rawUnquotedTable.slice(1).trim() !== "") {
                  parsed = { table: rawUnquotedTable };
                }
              }
            }
          } catch {
            // Fall through to resolveExplicitSchema validation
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

        const enrichedColumns: EnrichedColumn[] = rawColumns.map((c) => ({
          name: c.name,
          type: c.type,
          nullable: c.nullable,
          primaryKey: c.primaryKey,
          defaultValue: c.defaultValue,
        }));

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
