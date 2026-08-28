import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { admin } from "../../../../utils/annotations.js";
import { sanitizeIdentifier } from "../../../../utils/index.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { validateTableExists } from "../column-validation.js";
import {
  FtsRebuildSchema,
  FtsRebuildOutputSchema,
} from "../../schemas/fts.js";
import {
  isFts5Available,
  isFts5UnavailableError,
  buildFts5UnavailableError,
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
          return buildFts5UnavailableError(input.table);
        }

        // Validate FTS table name and existence
        const safeTable = sanitizeIdentifier(input.table);
        await validateTableExists(adapter, input.table);
        const { verifyFts5Table } = await import("./fts-utils.js");
        await verifyFts5Table(adapter, input.table);

        // Rebuild = drop shadow tables and recreate
        const sql = `INSERT INTO ${safeTable}(${safeTable}) VALUES('rebuild')`;
        await adapter.executeQuery(sql);

        return {
          success: true,
          message: `FTS5 index '${input.table}' rebuilt`,
          tableName: input.table,
        };
      } catch (error: unknown) {
        if (isFts5UnavailableError(error)) {
          const isObj = typeof params === "object" && params !== null;
          const pTable = isObj ? (Reflect.get(params, "table") as unknown) : undefined;
          return buildFts5UnavailableError(
            typeof pTable === "string" ? pTable : undefined
          );
        }
        return formatHandlerError(error);
      }
    },
  };
}
