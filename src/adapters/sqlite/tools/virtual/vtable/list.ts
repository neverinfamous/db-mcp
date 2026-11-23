import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
} from "../../../../../utils/errors/index.js";
import {
  InvalidIdentifierError,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import { stripSqlComments } from "../../../../sqlite-helpers.js";
import {
  ListVirtualTablesCodeModeValidationSchema,
  ListVirtualTablesSchema,
  ListVirtualTablesValidationSchema,
  ListVirtualTablesOutputSchema,
} from "../../../schemas/virtual.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import { validateAdminSchemaIdentifier } from "../../admin/helpers.js";
import { extractVirtualTableModule } from "../helpers.js";

export function createListVirtualTablesTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_list_virtual_tables",
    description: "List all virtual tables in the database.",
    group: "admin",
    inputSchema: ListVirtualTablesSchema,
    outputSchema: ListVirtualTablesOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("List Virtual Tables"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      try {
        // [INVARIANT] Gate Code Mode container/blank-override/swapping/outer-quoted/
        // pattern-as-schema heuristics behind context.isCodeMode === true.
        const input = isCodeMode
          ? ListVirtualTablesCodeModeValidationSchema.parse(params)
          : ListVirtualTablesValidationSchema.parse(params);

        if (input.pattern?.includes("\x00")) {
          throw new InvalidIdentifierError(
            input.pattern,
            "Pattern contains invalid characters (null bytes).",
          );
        }

        let effectivePattern = input.pattern;
        let normalizedSchema: string | undefined;
        if (input.schema !== undefined) {
          normalizedSchema =
            isCodeMode && input.pattern !== undefined
              ? unquoteIdentifier(input.schema.trim()).trim()
              : validateAdminSchemaIdentifier(input.schema);
        }

        const runCatalogRead = async (
          sql: string,
          queryParams?: unknown[],
        ): Promise<{ rows?: Record<string, unknown>[] }> => {
          const readRes =
            queryParams !== undefined
              ? await adapter.executeReadQuery(sql, queryParams)
              : await adapter.executeReadQuery(sql);
          if (readRes?.rows !== undefined) {
            return readRes;
          }
          const writeRes =
            queryParams !== undefined
              ? await adapter.executeWriteQuery(sql, queryParams)
              : await adapter.executeWriteQuery(sql);
          return writeRes ?? {};
        };

        // Retrieve all databases (main, temp, attached)
        const dbsRes = await runCatalogRead("PRAGMA database_list");
        const databases =
          dbsRes.rows?.map((r) => rowString(r, "name")) ?? ["main"];

        const addPatternCandidate = (
          candidates: string[],
          candidate: string,
        ): void => {
          if (candidate.length === 0) return;
          if (!candidates.includes(candidate)) {
            candidates.push(candidate);
          }
          if (candidate.includes("*")) {
            const globConverted = candidate.replace(/\*/g, "%");
            if (!candidates.includes(globConverted)) {
              candidates.push(globConverted);
            }
          }
        };

        const collectFromDatabases = async (
          dbsToSearch: string[],
          patternFilter: string | undefined,
          allowImplicitTemp = false,
        ): Promise<
          {
            schema: string;
            name: string;
            module: string;
            sql: string;
          }[]
        > => {
          const collected: {
            schema: string;
            name: string;
            module: string;
            sql: string;
          }[] = [];
          const parsedPatternRaw =
            patternFilter !== undefined
              ? parseTableReference(patternFilter)
              : undefined;
          const parsedPattern =
            parsedPatternRaw?.schema !== undefined
              ? parsedPatternRaw
              : isCodeMode && patternFilter !== undefined
                ? parseTableReference(unquoteIdentifier(patternFilter.trim()))
                : undefined;
          const parsedPatternSchemaClean =
            parsedPattern?.schema !== undefined
              ? unquoteIdentifier(parsedPattern.schema.trim()).trim()
              : undefined;

          const effectiveDbs =
            allowImplicitTemp &&
            parsedPatternSchemaClean?.toLowerCase() === "temp" &&
            !dbsToSearch.some((d) => d.toLowerCase() === "temp")
              ? [...dbsToSearch, "temp"]
              : dbsToSearch;

          for (const dbName of effectiveDbs) {
            let sql = `SELECT name, sql FROM "${dbName.replace(/"/g, '""')}".sqlite_master WHERE type = 'table' AND sql LIKE '%VIRTUAL%'`;
            const queryParams: unknown[] = [];

            if (patternFilter !== undefined) {
              const candidates: string[] = [];
              addPatternCandidate(candidates, patternFilter);
              const unquotedPat = unquoteIdentifier(patternFilter.trim());
              if (unquotedPat !== patternFilter) {
                addPatternCandidate(candidates, unquotedPat);
              }
              if (
                parsedPattern !== undefined &&
                parsedPatternSchemaClean?.toLowerCase() === dbName.toLowerCase()
              ) {
                addPatternCandidate(candidates, parsedPattern.table);
                addPatternCandidate(
                  candidates,
                  unquoteIdentifier(parsedPattern.table.trim()),
                );
              }

              if (candidates.length === 1) {
                sql += ` AND name LIKE ?`;
                queryParams.push(candidates[0]);
              } else if (candidates.length > 1) {
                sql += ` AND (${candidates.map(() => "name LIKE ?").join(" OR ")})`;
                queryParams.push(...candidates);
              }
            }

            let rows: Record<string, unknown>[];
            try {
              const result = await runCatalogRead(sql, queryParams);
              rows = result.rows ?? [];
            } catch {
              // Ignore errors for unreadable attached databases
              continue;
            }

            for (const row of rows) {
              if (row !== null && row !== undefined) {
                const sqlStr = typeof row["sql"] === "string" ? row["sql"] : "";

                // Clean up comments from the entire string to simplify parsing
                const cleanedSql = stripSqlComments(sqlStr).trim();

                // Ensure it is actually a virtual table, allowing for spaces/newlines
                if (!/^CREATE\s+VIRTUAL\s+TABLE/i.test(cleanedSql)) {
                  continue;
                }

                const moduleName = extractVirtualTableModule(cleanedSql);

                collected.push({
                  schema: dbName,
                  name: typeof row["name"] === "string" ? row["name"] : "",
                  module: moduleName,
                  sql: sqlStr,
                });
              }
            }
          }
          return collected;
        };

        let targetDatabases = databases;
        if (normalizedSchema !== undefined) {
          const lowerSchema = normalizedSchema.toLowerCase();
          const matchedDb =
            lowerSchema !== ""
              ? databases.find((d) => d.toLowerCase() === lowerSchema)
              : undefined;
          if (matchedDb !== undefined && input.schema !== undefined) {
            validateAdminSchemaIdentifier(input.schema);
            targetDatabases = [matchedDb];
          } else if (
            (lowerSchema === "main" || lowerSchema === "temp") &&
            input.schema !== undefined
          ) {
            validateAdminSchemaIdentifier(input.schema);
            targetDatabases = [lowerSchema];
          } else if (!isCodeMode) {
            throw new ResourceNotFoundError(
              `Database schema '${normalizedSchema}' not found`,
              "DATABASE_NOT_FOUND",
              {
                resourceType: "database",
                resourceName: normalizedSchema,
                suggestion:
                  "Verify the attached database name exists using PRAGMA database_list.",
              },
            );
          } else {
            const unquotedPattern =
              effectivePattern !== undefined
                ? unquoteIdentifier(effectivePattern.trim()).trim()
                : "";
            const lowerPattern = unquotedPattern.toLowerCase();
            const patternAsDb =
              lowerPattern !== ""
                ? (databases.find((d) => d.toLowerCase() === lowerPattern) ??
                  (lowerPattern === "main" || lowerPattern === "temp"
                    ? lowerPattern
                    : undefined))
                : undefined;
            if (patternAsDb !== undefined && input.schema !== undefined) {
              if (input.schema.includes("\x00")) {
                throw new InvalidIdentifierError(
                  input.schema,
                  "Pattern contains invalid characters (null bytes).",
                );
              }
              if (normalizedSchema === "") {
                validateAdminSchemaIdentifier(input.schema);
              }
              if (effectivePattern !== undefined) {
                validateAdminSchemaIdentifier(effectivePattern);
              }
              targetDatabases = [patternAsDb];
              effectivePattern = input.schema;
            } else {
              const isSwappedPatternInSchema =
                effectivePattern !== undefined &&
                input.schema !== undefined &&
                (((input.schema.includes("%") || input.schema.includes("*")) &&
                  !effectivePattern.includes("%") &&
                  !effectivePattern.includes("*")) ||
                  (!input.schema.includes("\x00") &&
                    (await collectFromDatabases(databases, input.schema, true))
                      .length > 0 &&
                    (
                      await collectFromDatabases(
                        databases,
                        effectivePattern,
                        true,
                      )
                    ).length === 0));
              const schemaCandidateToValidate =
                isSwappedPatternInSchema && effectivePattern !== undefined
                  ? effectivePattern
                  : input.schema;
              const validatedSchema =
                schemaCandidateToValidate !== undefined
                  ? validateAdminSchemaIdentifier(schemaCandidateToValidate)
                  : normalizedSchema;
              throw new ResourceNotFoundError(
                `Database schema '${validatedSchema}' not found`,
                "DATABASE_NOT_FOUND",
                {
                  resourceType: "database",
                  resourceName: validatedSchema,
                  suggestion:
                    "Verify the attached database name exists using PRAGMA database_list.",
                },
              );
            }
          }
        }

        let virtualTables = await collectFromDatabases(
          targetDatabases,
          effectivePattern,
          normalizedSchema === undefined,
        );

        if (
          isCodeMode &&
          virtualTables.length === 0 &&
          normalizedSchema === undefined &&
          effectivePattern !== undefined
        ) {
          const unquotedPat = unquoteIdentifier(effectivePattern.trim()).trim();
          const lowerPat = unquotedPat.toLowerCase();
          const matchedDb =
            databases.find((d) => d.toLowerCase() === lowerPat) ??
            (lowerPat === "main" || lowerPat === "temp" ? lowerPat : undefined);
          if (matchedDb !== undefined) {
            virtualTables = await collectFromDatabases([matchedDb], undefined);
          }
        }

        return {
          success: true,
          count: virtualTables.length,
          virtualTables,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
