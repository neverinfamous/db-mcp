import {
  DropTableSchema,
  DropTableValidationSchema,
  DropTableCodeModeValidationSchema,
  DropTableOutputSchema,
} from "../../schemas/schema.js";
import { logger } from "../../../../utils/logger/index.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { destructive } from "../../../../utils/annotations.js";
import { parseTableReference, quoteSingleIdentifier } from "../../../../utils/index.js";
import { formatHandlerError, ValidationError, ResourceNotFoundError } from "../../../../utils/errors/index.js";
import {
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
  resolveExplicitSchema,
  getDatabaseSchemas,
  databaseNotFoundError,
  isEntirelyQuotedIdentifier,
  parseAndValidateTableRef,
  resolveSwappedSchemaTableInput,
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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input;
      try {
        // [INVARIANT] Gate Code Mode positional/container/alias/swapping heuristics
        // behind context.isCodeMode === true so direct MCP calls validate literally.
        input = isCodeMode
          ? DropTableCodeModeValidationSchema.parse(params)
          : DropTableValidationSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      // Validate and parse table reference
      let parsed: { schema?: string; table: string };
      let rawUnquotedTable: string;
      try {
        ({ parsed, rawUnquotedTable } = parseAndValidateTableRef(input.table));
      } catch (err: unknown) {
        const truncatedName = input.table.substring(0, 50) + (input.table.length > 50 ? "..." : "");
        return formatHandlerError(
          new ValidationError(
            `Invalid table name '${truncatedName}': ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      }

      const checkObjectTypeInSchema = async (
        schemaName: string,
        tblName: string,
      ): Promise<"table" | "view" | null> => {
        const master =
          schemaName.toLowerCase() === "temp"
            ? "sqlite_temp_master"
            : schemaName.toLowerCase() === "main"
              ? "sqlite_master"
              : `${quoteSingleIdentifier(schemaName)}.sqlite_master`;
        try {
          const res = await adapter.executeQuery(
            `SELECT type FROM ${master} WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE`,
            [tblName],
          );
          const firstType = res.rows?.[0]?.["type"];
          if (firstType === "table" || firstType === "view") {
            return firstType;
          }
          return null;
        } catch {
          return null;
        }
      };

      const checkObjectExistsInSchema = async (
        schemaName: string,
        tblName: string,
      ): Promise<boolean> =>
        (await checkObjectTypeInSchema(schemaName, tblName)) !== null;

      let objectType: "table" | "view" | null = null;
      try {
        if (input.schema !== undefined) {
          let schemaArg: string;
          if (isCodeMode) {
            ({ input, schemaArg, parsed, rawUnquotedTable } =
              await resolveSwappedSchemaTableInput(
                adapter,
                input,
                parsed,
                rawUnquotedTable,
                checkObjectExistsInSchema,
              ));
          } else {
            schemaArg = input.schema;
          }
          const explicitSchema = await resolveExplicitSchema(
            adapter,
            schemaArg,
          );
          if (parsed.schema !== undefined) {
            if (parsed.schema.toLowerCase() !== explicitSchema.toLowerCase()) {
              const literalType = await checkObjectTypeInSchema(
                explicitSchema,
                rawUnquotedTable,
              );
              if (literalType === null) {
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
              objectType = literalType;
            } else {
              const typeInSchema = await checkObjectTypeInSchema(
                explicitSchema,
                parsed.table,
              );
              if (typeInSchema !== null) {
                parsed = { schema: explicitSchema, table: parsed.table };
                objectType = typeInSchema;
              } else {
                const literalType = await checkObjectTypeInSchema(
                  explicitSchema,
                  rawUnquotedTable,
                );
                if (literalType !== null) {
                  parsed = { schema: explicitSchema, table: rawUnquotedTable };
                  objectType = literalType;
                } else {
                  parsed = { schema: explicitSchema, table: parsed.table };
                  objectType = null;
                }
              }
            }
          } else {
            parsed = { schema: explicitSchema, table: parsed.table };
            objectType = await checkObjectTypeInSchema(
              explicitSchema,
              parsed.table,
            );
            if (objectType === null && isEntirelyQuotedIdentifier(input.table.trim())) {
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
                  objectType = await checkObjectTypeInSchema(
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
          const qualifiedType =
            matchedSchema !== undefined
              ? await checkObjectTypeInSchema(matchedSchema, parsed.table)
              : null;
          if (matchedSchema !== undefined && qualifiedType !== null) {
            parsed = { schema: matchedSchema, table: parsed.table };
            objectType = qualifiedType;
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
              const literalType = await checkObjectTypeInSchema(
                s,
                rawUnquotedTable,
              );
              if (literalType !== null) {
                parsed = { schema: s, table: rawUnquotedTable };
                objectType = literalType;
                break;
              }
            }
            if (objectType === null && matchedSchema === undefined) {
              // Unknown/unattached alias and no literal dotted table either:
              // ifExists only suppresses a missing table, never a missing
              // database, so report DATABASE_NOT_FOUND (matches drop_index /
              // drop_trigger / drop_view).
              return formatHandlerError(databaseNotFoundError(dottedPrefix));
            }
          }
        } else {
          // [INVARIANT] Unqualified target checks temp first (SQLite namespace order),
          // stopping at any matching table OR view so a temp view never falls through
          // to destructively drop a shadowed main table of the same name.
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
            const foundType = await checkObjectTypeInSchema(s, parsed.table);
            if (foundType !== null) {
              parsed = { schema: s, table: parsed.table };
              objectType = foundType;
              break;
            }
          }
          if (objectType === null && isEntirelyQuotedIdentifier(input.table.trim())) {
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
                const innerType = await checkObjectTypeInSchema(
                  matchedInnerSchema,
                  innerParsed.table,
                );
                parsed = {
                  schema: matchedInnerSchema,
                  table: innerParsed.table,
                };
                objectType = innerType;
              }
            }
          }
        }
      } catch (err: unknown) {
        return formatHandlerError(err);
      }

      const baseTableName = parsed.table;

      // Protect SQLite internal and SpatiaLite system tables/views
      if (
        isSpatialiteSystemTable(baseTableName) ||
        isSpatialiteSystemView(baseTableName) ||
        baseTableName.toLowerCase().startsWith("sqlite_")
      ) {
        return formatHandlerError(
          new ValidationError(
            `Cannot drop system table '${input.table}'`,
            "SYSTEM_TABLE_PROTECTED",
          ),
        );
      }

      if (objectType === "view") {
        return formatHandlerError(
          new ResourceNotFoundError(
            `use DROP VIEW to delete view '${input.table}'`,
            "VIEW_ALREADY_EXISTS",
            {
              suggestion:
                "Cannot drop a view with sqlite_drop_table. Use sqlite_drop_view instead.",
              resourceType: "view",
              resourceName: input.table,
            },
          ),
        );
      }

      if (objectType === null) {
        if (input.ifExists) {
          return {
            success: true,
            message: `Table '${input.table}' does not exist (no changes made)`,
          };
        }
        const candidateNames: string[] = [];
        if (
          parsed.schema === undefined ||
          parsed.schema === "" ||
          parsed.schema.toLowerCase() === "main"
        ) {
          const allTables = await adapter.listTables();
          for (const t of allTables) {
            if (t.type === "table") {
              candidateNames.push(t.name);
            }
          }
        }
        if (parsed.schema?.toLowerCase() !== "main") {
          const targetSchema =
            parsed.schema !== undefined && parsed.schema !== ""
              ? parsed.schema
              : "temp";
          try {
            const masterTbl =
              targetSchema.toLowerCase() === "temp"
                ? "sqlite_temp_master"
                : `${quoteSingleIdentifier(targetSchema)}.sqlite_master`;
            const schemaRows = await adapter.executeReadQuery(
              `SELECT name FROM ${masterTbl} WHERE type = 'table'`,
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
