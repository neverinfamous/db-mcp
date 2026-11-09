/**
 * List Tables Tool
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  needsQuoting,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import { rowNumber, rowString } from "../../../../utils/row-accessors.js";
import {
  ListTablesSchema,
  ListTablesOutputSchema,
} from "../../schemas/schema.js";
import { unwrapListTablesParams } from "../../schemas/schema/tables-preprocess.js";
import { collectVirtualAndShadowTables } from "../introspection/diagnostics/helpers.js";
import { extractVirtualTableModule } from "../virtual/helpers.js";
import {
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
  resolveExplicitSchema,
  getDatabaseSchemas,
  isEntirelyQuotedIdentifier,
} from "./system-filters.js";

/**
 * List all tables in the database
 */
export function createListTablesTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_list_tables",
    description:
      "List all tables and views in the database with their column counts.",
    group: "schema",
    inputSchema: ListTablesSchema,
    outputSchema: ListTablesOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("List Tables"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = ListTablesSchema.parse(
          resolveAliases(unwrapListTablesParams(params), {
            pattern: "search",
            filter: "search",
            like: "search",
            query: "search",
            name: "search",
            table: "search",
            tableName: "search",
            tbl: "search",
            excludeSystem: "excludeSystemTables",
            database: "schema",
            db: "schema",
            alias: "schema",
          }),
        );
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          count: 0,
          tables: [],
        };
      }

      if (input.search?.includes("\x00")) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "Invalid search pattern: cannot contain null bytes",
            ),
          ),
          count: 0,
          tables: [],
        };
      }

      let explicitSchema: string | undefined;
      let effectiveSearch = input.search;
      if (input.schema !== undefined) {
        try {
          explicitSchema = await resolveExplicitSchema(adapter, input.schema);
        } catch (error: unknown) {
          const rawSchemaTrimmed = unquoteIdentifier(input.schema.trim()).trim();
          if (
            (error instanceof ResourceNotFoundError ||
              (error instanceof ValidationError && rawSchemaTrimmed !== "")) &&
            effectiveSearch !== undefined
          ) {
            try {
              const swappedSchema = await resolveExplicitSchema(
                adapter,
                effectiveSearch,
              );
              explicitSchema = swappedSchema;
              effectiveSearch = input.schema;
            } catch {
              return {
                ...formatHandlerError(error),
                count: 0,
                tables: [],
              };
            }
          } else {
            return {
              ...formatHandlerError(error),
              count: 0,
              tables: [],
            };
          }
        }
      }

      if (explicitSchema === undefined && effectiveSearch !== undefined) {
        const trimmedSearch = effectiveSearch.trim();
        const entirelyQuotedSearch = isEntirelyQuotedIdentifier(trimmedSearch);
        const parsedSearch = parseTableReference(
          entirelyQuotedSearch
            ? unquoteIdentifier(trimmedSearch).trim()
            : trimmedSearch,
        );
        if (
          parsedSearch.schema !== undefined &&
          parsedSearch.schema.trim() !== "" &&
          parsedSearch.table.trim() !== ""
        ) {
          try {
            const knownSchemas = await getDatabaseSchemas(adapter);
            const matchedSchema = knownSchemas.find(
              (s) =>
                s.toLowerCase() ===
                unquoteIdentifier(parsedSearch.schema ?? "").trim().toLowerCase(),
            );
            if (matchedSchema !== undefined) {
              const mainLiteralCheck = await adapter.executeReadQuery(
                "SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name=? COLLATE NOCASE",
                [unquoteIdentifier(trimmedSearch)],
              );
              if ((mainLiteralCheck.rows?.length ?? 0) === 0) {
                explicitSchema = matchedSchema;
                effectiveSearch = parsedSearch.table;
              }
            }
          } catch {
            // ignore and treat as regular search
          }
        } else if (
          !entirelyQuotedSearch &&
          !trimmedSearch.includes("%") &&
          !trimmedSearch.includes("*")
        ) {
          try {
            const knownSchemas = await getDatabaseSchemas(adapter);
            const candidateSchema = unquoteIdentifier(trimmedSearch).trim();
            const matchedSchema = knownSchemas.find(
              (s) => s.toLowerCase() === candidateSchema.toLowerCase(),
            );
            if (matchedSchema !== undefined) {
              const mainTables = await adapter.listTables();
              const lowerTerm = candidateSchema.toLowerCase();
              const hasMatchingTable = mainTables.some((t) =>
                t.name.toLowerCase().includes(lowerTerm),
              );
              if (!hasMatchingTable) {
                explicitSchema = matchedSchema;
                effectiveSearch = undefined;
              }
            }
          } catch {
            // ignore
          }
        }
      }

      let tables: {
        name: string;
        type: "table" | "view" | "materialized_view";
        rowCount?: number | undefined;
        columns?: { name: string; type: string }[] | undefined;
      }[];

      if (
        explicitSchema !== undefined &&
        explicitSchema.toLowerCase() !== "main"
      ) {
        const masterTable =
          explicitSchema.toLowerCase() === "temp"
            ? "sqlite_temp_master"
            : `${quoteSingleIdentifier(explicitSchema)}.sqlite_master`;
        const rawRes = await adapter.executeQuery(
          `SELECT name, type, sql FROM ${masterTable} WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`,
        );
        const rawRows = rawRes.rows ?? [];
        const ftsTables = new Set<string>();
        for (const r of rawRows) {
          const rName = rowString(r, "name");
          const rSql = rowString(r, "sql");
          const strippedSql = rSql.replace(
            /^(?:\s*(?:--[^\r\n]*(?:\r?\n|$)|\/\*[\s\S]*?\*\/))*\s*/,
            "",
          );
          if (
            /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(strippedSql) &&
            extractVirtualTableModule(rSql).toLowerCase() === "fts5"
          ) {
            ftsTables.add(rName);
          }
        }
        const scopedTables: {
          name: string;
          type: "table" | "view";
          columns: { name: string; type: string }[];
        }[] = [];
        for (const r of rawRows) {
          const rName = rowString(r, "name");
          const rType = r["type"] === "view" ? "view" : "table";
          let isShadow = false;
          for (const suffix of [
            "_data",
            "_idx",
            "_content",
            "_docsize",
            "_config",
          ]) {
            if (
              rName.endsWith(suffix) &&
              ftsTables.has(rName.slice(0, -suffix.length))
            ) {
              isShadow = true;
              break;
            }
          }
          if (ftsTables.has(rName) || isShadow) continue;
          const cols: { name: string; type: string }[] = [];
          try {
            const xinfo = await adapter.executeQuery(
              `PRAGMA ${quoteSingleIdentifier(explicitSchema)}.table_xinfo(${quoteSingleIdentifier(rName)})`,
            );
            for (const cRow of xinfo.rows ?? []) {
              if (rowNumber(cRow, "hidden") === 1) continue;
              cols.push({
                name: rowString(cRow, "name"),
                type: rowString(cRow, "type", "UNKNOWN"),
              });
            }
          } catch {
            // ignore broken view/virtual table column lookup
          }
          scopedTables.push({ name: rName, type: rType, columns: cols });
        }
        tables = scopedTables;
      } else {
        tables = await adapter.listTables();
      }

      // Filter out SpatiaLite system tables/views, internal db-mcp tables, and actual virtual table shadow tables
      if (input.excludeSystemTables) {
        const schemaPrefix =
          explicitSchema !== undefined &&
          explicitSchema.toLowerCase() !== "main"
            ? `${quoteSingleIdentifier(explicitSchema)}.`
            : "";
        const { shadowTables } = await collectVirtualAndShadowTables(
          adapter,
          schemaPrefix,
        );
        tables = tables.filter((t) => {
          if (
            isSpatialiteSystemTable(t.name) ||
            isSpatialiteSystemView(t.name) ||
            t.name.startsWith("_mcp_") ||
            shadowTables.has(t.name)
          ) {
            return false;
          }
          return true;
        });
      }

      if (explicitSchema !== undefined && effectiveSearch !== undefined) {
        const trimmedEff = effectiveSearch.trim();
        const parsedSearch = parseTableReference(
          isEntirelyQuotedIdentifier(trimmedEff)
            ? unquoteIdentifier(trimmedEff).trim()
            : trimmedEff,
        );
        const searchSchemaLower = unquoteIdentifier(parsedSearch.schema ?? "")
          .trim()
          .toLowerCase();
        if (
          searchSchemaLower !== "" &&
          parsedSearch.table.trim() !== "" &&
          searchSchemaLower === explicitSchema.toLowerCase() &&
          !tables.some((t) =>
            t.name.toLowerCase().startsWith(`${searchSchemaLower}.`),
          )
        ) {
          effectiveSearch = parsedSearch.table;
        }
      }

      if (effectiveSearch) {
        const term = effectiveSearch.toLowerCase();
        const rawUnquoted = unquoteIdentifier(effectiveSearch);
        const unquotedTerm = rawUnquoted.toLowerCase();
        if (effectiveSearch.includes("%") || effectiveSearch.includes("*")) {
          const regexStr =
            "^" +
            effectiveSearch
              .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
              .replace(/[%*]/g, "[\\s\\S]*")
              .replace(/_/g, "[\\s\\S]") +
            "$";
          const regex = new RegExp(regexStr, "i");
          const unquotedRegex =
            rawUnquoted !== effectiveSearch
              ? new RegExp(
                  "^" +
                    rawUnquoted
                      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
                      .replace(/[%*]/g, "[\\s\\S]*")
                      .replace(/_/g, "[\\s\\S]") +
                    "$",
                  "i",
                )
              : null;
          tables = tables.filter((t) => {
            const quotedName = needsQuoting(t.name) ? quoteSingleIdentifier(t.name) : t.name;
            return (
              regex.test(t.name) ||
              regex.test(quotedName) ||
              (unquotedRegex !== null &&
                (unquotedRegex.test(t.name) || unquotedRegex.test(quotedName))) ||
              t.name.toLowerCase().includes(term) ||
              quotedName.toLowerCase().includes(term)
            );
          });
        } else {
          const underscoreRegex = effectiveSearch.includes("_")
            ? new RegExp(
                "^" +
                  effectiveSearch
                    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
                    .replace(/_/g, "[\\s\\S]") +
                  "$",
                "i",
              )
            : null;
          const unquotedUnderscoreRegex =
            rawUnquoted !== effectiveSearch && rawUnquoted.includes("_")
              ? new RegExp(
                  "^" +
                    rawUnquoted
                      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
                      .replace(/_/g, "[\\s\\S]") +
                    "$",
                  "i",
                )
              : null;
          tables = tables.filter((t) => {
            const quotedName = needsQuoting(t.name) ? quoteSingleIdentifier(t.name) : t.name;
            const lowerName = t.name.toLowerCase();
            const lowerQuoted = quotedName.toLowerCase();
            return (
              lowerName.includes(term) ||
              lowerQuoted.includes(term) ||
              (unquotedTerm !== "" && lowerName.includes(unquotedTerm)) ||
              (underscoreRegex !== null &&
                (underscoreRegex.test(t.name) ||
                  underscoreRegex.test(quotedName))) ||
              (unquotedUnderscoreRegex !== null &&
                (unquotedUnderscoreRegex.test(t.name) ||
                  unquotedUnderscoreRegex.test(quotedName)))
            );
          });
        }
      }

      const totalCount = tables.length;

      if (input.limit !== undefined || input.offset !== undefined) {
        const offset = input.offset ?? 0;
        const limit = input.limit ?? 100;
        tables = tables.slice(offset, offset + limit);
      }

      return {
        success: true,
        count: totalCount,
        tables: tables.map((t) => ({
          name: needsQuoting(t.name) ? quoteSingleIdentifier(t.name) : t.name,
          type: t.type,
          rowCount: t.rowCount,
          columnCount: t.columns?.length ?? 0,
        })),
      };
    },
  };
}
