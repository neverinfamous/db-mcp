import { DropTableSchema, DropTableOutputSchema } from "../../schemas/schema.js";
import { logger } from "../../../../utils/logger/index.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { destructive } from "../../../../utils/annotations.js";
import { quoteIdentifier, parseTableReference, quoteSingleIdentifier, unquoteIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import { isSpatialiteSystemTable } from "./system-filters.js";
import { suggestTableName } from "../../../../utils/errors/index.js";

/**
 * Drop a table
 */
export function createDropTableTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_drop_table",
    description:
      "Drop (delete) a table from the database. This is irreversible!",
    group: "schema",
    inputSchema: DropTableSchema,
    outputSchema: DropTableOutputSchema,
    requiredScopes: ["admin"],
    annotations: destructive("Drop Table"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = DropTableSchema.parse(
          resolveAliases(params, {
            tableName: "table",
            name: "table",
            if_exists: "ifExists",
            ignoreMissing: "ifExists",
          }),
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      // Validate and resolve table name
      let safeTable: string;
      let parsed: { schema?: string; table: string };
      try {
        const rawUnquotedTable = unquoteIdentifier(input.table);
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
            rawUnquotedTable.slice(1).trim() !== ""
          ) {
            parsed = { table: rawUnquotedTable };
          } else {
            throw new Error("Schema or table name cannot be empty");
          }
        }
        if (parsed.table.trim() === "") {
          throw new Error("Table name cannot be empty or whitespace");
        }

        if (parsed.schema && parsed.schema.toLowerCase() !== "main") {
          let resolvedLiteral = false;
          try {
            const mainCheck = await adapter.executeQuery(
              "SELECT 1 FROM sqlite_master WHERE type='table' AND name=? COLLATE NOCASE",
              [rawUnquotedTable],
            );
            if ((mainCheck.rows?.length ?? 0) > 0) {
              parsed = { table: rawUnquotedTable };
              resolvedLiteral = true;
            }
          } catch {
            // ignore
          }
          if (!resolvedLiteral) {
            try {
              const tempCheck = await adapter.executeQuery(
                "SELECT 1 FROM sqlite_temp_master WHERE type='table' AND name=? COLLATE NOCASE",
                [rawUnquotedTable],
              );
              if ((tempCheck.rows?.length ?? 0) > 0) {
                parsed = { table: rawUnquotedTable };
                resolvedLiteral = true;
              }
            } catch {
              // ignore
            }
          }
          if (
            !resolvedLiteral &&
            parsed.schema &&
            parsed.schema.toLowerCase() !== "temp"
          ) {
            try {
              const dbList = await adapter.executeQuery("PRAGMA database_list");
              if (dbList.rows && dbList.rows.length > 0) {
                const knownSchemas = new Set(
                  dbList.rows
                    .map((r) =>
                      typeof r["name"] === "string"
                        ? r["name"].toLowerCase()
                        : "",
                    )
                    .filter(Boolean),
                );
                const targetSchema = parsed.schema.toLowerCase();
                if (!knownSchemas.has(targetSchema)) {
                  parsed = { table: rawUnquotedTable };
                }
              }
            } catch {
              // ignore
            }
          }
        }

        safeTable = parsed.schema
          ? `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.table)}`
          : quoteSingleIdentifier(parsed.table);
      } catch (err: unknown) {
        const truncatedName = input.table.substring(0, 50) + (input.table.length > 50 ? "..." : "");
        return formatHandlerError(
          new ValidationError(
            `Invalid table name '${truncatedName}': ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      }

      const baseTableName = parsed.table;

      // Protect SQLite internal and SpatiaLite system tables
      if (isSpatialiteSystemTable(baseTableName) || baseTableName.toLowerCase().startsWith("sqlite_")) {
        return formatHandlerError(
          new ValidationError(
            `Cannot drop system table '${input.table}'`,
            "SYSTEM_TABLE_PROTECTED",
          ),
        );
      }

      // Check if table exists before dropping
      let checkQuery = `SELECT 1 FROM sqlite_master WHERE type='table' AND name=? COLLATE NOCASE`;
      const tableNameToCheck = parsed.table;
      
      if (parsed.schema) {
        checkQuery = `SELECT 1 FROM ${quoteSingleIdentifier(parsed.schema)}.sqlite_master WHERE type='table' AND name=? COLLATE NOCASE`;
      }
      
      let tableExists = false;
      try {
        const checkResult = await adapter.executeQuery(checkQuery, [tableNameToCheck]);
        tableExists = (checkResult.rows?.length ?? 0) > 0;
      } catch {
        // If querying sqlite_master fails (e.g. unknown schema), table doesn't exist
      }

      // If unqualified table was not found in main, check temp and attached databases
      if (!tableExists && !parsed.schema) {
        try {
          const tempResult = await adapter.executeQuery(
            `SELECT 1 FROM sqlite_temp_master WHERE type='table' AND name=? COLLATE NOCASE`,
            [tableNameToCheck],
          );
          if ((tempResult.rows?.length ?? 0) > 0) {
            tableExists = true;
            parsed.schema = "temp";
            safeTable = `${quoteSingleIdentifier("temp")}.${quoteSingleIdentifier(parsed.table)}`;
          }
        } catch {
          // ignore
        }

        if (!tableExists) {
          try {
            const dbList = await adapter.executeQuery("PRAGMA database_list");
            for (const dbRow of dbList.rows ?? []) {
              const dbName = typeof dbRow["name"] === "string" ? dbRow["name"] : "";
              if (!dbName || dbName === "main" || dbName === "temp") continue;
              const attachedCheck = await adapter.executeQuery(
                `SELECT 1 FROM ${quoteSingleIdentifier(dbName)}.sqlite_master WHERE type='table' AND name=? COLLATE NOCASE`,
                [tableNameToCheck],
              );
              if ((attachedCheck.rows?.length ?? 0) > 0) {
                tableExists = true;
                parsed.schema = dbName;
                safeTable = `${quoteSingleIdentifier(dbName)}.${quoteSingleIdentifier(parsed.table)}`;
                break;
              }
            }
          } catch {
            // ignore
          }
        }
      }

      if (!tableExists) {
        if (input.ifExists) {
          return {
            success: true,
            message: `Table '${input.table}' does not exist (no changes made)`,
          };
        }
        const allTables = await adapter.listTables();
        const suggestion = suggestTableName(input.table, allTables.map(t => t.name));
        return formatHandlerError(
          new ResourceNotFoundError(`Table '${input.table}' does not exist`, "TABLE_NOT_FOUND", {
            suggestion,
            resourceType: "table",
            resourceName: input.table,
          }),
        );
      }

      try {
        // Attempt to clean up orphaned FTS5 sync triggers on source tables
        // These triggers are named {tableName}_ai, {tableName}_ad, {tableName}_au
        const triggerNames = [
          `${baseTableName}_ai`,
          `${baseTableName}_ad`,
          `${baseTableName}_au`,
        ];

        try {
            let triggerQuery = `SELECT name, sql FROM sqlite_master WHERE type='trigger' AND (name = ? COLLATE NOCASE OR name = ? COLLATE NOCASE OR name = ? COLLATE NOCASE)`;
            if (parsed.schema) {
              triggerQuery = `SELECT name, sql FROM ${quoteSingleIdentifier(parsed.schema)}.sqlite_master WHERE type='trigger' AND (name = ? COLLATE NOCASE OR name = ? COLLATE NOCASE OR name = ? COLLATE NOCASE)`;
            }
            const triggersResult = await adapter.executeQuery(
              triggerQuery,
              [...triggerNames],
            );

            if (triggersResult.rows && triggersResult.rows.length > 0) {
              for (const row of triggersResult.rows) {
                const rawSql = row["sql"];
                const sql = typeof rawSql === "string" ? rawSql : "";
                const triggerName = row["name"];

                if (typeof triggerName !== "string") continue;

                const singleQuoted = quoteSingleIdentifier(baseTableName);
                const backticked = `\`${baseTableName.replace(/`/g, '``')}\``;
                const bracketed = `[${baseTableName.replace(/]/g, ']]')}]`;
                
                if (
                  sql.includes(singleQuoted) ||
                  sql.includes(backticked) ||
                  sql.includes(bracketed) ||
                  sql.includes(baseTableName) ||
                  sql.includes(`"${baseTableName}"`) ||
                  // Also match case-insensitively just in case
                  sql.toUpperCase().includes(baseTableName.toUpperCase())
                ) {
                  let dropTriggerSql = `DROP TRIGGER IF EXISTS ${quoteSingleIdentifier(triggerName)}`;
                  if (parsed.schema) {
                    dropTriggerSql = `DROP TRIGGER IF EXISTS ${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(triggerName)}`;
                  }
                  await adapter.executeQuery(dropTriggerSql);
                }
              }
            }
          } catch (err) {
            // Ignore cleanup errors to ensure the primary DROP TABLE operation proceeds
            logger.warning(`Failed to clean up FTS triggers for ${input.table}`, {
              code: "FTS_CLEANUP_FAILED",
              error: err instanceof Error ? err : new Error(String(err)),
            });
          }

        const sql = `DROP TABLE ${safeTable}`;
        await adapter.executeQuery(sql);

        return {
          success: true,
          message: `Table '${input.table}' dropped successfully`,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
