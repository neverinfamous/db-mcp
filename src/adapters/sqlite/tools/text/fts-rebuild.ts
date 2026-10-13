import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import { quoteIdentifier } from "../../../../utils/index.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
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
        const safeTable = quoteIdentifier(input.table);
        const { parseTableReference, quoteSingleIdentifier } = await import("../../../../utils/identifiers.js");
        const safeTableBaseName = quoteSingleIdentifier(parseTableReference(input.table).table);
        await validateTableExists(adapter, input.table);
        await verifyFts5Table(adapter, input.table);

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
        return formatHandlerError(error);
      }
    },
  };
}
