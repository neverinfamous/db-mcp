import { DropTableSchema, DropTableOutputSchema } from "../../schemas/schema.js";
import { logger } from "../../../../utils/logger/index.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { destructive } from "../../../../utils/annotations.js";
import { quoteIdentifier, parseTableReference, quoteSingleIdentifier, unquoteIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  isSpatialiteSystemTable,
  resolveExplicitSchema,
  getDatabaseSchemas,
  databaseNotFoundError,
  isEntirelyQuotedIdentifier,
} from "./system-filters.js";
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
            tbl: "table",
            if_exists: "ifExists",
            ignoreMissing: "ifExists",
            database: "schema",
            db: "schema",
            alias: "schema",
          }),
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      // Validate and parse table reference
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
        }
        if (
          parsed.table.trim() === "" ||
          (!isEntirelyQuotedIdentifier(input.table.trim()) &&
            /^[.\s]+$/.test(parsed.table))
        ) {
          throw new Error("Table name cannot be empty or whitespace");
        }
      } catch (err: unknown) {
        const truncatedName = input.table.substring(0, 50) + (input.table.length > 50 ? "..." : "");
        return formatHandlerError(
          new ValidationError(
            `Invalid table name '${truncatedName}': ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      }

      const checkTableInSchema = async (
        schemaName: string,
        tblName: string,
      ): Promise<boolean> => {
        const master =
          schemaName.toLowerCase() === "temp"
            ? "sqlite_temp_master"
            : schemaName.toLowerCase() === "main"
              ? "sqlite_master"
              : `${quoteSingleIdentifier(schemaName)}.sqlite_master`;
        try {
          const res = await adapter.executeQuery(
            `SELECT 1 FROM ${master} WHERE type='table' AND name=? COLLATE NOCASE`,
            [tblName],
          );
          return (res.rows?.length ?? 0) > 0;
        } catch {
          return false;
        }
      };

      let tableExists = false;
      try {
        if (input.schema !== undefined) {
          let schemaArg = input.schema;
          try {
            const schemas = await getDatabaseSchemas(adapter);
            const rawSchemaInput = unquoteIdentifier(schemaArg.trim()).trim();
            const isSchemaValid = schemas.some(
              (s) => s.toLowerCase() === rawSchemaInput.toLowerCase(),
            );
            if (!isSchemaValid && parsed.schema === undefined && rawSchemaInput !== "") {
              const tableAsSchema = schemas.find(
                (s) => s.toLowerCase() === rawUnquotedTable.trim().toLowerCase(),
              );
              if (
                tableAsSchema !== undefined &&
                ((await checkTableInSchema(tableAsSchema, rawSchemaInput)) ||
                  (!(await checkTableInSchema("main", rawUnquotedTable)) &&
                    !(await checkTableInSchema("temp", rawUnquotedTable))))
              ) {
                const swappedTable = schemaArg;
                schemaArg = tableAsSchema;
                input = {
                  ...input,
                  table: swappedTable,
                  schema: tableAsSchema,
                };
                rawUnquotedTable = unquoteIdentifier(swappedTable);
                quoteSingleIdentifier(rawUnquotedTable);
                quoteIdentifier(swappedTable);
                parsed = parseTableReference(swappedTable);
                if (
                  parsed.schema === "" &&
                  swappedTable.trim().startsWith(".") &&
                  rawUnquotedTable.slice(1).trim() !== ""
                ) {
                  parsed = { table: rawUnquotedTable };
                }
              }
            }
          } catch {
            // Fall through to resolveExplicitSchema validation
          }
          const explicitSchema = await resolveExplicitSchema(
            adapter,
            schemaArg,
          );
          if (parsed.schema !== undefined) {
            if (parsed.schema.toLowerCase() !== explicitSchema.toLowerCase()) {
              const literalExists = await checkTableInSchema(
                explicitSchema,
                rawUnquotedTable,
              );
              if (!literalExists) {
                const schemas = await getDatabaseSchemas(adapter);
                if (
                  schemas.some(
                    (s) => s.toLowerCase() === parsed.schema?.toLowerCase(),
                  )
                ) {
                  throw new ValidationError(
                    `Conflicting schema definitions: '${schemaArg}' vs '${parsed.schema}'`,
                  );
                }
              }
              parsed = { schema: explicitSchema, table: rawUnquotedTable };
              tableExists = literalExists;
            } else {
              const existsInSchema = await checkTableInSchema(
                explicitSchema,
                parsed.table,
              );
              if (existsInSchema) {
                parsed = { schema: explicitSchema, table: parsed.table };
                tableExists = true;
              } else if (
                await checkTableInSchema(explicitSchema, rawUnquotedTable)
              ) {
                parsed = { schema: explicitSchema, table: rawUnquotedTable };
                tableExists = true;
              } else {
                parsed = { schema: explicitSchema, table: parsed.table };
                tableExists = false;
              }
            }
          } else {
            parsed = { schema: explicitSchema, table: parsed.table };
            tableExists = await checkTableInSchema(
              explicitSchema,
              parsed.table,
            );
            if (!tableExists && isEntirelyQuotedIdentifier(input.table.trim())) {
              const innerParsed = parseTableReference(rawUnquotedTable);
              if (
                innerParsed.schema !== undefined &&
                innerParsed.schema.trim() !== "" &&
                innerParsed.table.trim() !== ""
              ) {
                if (
                  innerParsed.schema.toLowerCase() ===
                  explicitSchema.toLowerCase()
                ) {
                  parsed = { schema: explicitSchema, table: innerParsed.table };
                  tableExists = await checkTableInSchema(
                    explicitSchema,
                    innerParsed.table,
                  );
                } else {
                  const schemas = await getDatabaseSchemas(adapter);
                  if (
                    schemas.some(
                      (s) =>
                        s.toLowerCase() === innerParsed.schema?.toLowerCase(),
                    )
                  ) {
                    throw new ValidationError(
                      `Conflicting schema definitions: '${schemaArg}' vs '${innerParsed.schema}'`,
                    );
                  }
                }
              }
            }
          }
        } else if (parsed.schema !== undefined) {
          const dottedPrefix = parsed.schema;
          let schemas = ["main", "temp"];
          try {
            schemas = await getDatabaseSchemas(adapter);
          } catch {
            // Fallback to main and temp
          }
          const matchedSchema = schemas.find(
            (s) => s.toLowerCase() === dottedPrefix.toLowerCase(),
          );
          if (
            matchedSchema !== undefined &&
            (await checkTableInSchema(matchedSchema, parsed.table))
          ) {
            parsed = { schema: matchedSchema, table: parsed.table };
            tableExists = true;
          } else {
            const searchOrder = [
              "temp",
              "main",
              ...schemas.filter(
                (s) =>
                  s.toLowerCase() !== "temp" && s.toLowerCase() !== "main",
              ),
            ];
            for (const s of searchOrder) {
              if (await checkTableInSchema(s, rawUnquotedTable)) {
                parsed = { schema: s, table: rawUnquotedTable };
                tableExists = true;
                break;
              }
            }
            if (!tableExists && matchedSchema === undefined) {
              // Unknown/unattached alias and no literal dotted table either:
              // ifExists only suppresses a missing table, never a missing
              // database, so report DATABASE_NOT_FOUND (matches drop_index /
              // drop_trigger / drop_view).
              return formatHandlerError(databaseNotFoundError(dottedPrefix));
            }
          }
        } else {
          // Unqualified table name: check temp first (matches SQLite resolution order), then main, then attached databases
          let schemas = ["main", "temp"];
          try {
            schemas = await getDatabaseSchemas(adapter);
          } catch {
            // Fallback to main and temp
          }
          const searchOrder = [
            "temp",
            "main",
            ...schemas.filter(
              (s) => s.toLowerCase() !== "temp" && s.toLowerCase() !== "main",
            ),
          ];
          for (const s of searchOrder) {
            if (await checkTableInSchema(s, parsed.table)) {
              parsed = { schema: s, table: parsed.table };
              tableExists = true;
              break;
            }
          }
          if (!tableExists && isEntirelyQuotedIdentifier(input.table.trim())) {
            const innerParsed = parseTableReference(rawUnquotedTable);
            if (
              innerParsed.schema !== undefined &&
              innerParsed.schema.trim() !== "" &&
              innerParsed.table.trim() !== ""
            ) {
              const matchedInnerSchema = schemas.find(
                (s) => s.toLowerCase() === innerParsed.schema?.toLowerCase(),
              );
              if (matchedInnerSchema !== undefined) {
                const existsInner = await checkTableInSchema(
                  matchedInnerSchema,
                  innerParsed.table,
                );
                parsed = {
                  schema: matchedInnerSchema,
                  table: innerParsed.table,
                };
                tableExists = existsInner;
              }
            }
          }
        }
      } catch (err: unknown) {
        return formatHandlerError(err);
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

      if (!tableExists) {
        if (input.ifExists) {
          return {
            success: true,
            message: `Table '${input.table}' does not exist (no changes made)`,
          };
        }
        const allTables = await adapter.listTables();
        const candidateNames = allTables.map((t) => t.name);
        if (parsed.schema && parsed.schema.toLowerCase() !== "main") {
          try {
            const masterTbl =
              parsed.schema.toLowerCase() === "temp"
                ? "sqlite_temp_master"
                : `${quoteSingleIdentifier(parsed.schema)}.sqlite_master`;
            const schemaRows = await adapter.executeReadQuery(
              `SELECT name FROM ${masterTbl} WHERE type IN ('table', 'view')`,
            );
            for (const row of schemaRows.rows ?? []) {
              if (typeof row["name"] === "string") {
                candidateNames.push(row["name"]);
              }
            }
          } catch {
            // ignore
          }
        }
        const suggestion = suggestTableName(baseTableName, candidateNames);
        return formatHandlerError(
          new ResourceNotFoundError(`Table '${input.table}' does not exist`, "TABLE_NOT_FOUND", {
            suggestion,
            resourceType: "table",
            resourceName: input.table,
          }),
        );
      }

      const safeTable = parsed.schema
        ? `${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(parsed.table)}`
        : quoteSingleIdentifier(parsed.table);

      try {
        // Attempt to clean up orphaned FTS5 sync triggers on source tables
        // These triggers are named {tableName}_ai, {tableName}_ad, {tableName}_au
        const triggerNames = [
          `${baseTableName}_ai`,
          `${baseTableName}_ad`,
          `${baseTableName}_au`,
        ];

        try {
          const triggerMaster =
            parsed.schema?.toLowerCase() === "temp"
              ? "sqlite_temp_master"
              : parsed.schema && parsed.schema.toLowerCase() !== "main"
                ? `${quoteSingleIdentifier(parsed.schema)}.sqlite_master`
                : "sqlite_master";
          const triggerQuery = `SELECT name, sql FROM ${triggerMaster} WHERE type='trigger' AND (name = ? COLLATE NOCASE OR name = ? COLLATE NOCASE OR name = ? COLLATE NOCASE)`;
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

              // Inspect only the trigger body (after BEGIN) so unrelated user triggers
              // that do not reference the dropped table in their body are preserved
              const beginMatch = /\bBEGIN\b([\s\S]*)$/i.exec(sql);
              const bodySql = beginMatch?.[1] ?? "";

              const singleQuoted = quoteSingleIdentifier(baseTableName);
              const backticked = `\`${baseTableName.replace(/`/g, "``")}\``;
              const bracketed = `[${baseTableName.replace(/]/g, "]]")}]`;
              const sqlLiteral = `'${baseTableName.replace(/'/g, "''")}'`;
              const bodyUpper = bodySql.toUpperCase();
              const escapedBase = baseTableName.replace(
                /[.*+?^${}()|[\]\\]/g,
                "\\$&",
              );
              const dmlTargetRegex = new RegExp(
                `\\b(?:INTO|FROM|UPDATE)\\s+(?:(?:[a-zA-Z0-9_]+|"[^"]*"|\`[^\`]*\`|\\[[^\\]]*\\])\\s*\\.\\s*)?${escapedBase}\\b`,
                "i",
              );

              if (
                bodyUpper.includes(singleQuoted.toUpperCase()) ||
                bodyUpper.includes(backticked.toUpperCase()) ||
                bodyUpper.includes(bracketed.toUpperCase()) ||
                bodyUpper.includes(sqlLiteral.toUpperCase()) ||
                dmlTargetRegex.test(bodySql)
              ) {
                const dropTriggerSql = parsed.schema
                  ? `DROP TRIGGER IF EXISTS ${quoteSingleIdentifier(parsed.schema)}.${quoteSingleIdentifier(triggerName)}`
                  : `DROP TRIGGER IF EXISTS ${quoteSingleIdentifier(triggerName)}`;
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
