/**
 * List Views Tool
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
} from "../../../../utils/identifiers.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { resolveAliases } from "../../types.js";
import {
  ListViewsOutputSchema,
  ListViewsSchema,
} from "../../schemas/schema.js";
import { isSpatialiteSystemView } from "./system-filters.js";
import {
  getMasterTableForSchema,
  resolveListViewsScope,
} from "./view-helpers.js";

/**
 * List views
 */
export function createListViewsTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_list_views",
    description: "List all views in the database.",
    group: "schema",
    inputSchema: ListViewsSchema,
    outputSchema: ListViewsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("List Views"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = ListViewsSchema.parse(
          resolveAliases(params, {
            filter: "pattern",
            like: "pattern",
            query: "pattern",
            search: "pattern",
            name: "pattern",
            view: "pattern",
            viewName: "pattern",
            view_name: "pattern",
            table: "pattern",
            tableName: "pattern",
            table_name: "pattern",
            tbl: "pattern",
            where: "pattern",
            whereClause: "pattern",
            excludeSystem: "excludeSystemViews",
            excludeSystemTables: "excludeSystemViews",
            database: "schema",
            db: "schema",
            alias: "schema",
          }),
        );
        if (input.pattern?.includes("\x00")) {
          return {
            ...formatHandlerError(
              new ValidationError(
                "Invalid pattern: pattern cannot contain null bytes",
                "VALIDATION_ERROR",
              ),
            ),
            count: 0,
            views: [],
          };
        }

        const { dbNames, effectivePattern } = await resolveListViewsScope(
          adapter,
          input.schema,
          input.pattern,
        );

        const unionParts = dbNames.map((dbName) => {
          const master = getMasterTableForSchema(dbName);
          const schemaLabel =
            dbName.toLowerCase() === "temp"
              ? "temp"
              : dbName.toLowerCase() === "main"
                ? "main"
                : dbName.replace(/'/g, "''");
          return `SELECT '${schemaLabel}' as schema_name, name, sql FROM ${master} WHERE type = 'view'`;
        });

        const sql = `SELECT schema_name, name, sql FROM (\n  ${unionParts.join("\n  UNION ALL\n  ")}\n) ORDER BY schema_name, name`;
        const result = await adapter.executeQuery(sql, []);
        const rows = result.rows ?? [];

        let views: {
          name: string;
          sql: string | null;
          _schemaName: string;
          _raw: string;
          _bareName: string;
          _schemaRaw: string;
          _schemaFormatted: string;
        }[] = [];
        for (const row of rows) {
          const schemaName =
            typeof row["schema_name"] === "string"
              ? row["schema_name"]
              : "main";
          const rawName = typeof row["name"] === "string" ? row["name"] : "";
          const formattedSchema =
            schemaName.length > 0 &&
            schemaName.toLowerCase() !== "temp" &&
            (schemaName.includes(".") || needsQuoting(schemaName))
              ? quoteSingleIdentifier(schemaName)
              : schemaName;
          const formattedName =
            rawName.length === 0
              ? '""'
              : rawName.includes(".") || needsQuoting(rawName)
                ? quoteSingleIdentifier(rawName)
                : rawName;

          views.push({
            name:
              schemaName === "main"
                ? formattedName
                : `${formattedSchema}.${formattedName}`,
            sql: typeof row["sql"] === "string" ? row["sql"] : null,
            _schemaName: schemaName,
            _raw:
              schemaName === "main" ? rawName : `${schemaName}.${rawName}`,
            _bareName: rawName,
            _schemaRaw: `${schemaName}.${rawName}`,
            _schemaFormatted: `${formattedSchema}.${formattedName}`,
          });
        }

        if (input.excludeSystemViews) {
          views = views.filter(
            (v) =>
              !v._bareName.toLowerCase().startsWith("sqlite_") &&
              !v._bareName.toLowerCase().startsWith("_mcp_") &&
              !isSpatialiteSystemView(v._bareName) &&
              !isSpatialiteSystemView(v.name),
          );
        }

        if (effectivePattern) {
          const rawPattern = effectivePattern;
          const trimmedPattern = rawPattern.trim();
          const candidatePatterns = new Set<string>([rawPattern]);
          if (trimmedPattern.length > 0) {
            candidatePatterns.add(trimmedPattern);
            const unquotedPat = unquoteIdentifier(trimmedPattern);
            if (unquotedPat.length > 0) {
              candidatePatterns.add(unquotedPat);
            }
            for (const patSource of [trimmedPattern, unquotedPat]) {
              try {
                const parsedPat = parseTableReference(patSource);
                if (
                  parsedPat.schema !== undefined &&
                  parsedPat.schema.length > 0 &&
                  parsedPat.table.length > 0
                ) {
                  candidatePatterns.add(
                    `${parsedPat.schema}.${parsedPat.table}`,
                  );
                  const cleanPatSchema = unquoteIdentifier(
                    parsedPat.schema.trim(),
                  ).trim();
                  const cleanPatTable = unquoteIdentifier(
                    parsedPat.table.trim(),
                  ).trim();
                  if (cleanPatSchema.length > 0 && cleanPatTable.length > 0) {
                    candidatePatterns.add(`${cleanPatSchema}.${cleanPatTable}`);
                  }
                }
              } catch {
                // ignore unparseable pattern
              }
            }
          }

          const matchers = Array.from(candidatePatterns).map((pat) => {
            if (pat.includes("%") || pat.includes("_") || pat.includes("*")) {
              const regexStr =
                "^" +
                pat
                  .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
                  .replace(/[%*]/g, "[\\s\\S]*")
                  .replace(/_/g, "[\\s\\S]") +
                "$";
              const regex = new RegExp(regexStr, "i");
              return (v: (typeof views)[number]) =>
                regex.test(v.name) ||
                regex.test(v._raw) ||
                regex.test(v._bareName) ||
                regex.test(v._schemaRaw) ||
                regex.test(v._schemaFormatted);
            }
            const term = pat.toLowerCase();
            return (v: (typeof views)[number]) =>
              v.name.toLowerCase() === term ||
              v._raw.toLowerCase() === term ||
              v._bareName.toLowerCase() === term ||
              v._schemaRaw.toLowerCase() === term ||
              v._schemaFormatted.toLowerCase() === term;
          });

          const matchedViews = views.filter((v) => matchers.some((m) => m(v)));
          if (matchedViews.length === 0 && input.schema === undefined) {
            const unquotedPat = unquoteIdentifier(trimmedPattern).trim();
            const parsedPat = parseTableReference(trimmedPattern);
            const matchedDb =
              parsedPat.schema === undefined
                ? dbNames.find(
                    (n) => n.toLowerCase() === unquotedPat.toLowerCase(),
                  )
                : undefined;
            views =
              matchedDb !== undefined
                ? views.filter(
                    (v) =>
                      v._schemaName.toLowerCase() === matchedDb.toLowerCase(),
                  )
                : matchedViews;
          } else {
            views = matchedViews;
          }
        }

        const totalCount = views.length;
        const offset = input.offset ?? 0;
        const limit = input.limit ?? 100;
        views = views.slice(offset, offset + limit);

        return {
          success: true,
          count: totalCount,
          views: views.map(({ name, sql }) => ({ name, sql })),
        };
      } catch (error: unknown) {
        return {
          ...formatHandlerError(error),
          count: 0,
          views: [],
        };
      }
    },
  };
}
