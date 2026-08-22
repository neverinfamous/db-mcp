import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { ToolDefinition, RequestContext } from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  PragmaCompileOptionsSchema,
  PragmaCompileOptionsOutputSchema,
} from "../../schemas/monitoring.js";

/**
 * Get the compile-time options used to build SQLite
 */
export function createPragmaCompileOptionsTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_pragma_compile_options",
    description:
      "Get the compile-time options used to build SQLite. Use the filter parameter to reduce output (~50+ options by default).",
    group: "monitoring",
    inputSchema: PragmaCompileOptionsSchema,
    outputSchema: PragmaCompileOptionsOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Compile Options"),
    handler: async (_params: unknown, _context: RequestContext) => {
      try {
        const input = PragmaCompileOptionsSchema.parse(_params);

        const result = await adapter.executeReadQuery("PRAGMA compile_options");
        const rows = result.rows ?? [];
        const n = rows.length;
        let options: string[] = [];
        for (let i = 0; i < n; i++) {
          const r = rows[i];
          if (r) options.push(r["compile_options"] as string);
        }

        // Apply filter if provided
        if (input.filter) {
          const filterLower = input.filter.toLowerCase();
          options = options.filter((opt) =>
            opt.toLowerCase().includes(filterLower),
          );
        }

        return {
          success: true,
          options,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
