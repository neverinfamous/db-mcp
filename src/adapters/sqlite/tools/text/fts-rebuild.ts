import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, unquoteIdentifier } from "../../../../utils/index.js";
import {
  formatHandlerError,
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import { validateTableExists } from "../column-validation.js";
import {
  FtsRebuildSchema,
  FtsRebuildOutputSchema,
} from "../../schemas/fts.js";
import {
  isFts5Available,
  isFts5UnavailableError,
  createFts5UnavailableError,
  throwFts5UnavailableError,
  verifyFts5Table,
} from "./fts-utils.js";

/**
 * Rebuild FTS index
 */
export function createFtsRebuildTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_fts_rebuild",
    description: "Rebuild an FTS5 index to optimize search performance.",
    group: "text",
    inputSchema: FtsRebuildSchema,
    outputSchema: FtsRebuildOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("FTS Rebuild"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = FtsRebuildSchema.parse(params);

        // Upfront FTS5 availability check
        if (!isFts5Available(adapter)) {
          throwFts5UnavailableError();
        }

        // Validate FTS table name and existence
        const resolved = await validateTableExists(adapter, input.table);
        const createSql = await verifyFts5Table(adapter, input.table, resolved);
        const safeTableBaseName = quoteSingleIdentifier(resolved.table);
        const safeTable = resolved.schema ? `${quoteSingleIdentifier(resolved.schema)}.${safeTableBaseName}` : safeTableBaseName;


        // Contentless FTS5 tables (content='') cannot be rebuilt
        if (/\bcontent\s*=\s*(?:''|"")(?:\s*,|\s*\))/i.test(createSql)) {
          throw new ValidationError(
            `Cannot rebuild contentless FTS5 table '${input.table}' (content='')`,
            "VALIDATION_ERROR",
            {
              suggestion:
                "Contentless FTS5 tables do not store source text and cannot be rebuilt with the 'rebuild' command.",
            },
          );
        }

        // If external content table is configured, verify it still exists in the same schema before rebuild
        const extContentMatch = /\bcontent\s*=\s*('(?:[^']|'')*'|"(?:[^"]|"")*"|\[[^\]]*\]|`[^`]*`|[a-zA-Z0-9_$.]+)(?=\s*(?:,|\)))/i.exec(
          createSql,
        );
        if (extContentMatch?.[1]) {
          const extTableName = unquoteIdentifier(extContentMatch[1]);
          if (extTableName !== "") {
            const targetSchema = resolved.schema || "main";
            const extCheck = await adapter.executeReadQuery(
              "SELECT name FROM pragma_table_list WHERE type IN ('table', 'view', 'virtual', 'shadow') AND LOWER(schema) = LOWER(?) AND LOWER(name) = LOWER(?)",
              [targetSchema, extTableName],
            );
            if (!extCheck.rows || extCheck.rows.length === 0) {
              throw new ResourceNotFoundError(
                `Source content table '${extTableName}' not found for external content FTS table '${input.table}'`,
                "TABLE_NOT_FOUND",
                {
                  resourceType: "table",
                  resourceName: extTableName,
                  suggestion: `Recreate the missing content table '${extTableName}' or drop the FTS index '${input.table}'.`,
                },
              );
            }
          }
        }

        // Rebuild = drop shadow tables and recreate
        const sql = `INSERT INTO ${safeTable}(${safeTableBaseName}) VALUES('rebuild')`;
        await adapter.executeQuery(sql);

        return {
          success: true,
          message: `FTS5 index '${input.table}' rebuilt`,
          tableName: input.table,
        };
      } catch (error: unknown) {
        if (isFts5UnavailableError(error)) {
          return formatHandlerError(createFts5UnavailableError());
        }
        if (
          error instanceof Error &&
          error.message.toLowerCase().includes("contentless fts5 table")
        ) {
          return formatHandlerError(
            new ValidationError(
              "Cannot rebuild a contentless FTS5 table (content='')",
              "VALIDATION_ERROR",
              {
                suggestion:
                  "Contentless FTS5 tables do not store source text and cannot be rebuilt with the 'rebuild' command.",
              },
            ),
          );
        }
        return formatHandlerError(error);
      }
    },
  };
}
